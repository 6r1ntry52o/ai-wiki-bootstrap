import fsp from 'node:fs/promises';
import path from 'node:path';

import { validateDocument } from './frontmatter.mjs';
import { compareCodePoints, isInside, listMarkdown, rel, ticketFileName } from './paths.mjs';
import { collectDocuments, computeGcCandidates } from './stale-checker.mjs';
import { scanTree } from './secret-scanner.mjs';

function issue(code, file, message, line) {
  return { code, ...(file ? { file } : {}), ...(line ? { line } : {}), message };
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function maskCode(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const marker = lines[index].match(/^(\s*)(```|~~~)/);
    if (marker) {
      if (fence === null) fence = marker[2];
      else if (fence === marker[2]) fence = null;
      lines[index] = ' '.repeat(lines[index].length);
      continue;
    }
    if (fence) {
      lines[index] = ' '.repeat(lines[index].length);
      continue;
    }
    let inline = false;
    let output = '';
    for (const char of lines[index]) {
      if (char === '`') inline = !inline;
      output += inline ? ' ' : char;
    }
    lines[index] = output;
  }
  return lines.join('\n');
}

function markdownDestinations(text) {
  const masked = maskCode(text);
  const result = [];
  const expression = /!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of masked.matchAll(expression)) {
    result.push({ dest: match[1] || match[2], index: match.index });
  }
  return result;
}

async function inspectLinks(root, filename, text) {
  const errors = [];
  const warnings = [];
  for (const link of markdownDestinations(text)) {
    let dest = link.dest;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(dest) || dest.startsWith('#')) continue;
    dest = dest.split('#')[0].split('?')[0];
    try {
      dest = decodeURIComponent(dest);
    } catch {
      // Keep the original destination when percent escaping is invalid.
    }
    const target = path.resolve(path.dirname(filename), ...dest.split('/'));
    if (!isInside(root, target)) {
      warnings.push(issue('LINK_OUTSIDE', rel(root, filename), `wiki root の外へのリンクです: ${link.dest}`, lineOf(text, link.index)));
    } else {
      try {
        await fsp.access(target);
      } catch {
        errors.push(issue('LINK_BROKEN', rel(root, filename), `リンク先が存在しません: ${link.dest}`, lineOf(text, link.index)));
      }
    }
  }
  const masked = maskCode(text);
  const wiki = /\[\[[^\]]+\]\]/g;
  for (const match of masked.matchAll(wiki)) {
    warnings.push(issue('WIKILINK', rel(root, filename), 'Wikilink は GitHub / GitLab で表示されません', lineOf(masked, match.index)));
  }
  return { errors, warnings };
}

function markerIssues(root, filename, text) {
  const file = rel(root, filename);
  const issues = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const hasEdgeMarker = lines.some((line) => /^<<<<<<< /.test(line) || /^>>>>>>> /.test(line));
  lines.forEach((line, index) => {
    if (/^<<<<<<< /.test(line) || /^>>>>>>> /.test(line) || (line === '=======' && hasEdgeMarker)) {
      issues.push(issue('CONFLICT_MARKER', file, 'コンフリクトの印が残っています', index + 1));
    }
  });
  return issues;
}

export async function validate(root, config) {
  const errors = [];
  const warnings = [];
  const documents = await collectDocuments(root, config);
  const hubFiles = await listMarkdown(root, ['tickets']);
  const checkedFiles = new Set();
  for (const document of documents) {
    checkedFiles.add(document.file);
    errors.push(...document.errors);
    warnings.push(...document.warnings);
    const filename = path.join(root, ...document.file.split('/'));
    const links = await inspectLinks(root, filename, document.text);
    errors.push(...links.errors);
    warnings.push(...links.warnings);
    errors.push(...markerIssues(root, filename, document.text));
  }
  const hubs = [];
  await Promise.all(hubFiles.map(async (filename) => {
    const file = rel(root, filename);
    checkedFiles.add(file);
    const text = (await fsp.readFile(filename, 'utf8')).replace(/\r\n?/g, '\n');
    const checked = validateDocument(root, filename, text, config, true);
    errors.push(...checked.errors);
    warnings.push(...checked.warnings);
    const links = await inspectLinks(root, filename, text);
    errors.push(...links.errors);
    warnings.push(...links.warnings);
    const lines = text.split('\n');
    const starts = lines.flatMap((line, index) => line === '<!-- AUTO-GEN:START -->' ? [index] : []);
    const ends = lines.flatMap((line, index) => line === '<!-- AUTO-GEN:END -->' ? [index] : []);
    if (starts.length !== 1 || ends.length !== 1 || starts[0] >= ends[0]) {
      errors.push(issue('MARKER', file, 'AUTO-GEN の印が不正です'));
    }
    if (checked.data?.ticket) {
      const expected = `${ticketFileName(checked.data.ticket)}.md`;
      if (path.basename(file) !== expected) {
        errors.push(issue('HUB_TICKET_MISMATCH', file, 'ハブのファイル名と ticket が一致しません'));
      }
      hubs.push({ file, ticket: checked.data.ticket });
    }
    errors.push(...markerIssues(root, filename, text));
  }));
  const byName = new Map();
  for (const hub of hubs) {
    const name = ticketFileName(hub.ticket);
    const list = byName.get(name) || [];
    list.push(hub);
    byName.set(name, list);
  }
  for (const list of byName.values()) {
    const tickets = new Set(list.map((hub) => hub.ticket));
    if (tickets.size > 1) {
      for (const hub of list) errors.push(issue('HUB_COLLISION', hub.file, 'チケットのファイル名が衝突しています'));
    }
  }
  for (const extra of ['INDEX.md', 'AGENTS.md']) {
    const filename = path.join(root, extra);
    try {
      const text = (await fsp.readFile(filename, 'utf8')).replace(/\r\n?/g, '\n');
      checkedFiles.add(extra);
      errors.push(...markerIssues(root, filename, text));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const secrets = await scanTree(root);
  for (const finding of secrets) {
    if (finding.warning) {
      warnings.push(issue(finding.warning, finding.file, '2MB を超えるため秘密の検査を省略しました'));
    } else {
      errors.push(issue('SECRET', finding.file, `秘密の可能性があります (${finding.rule}): ${finding.masked}`, finding.line));
    }
  }
  errors.sort(sortIssues);
  warnings.sort(sortIssues);
  return {
    checkedFiles: checkedFiles.size,
    errors,
    warnings,
    gcCandidates: computeGcCandidates(documents, config),
    documents,
  };
}

function sortIssues(a, b) {
  return compareCodePoints(a.file || '', b.file || '') ||
    (a.line || 0) - (b.line || 0) ||
    compareCodePoints(a.code, b.code);
}
