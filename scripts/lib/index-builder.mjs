import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { validateDocument } from './frontmatter.mjs';
import { git } from './git.mjs';
import {
  compareCodePoints,
  listMarkdown,
  normalizeText,
  rel,
  safeWriteFile,
  ticketFileName,
  today,
} from './paths.mjs';
import { checkStale, collectDocuments, computeGcCandidates } from './stale-checker.mjs';

const START = '<!-- AUTO-GEN:START -->';
const END = '<!-- AUTO-GEN:END -->';
const GENERATED_COMMENT = '<!-- このブロックは wiki-ops.mjs build が生成する。手で編集しない -->';

export function escapeMermaidLabel(value) {
  const points = [...String(value).replace(/\r?\n/g, ' ')];
  let text = points.length > 40 ? `${points.slice(0, 40).join('')}…` : points.join('');
  const replacements = [
    ['#', '#35;'],
    ['"', '#quot;'],
    ['&', '#amp;'],
    ['<', '#lt;'],
    ['>', '#gt;'],
    ['[', '#91;'],
    [']', '#93;'],
    ['(', '#40;'],
    [')', '#41;'],
    ['{', '#123;'],
    ['}', '#125;'],
    ['|', '#124;'],
    ['`', '#96;'],
  ];
  for (const [from, to] of replacements) text = text.split(from).join(to);
  return text;
}

function issue(code, file, message) {
  return { code, ...(file ? { file } : {}), message };
}

function escapeLinkText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function encodePath(value) {
  return value.split('/').map((part) => encodeURIComponent(part)).join('/');
}

function relativeFrom(rootFile, targetFile) {
  const relative = path.posix.relative(path.posix.dirname(rootFile), targetFile);
  return encodePath(relative || path.posix.basename(targetFile));
}

function tableCell(value) {
  return String(value).replace(/\|/g, '\\|');
}

function documentSort(a, b) {
  const aKnowledge = a.file.startsWith('knowledge/') ? 0 : 1;
  const bKnowledge = b.file.startsWith('knowledge/') ? 0 : 1;
  return aKnowledge - bKnowledge ||
    compareCodePoints(b.data.updated_at || '', a.data.updated_at || '') ||
    compareCodePoints(a.file, b.file);
}

function staleMap(stale) {
  return new Map(stale.map((item) => [item.file, item.refs]));
}

function staleSuffix(document, staleByFile) {
  const refs = staleByFile.get(document.file);
  return refs?.length ? ` \`⚠️ stale: ${refs.map((item) => item.path).join(', ')}\`` : '';
}

function activeDocumentLine(document, base, staleByFile) {
  const label = document.file.startsWith('inbox/') && document.data.author
    ? `${document.data.title}（${document.data.author}）`
    : document.data.title;
  return `- [${escapeLinkText(label)}](${relativeFrom(base, document.file)}) \`${document.data.status}\`${staleSuffix(document, staleByFile)}`;
}

function generatedBlock(ticket, documents, hubs, config, relations, staleByFile) {
  const all = documents.filter((document) => document.valid && document.data.ticket === ticket);
  // 一覧（kind ごとの見出し）と Mermaid のノードを同じ順にする
  const active = config.kinds.flatMap((kind) => all
    .filter((document) => document.data.kind === kind.name && ['draft', 'active'].includes(document.data.status))
    .sort(documentSort));
  const past = all.filter((document) => ['superseded', 'archived'].includes(document.data.status)).sort(documentSort);
  const lines = [START, GENERATED_COMMENT, '## 関連ドキュメント', ''];
  if (!active.length) {
    lines.push('（まだ文書がない）');
  } else {
    for (const kind of config.kinds) {
      const items = active.filter((document) => document.data.kind === kind.name);
      if (!items.length) continue;
      lines.push(`### ${kind.name}${kind.label ? `（${kind.label}）` : ''}`);
      for (const document of items) {
        lines.push(activeDocumentLine(document, `tickets/${ticketFileName(ticket)}.md`, staleByFile));
      }
      lines.push('');
    }
    while (lines.at(-1) === '') lines.pop();
  }
  const related = [...(relations.get(ticket) || [])]
    .filter((other) => other !== ticket && hubs.has(other))
    .sort(compareCodePoints);
  if (related.length) {
    lines.push('', '### 関連チケット');
    for (const other of related) {
      lines.push(`- [${escapeLinkText(other)}](${encodePath(`${ticketFileName(other)}.md`)}) ${escapeLinkText(hubs.get(other).data.title || other)}`);
    }
  }
  if (past.length) {
    lines.push('', '### 過去の文書（superseded / archived）');
    for (const document of past) {
      lines.push(`- [${escapeLinkText(document.data.title)}](${relativeFrom(`tickets/${ticketFileName(ticket)}.md`, document.file)}) \`${document.data.status}\``);
    }
  }
  lines.push('', '```mermaid', 'graph LR', `  T["${escapeMermaidLabel(ticket)}"]`);
  active.forEach((document, index) => {
    lines.push(`  T --> D${index}["${escapeMermaidLabel(`${document.data.kind}: ${document.data.title}`)}"]`);
  });
  const staleIndexes = active.flatMap((document, index) => staleByFile.has(document.file) ? [index] : []);
  if (staleIndexes.length) {
    lines.push('  classDef stale stroke:#d33,stroke-width:2px');
    lines.push(`  class ${staleIndexes.map((index) => `D${index}`).join(',')} stale`);
  }
  lines.push('```', END);
  return lines.join('\n');
}

function yamlTemplate(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function builtInTemplate(ticket, config) {
  return `---
ticket: "{{TICKET}}"
title: "{{TITLE}}"
status: {{STATUS}}
updated_at: {{DATE}}
---

# {{TICKET}}: {{TITLE}}

## 現在の状況・次にすること
<!-- AI が簡潔に維持するエリア（3〜10 行）。AUTO-GEN ブロックの外だけを編集する -->
- （まだ書かれていない）

${START}
${END}
`;
}

function makeHub(root, ticket, config) {
  let template = builtInTemplate();
  const custom = path.join(root, '.wiki-ops', 'ticket-hub.md.tmpl');
  try {
    template = fs.readFileSync(custom, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return template
    .replace(/\{\{TICKET\}\}/g, yamlTemplate(ticket))
    .replace(/\{\{TITLE\}\}/g, yamlTemplate(ticket))
    .replace(/\{\{STATUS\}\}/g, config.ticketStatuses[0])
    .replace(/\{\{DATE\}\}/g, today());
}

function replaceBlock(text, block) {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const starts = lines.flatMap((line, index) => line === START ? [index] : []);
  const ends = lines.flatMap((line, index) => line === END ? [index] : []);
  if (!starts.length && !ends.length) {
    return {
      text: `${normalized.replace(/\n*$/, '')}\n\n${block}`,
      marker: 'added',
    };
  }
  if (starts.length !== 1 || ends.length !== 1 || starts[0] >= ends[0]) {
    return { error: issue('MARKER', undefined, 'AUTO-GEN の印が不正です') };
  }
  return { text: [...lines.slice(0, starts[0]), ...block.split('\n'), ...lines.slice(ends[0] + 1)].join('\n') };
}

function extractDestinations(text) {
  const destinations = [];
  const expression = /!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/g;
  for (const match of text.matchAll(expression)) {
    destinations.push((match[1] || match[2]).split('#')[0]);
  }
  return destinations;
}

function deriveRelations(root, documents, hubs) {
  const relations = new Map([...hubs.keys()].map((ticket) => [ticket, new Set()]));
  const docsByFile = new Map(documents.filter((item) => item.valid).map((item) => [item.file, item]));
  const hubsByFile = new Map([...hubs].map(([ticket]) => [`tickets/${ticketFileName(ticket)}.md`, ticket]));
  for (const document of documents.filter((item) => item.valid && item.data.ticket !== 'GLOBAL')) {
    for (const destination of extractDestinations(document.text)) {
      if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(destination)) continue;
      let decoded = destination;
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Use the original destination if decoding fails.
      }
      const absolute = path.resolve(root, path.posix.dirname(document.file), ...decoded.split('/'));
      const target = rel(root, absolute);
      const other = hubsByFile.get(target) || docsByFile.get(target)?.data.ticket;
      if (other && other !== 'GLOBAL') {
        relations.get(document.data.ticket)?.add(other);
        relations.get(other)?.add(document.data.ticket);
      }
    }
  }
  for (const [ticket, hub] of hubs) {
    const authoredHub = stripGenerated(hub.text);
    for (const destination of extractDestinations(authoredHub)) {
      if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(destination)) continue;
      let decoded = destination;
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep invalid escapes unchanged.
      }
      const target = rel(root, path.resolve(root, path.posix.dirname(hub.file), ...decoded.split('/')));
      const other = hubsByFile.get(target) || docsByFile.get(target)?.data.ticket;
      if (other && other !== 'GLOBAL' && other !== ticket) {
        relations.get(ticket)?.add(other);
        relations.get(other)?.add(ticket);
      }
    }
  }
  return relations;
}

function stripGenerated(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const start = lines.indexOf(START);
  const end = lines.indexOf(END, start + 1);
  return start >= 0 && end >= start ? [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n') : lines.join('\n');
}

async function loadHubs(root, config) {
  const hubs = new Map();
  const hubFiles = await listMarkdown(root, ['tickets']);
  const existingFiles = new Set(hubFiles.map((filename) => rel(root, filename)));
  const errors = [];
  const collisionNames = new Map();
  for (const filename of hubFiles) {
    const file = rel(root, filename);
    const text = (await fsp.readFile(filename, 'utf8')).replace(/\r\n?/g, '\n');
    const checked = validateDocument(root, filename, text, config, true);
    if (!checked.valid || !checked.data?.ticket) continue;
    const ticket = checked.data.ticket;
    const ticketName = ticketFileName(ticket);
    if (collisionNames.has(ticketName) && collisionNames.get(ticketName) !== ticket) {
      errors.push(issue('HUB_COLLISION', file, 'チケットのファイル名が衝突しています'));
    }
    collisionNames.set(ticketName, ticket);
    hubs.set(ticket, { file, filename, text, data: checked.data, valid: true });
  }
  return { hubs, errors, existingFiles };
}

function buildIndex(config, documents, hubs, relations, stale, staleChecked, gcCandidates) {
  const byTicket = new Map();
  for (const document of documents.filter((item) => item.valid && item.data.ticket !== 'GLOBAL' && ['draft', 'active'].includes(item.data.status))) {
    byTicket.set(document.data.ticket, (byTicket.get(document.data.ticket) || 0) + 1);
  }
  const staleFiles = new Set(stale.map((item) => item.file));
  const rows = [...hubs].map(([ticket, hub]) => {
    const dates = [hub.data.updated_at || '', ...documents
      .filter((item) => item.valid && item.data.ticket === ticket)
      .map((item) => item.data.updated_at || '')].filter(Boolean).sort(compareCodePoints);
    const staleCount = documents.filter((item) => item.valid && item.data.ticket === ticket && staleFiles.has(item.file)).length;
    return {
      ticket,
      title: hub.data.title || ticket,
      status: hub.data.status || '',
      updated: dates.at(-1) || '',
      count: byTicket.get(ticket) || 0,
      staleCount,
    };
  }).sort((a, b) => compareCodePoints(b.updated, a.updated) || compareCodePoints(a.ticket, b.ticket));
  const lines = [
    '<!-- AUTO-GEN: このファイルは wiki-ops.mjs build が生成する。手で編集しない -->',
    `# ${config.devRepoName} ノウハウ Wiki`,
    '',
    '> AI は最初にこのファイルだけを読み、次に対象のチケットのハブ（tickets/）、最後に必要な文書だけを開く。運用ルール: [.wiki-ops/PROTOCOL.md](.wiki-ops/PROTOCOL.md)',
    '',
    '## チケット',
  ];
  if (!rows.length) {
    lines.push('（まだチケットがない）');
  } else {
    lines.push('| チケット | タイトル | 状態 | 更新 | 文書 | stale |', '|---|---|---|---|---|---|');
    for (const row of rows) {
      lines.push(`| [${tableCell(row.ticket)}](tickets/${encodePath(ticketFileName(row.ticket) + '.md')}) | ${tableCell(row.title)} | ${tableCell(row.status)} | ${row.updated} | ${row.count} | ${row.staleCount} |`);
    }
  }
  lines.push('', '## 横断の知見（GLOBAL）');
  const globals = documents.filter((document) =>
    document.valid && document.data.ticket === 'GLOBAL' && ['draft', 'active'].includes(document.data.status)
  ).sort(documentSort);
  if (!globals.length) {
    lines.push('（まだない）');
  } else {
    for (const kind of config.kinds) {
      const items = globals.filter((document) => document.data.kind === kind.name);
      if (!items.length) continue;
      lines.push(`### ${kind.name}${kind.label ? `（${kind.label}）` : ''}`);
      for (const document of items) lines.push(activeDocumentLine(document, 'INDEX.md', staleMap(stale)));
      lines.push('');
    }
    while (lines.at(-1) === '') lines.pop();
  }
  lines.push('', '## 関連図');
  const diagramRows = rows.slice(0, 150);
  if (!diagramRows.length) {
    lines.push('（まだチケットがない）');
  } else {
    lines.push('```mermaid', 'graph LR');
    const numbers = new Map(diagramRows.map((row, index) => [row.ticket, index]));
    for (const [index, row] of diagramRows.entries()) {
      lines.push(`  T${index}["${escapeMermaidLabel(`${row.ticket}: ${row.title}`)}"]`);
    }
    if (globals.length) lines.push('  G["GLOBAL"]');
    const edges = new Set();
    for (const [from, targets] of relations) {
      for (const to of targets) {
        if (!numbers.has(from) || !numbers.has(to)) continue;
        const a = numbers.get(from);
        const b = numbers.get(to);
        edges.add(a < b ? `${a}:${b}` : `${b}:${a}`);
      }
    }
    for (const edge of [...edges].sort(compareCodePoints)) {
      const [a, b] = edge.split(':');
      lines.push(`  T${a} --> T${b}`);
    }
    lines.push('```');
    if (rows.length > 150) lines.push('（図は更新の新しい 150 チケットだけ）');
  }
  lines.push('', '## 鮮度');
  if (!staleChecked) lines.push('（鮮度は未確認: dev-repo の場所が解決できない）');
  else if (!stale.length) lines.push('stale の文書はない。');
  else {
    for (const item of [...stale].sort((a, b) => compareCodePoints(a.file, b.file))) {
      lines.push(`- ⚠️ [${escapeLinkText(item.title)}](${encodePath(item.file)}) — ${item.refs.map((ref) => ref.path).join(', ')}`);
    }
  }
  lines.push('', '## inbox の整理候補');
  if (!gcCandidates.length) {
    lines.push('（ない）');
  } else {
    for (const item of gcCandidates) {
      lines.push(`- [${escapeLinkText(item.title)}](${encodePath(item.file)}) — ${item.reason}`);
    }
  }
  return normalizeText(lines.join('\n'));
}

export async function build(root, config, options = {}) {
  const errors = [];
  const warnings = [];
  const written = [];
  const outdated = [];
  const created = [];
  let unchanged = 0;
  const documents = await collectDocuments(root, config);
  for (const document of documents) {
    if (!document.valid) {
      for (const error of document.errors) {
        warnings.push(issue('SKIPPED_INVALID', document.file, `不正な文書を飛ばしました: ${error.code}`));
      }
    }
  }
  const loaded = await loadHubs(root, config);
  const hubs = loaded.hubs;
  errors.push(...loaded.errors);
  const hubNames = new Map([...hubs].map(([ticket]) => [ticketFileName(ticket), ticket]));
  for (const document of documents) {
    const ticket = document.data.ticket;
    if (document.valid && ticket !== 'GLOBAL' && !hubs.has(ticket)) {
      const hubName = ticketFileName(ticket);
      const other = hubNames.get(hubName);
      if (other && other !== ticket) {
        errors.push(issue('HUB_COLLISION', document.file, 'チケットのファイル名が衝突しています'));
        continue;
      }
      hubNames.set(hubName, ticket);
      const file = `tickets/${hubName}.md`;
      if (loaded.existingFiles.has(file)) {
        errors.push(issue(
          'HUB_INVALID',
          file,
          'ハブの frontmatter が不正なため作り直さない。直してから build する',
        ));
        continue;
      }
      const filename = path.join(root, ...file.split('/'));
      const text = makeHub(root, ticket, config);
      const checked = validateDocument(root, filename, text, config, true);
      hubs.set(ticket, { file, filename, text: normalizeText(text), data: checked.data, valid: true, isNew: true });
    }
  }
  let stale = [];
  let staleChecked = false;
  if (options.devRepo) {
    const staleResult = await checkStale(root, config, options.devRepo, documents, git);
    stale = staleResult.stale;
    staleChecked = true;
  }
  const relations = deriveRelations(root, documents, hubs);
  const staleByFile = staleMap(stale);
  for (const [ticket, hub] of [...hubs].sort((a, b) => compareCodePoints(a[0], b[0]))) {
    const block = generatedBlock(ticket, documents, hubs, config, relations, staleByFile);
    const replacement = replaceBlock(hub.text, block);
    if (replacement.error) {
      replacement.error.file = hub.file;
      errors.push(replacement.error);
      continue;
    }
    if (replacement.marker === 'added') warnings.push(issue('MARKER_ADDED', hub.file, 'AUTO-GEN の印が無かったため末尾に追加しました'));
    const next = normalizeText(replacement.text);
    if (next !== normalizeText(hub.text)) {
      if (options.check) {
        outdated.push(hub.file);
      } else {
        safeWriteFile(root, hub.file, next);
        written.push(hub.file);
        if (hub.isNew) created.push(hub.file);
      }
      hub.text = next;
    } else {
      unchanged += 1;
    }
  }
  const gcCandidates = computeGcCandidates(documents, config);
  const index = buildIndex(config, documents, hubs, relations, stale, staleChecked, gcCandidates);
  let currentIndex = '';
  try {
    currentIndex = (await fsp.readFile(path.join(root, 'INDEX.md'), 'utf8')).replace(/\r\n?/g, '\n');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (normalizeText(index) !== normalizeText(currentIndex)) {
    if (options.check) outdated.push('INDEX.md');
    else {
      safeWriteFile(root, 'INDEX.md', index);
      written.push('INDEX.md');
    }
  } else {
    unchanged += 1;
  }
  written.sort(compareCodePoints);
  created.sort(compareCodePoints);
  outdated.sort(compareCodePoints);
  return {
    written,
    created,
    unchanged,
    outdated,
    staleChecked,
    stale,
    gcCandidates,
    errors,
    warnings,
  };
}
