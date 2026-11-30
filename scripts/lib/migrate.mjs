import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { parseFrontmatter, serializeFrontmatter, validDate, validateDocument } from './frontmatter.mjs';
import { build } from './index-builder.mjs';
import { checkSyncState, git, tryGit } from './git.mjs';
import {
  compareCodePoints,
  isInside,
  rel,
  resolveDevRepo,
  resolveSafe,
  safeCopyFile,
  safeRemove,
  safeWriteFile,
  samePath,
  today,
} from './paths.mjs';
import { scanText } from './secret-scanner.mjs';
import { validate } from './validate.mjs';

const EXCLUDED = new Set(['.git', '.wiki-ops', 'node_modules', '.obsidian', '.trash']);
const ACTIONS = ['move', 'copy', 'keep', 'delete', 'skip'];
const STATUS_VALUES = ['draft', 'active', 'superseded', 'archived'];
const MEMBER_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const MIGRATED_KEY = 'migrated_from';
const PLAN_PATH = '.wiki-ops/migration/plan.json';
const MARKDOWN_LINK = /!?\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
const WIKILINK = /(!?)\[\[([^\]]+)\]\]/g;

function hashText(value) {
  return createHash('sha256').update(value).digest('hex');
}

function slash(value) {
  return value.split(path.sep).join('/');
}

function normalizedPath(value) {
  return slash(path.resolve(value));
}

function localDate(stat) {
  const date = new Date(stat.mtimeMs);
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parsePlan(root) {
  const filename = path.join(root, ...PLAN_PATH.split('/'));
  try {
    const plan = JSON.parse(fs.readFileSync(filename, 'utf8'));
    return { plan, error: null };
  } catch (error) {
    return {
      plan: null,
      error: { code: 'PLAN_READ', message: `${PLAN_PATH} を読み込めません: ${error.message}` },
    };
  }
}

function savePlan(root, plan) {
  safeWriteFile(root, PLAN_PATH, JSON.stringify(plan, null, 2));
}

function countActions(entries) {
  return Object.fromEntries(ACTIONS.map((action) => [action, entries.filter((entry) => entry.action === action).length]));
}

function approvalCode(plan) {
  return hashText(JSON.stringify({ sources: plan.sources, entries: plan.entries })).slice(0, 12);
}

function tableCell(value) {
  return String(value ?? '').replace(/\r\n?/g, ' ').replace(/\|/g, '\\|');
}

function renderPlanMarkdown(plan, validation) {
  const code = approvalCode(plan);
  const sources = plan.sources.map((source) => `${source.id}（${slash(source.path)}）`).join(', ');
  const docs = plan.entries.filter((entry) => entry.type === 'doc');
  const assets = plan.entries.filter((entry) => entry.type === 'asset');
  const lines = [
    '# 取り込みの対応表',
    '',
    `承認コード: \`${code}\`（この表の中身を変えたらコードも変わる）`,
    `作成: ${plan.createdAt}・取り込み元: ${sources}`,
    '',
    '| # | 元 | 動作 | 先 | 題 | チケット | kind | 状態 | 注意 |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  docs.forEach((entry, index) => {
    const notice = [];
    if (entry.secrets?.length) notice.push(`⚠️ 秘密の疑い（${entry.secrets.map((item) => item.rule).join(', ')}）`);
    if (entry.duplicateOf) notice.push(`重複→${entry.duplicateOf}`);
    if (validation.warnings.some((item) => item.file === `${entry.source}:${entry.from}` && item.code === 'OUTSIDE_MANAGED')) {
      notice.push('INDEX に出ない');
    }
    // 置かない行（keep / skip / delete）は推定の列を空にする（承認で見る所を絞る）
    const placed = entry.action === 'move' || entry.action === 'copy';
    if (entry.notes && placed) notice.push(entry.notes);
    const cells = placed ? [entry.title, entry.ticket, entry.kind, entry.status] : [entry.title, '', '', ''];
    lines.push(`| ${index + 1} | ${tableCell(`${entry.source}:${entry.from}`)} | ${tableCell(entry.action)} | ${tableCell(entry.to || '')} | ${cells.map(tableCell).join(' | ')} | ${tableCell(notice.join('・'))} |`);
  });
  if (assets.length) {
    lines.push('', '## 資産', '', '| 元 | 動作 | 先 |', '|---|---|---|');
    for (const entry of assets) {
      lines.push(`| ${tableCell(`${entry.source}:${entry.from}`)} | ${tableCell(entry.action)} | ${tableCell(entry.to || '')} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function walkFiles(root, exclusions = EXCLUDED) {
  const files = [];
  function visit(directory) {
    let entries = fs.readdirSync(directory, { withFileTypes: true });
    entries = entries.sort((a, b) => compareCodePoints(a.name, b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (exclusions.has(entry.name)) continue;
        visit(path.join(directory, entry.name));
      } else if (entry.isFile()) {
        files.push(path.join(directory, entry.name));
      }
    }
  }
  visit(root);
  return files.sort((a, b) => compareCodePoints(rel(root, a), rel(root, b)));
}

function maskCode(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let fence = null;
  return lines.map((line) => {
    const marker = line.match(/^(\s*)(```|~~~)/);
    if (marker) {
      if (fence === null) fence = marker[2];
      else if (fence === marker[2]) fence = null;
      return ' '.repeat(line.length);
    }
    if (fence) return ' '.repeat(line.length);
    let inline = false;
    let output = '';
    // UTF-16 の単位で回す（置き換えは元の文字列の添字で行うため、長さを変えない）
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '`') inline = !inline;
      output += inline ? ' ' : char;
    }
    return output;
  }).join('\n');
}

function sourcePaths(root, sourceArgs) {
  const wiki = { id: 'wiki', path: path.resolve(root), inPlace: true };
  const sources = [wiki];
  const ids = new Set(['wiki']);
  for (const argument of sourceArgs) {
    const sourcePath = path.resolve(process.cwd(), argument);
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isDirectory()) {
      throw new Error(`取り込み元が存在するディレクトリではありません: ${argument}`);
    }
    if (samePath(sourcePath, root) || isInside(root, sourcePath) || isInside(sourcePath, root)) {
      throw new Error(`取り込み元は wiki root と包含関係を持てません: ${argument}`);
    }
    const base = path.basename(sourcePath).toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'source';
    let id = base;
    let suffix = 2;
    while (ids.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    ids.add(id);
    sources.push({ id, path: sourcePath, inPlace: false });
  }
  return sources.map((source) => ({ ...source, path: normalizedPath(source.path) }));
}

function sourceGit(pathname) {
  const topResult = tryGit(pathname, ['rev-parse', '--show-toplevel']);
  if (!topResult) return { commit: null, history: new Map() };
  const top = path.resolve(topResult.stdout.trim());
  const commitResult = tryGit(pathname, ['rev-parse', '--short=12', 'HEAD']);
  const commit = commitResult ? commitResult.stdout.trim().slice(0, 12) : null;
  const historyResult = tryGit(pathname, ['log', '--format=@@%cs%x09%an', '--name-only', '--no-renames']);
  const history = new Map();
  if (!historyResult) return { commit, history };
  const sourceRel = slash(path.relative(top, pathname));
  let current = null;
  for (const line of historyResult.stdout.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.startsWith('@@')) {
      const [date, author = ''] = line.slice(2).split('\t');
      current = { date, author };
    } else if (line && current) {
      const full = slash(line);
      const file = sourceRel ? (full === sourceRel ? '' : full.startsWith(`${sourceRel}/`) ? full.slice(sourceRel.length + 1) : null) : full;
      if (file !== null && !history.has(file)) history.set(file, current);
    }
  }
  return { commit, history };
}

function metadataFor(relative, text, filename, config, gitInfo) {
  const parsed = parseFrontmatter(text);
  const body = parsed.error === 'FM_MISSING' ? text : parsed.body;
  const heading = body.replace(/\r\n?/g, '\n').match(/^# +(.*)$/m);
  const stem = path.posix.basename(relative).replace(/\.md$/i, '');
  const title = typeof parsed.data?.title === 'string' && parsed.data.title
    ? parsed.data.title
    : heading?.[1]?.trim() || stem;
  // リンクの行き先（別のチケットの文書のパス）からはチケットを拾わない
  const head = body.split('\n').slice(0, 20).join(' ').replace(/\]\([^)]*\)/g, ']').replace(/\[\[[^\]]*\]\]/g, ' ');
  const words = `${relative} ${title} ${head}`
    .split(/[^A-Za-z0-9#_-]+/);
  const ticketPattern = new RegExp(config.ticket.pattern);
  const ticketPartPattern = new RegExp(config.ticket.pattern.replace(/^\^/, '').replace(/\$$/, ''));
  let ticketWord = words.find((word) => {
    ticketPattern.lastIndex = 0;
    return word && ticketPattern.test(word);
  });
  if (!ticketWord) {
    for (const word of words) {
      const match = word.match(ticketPartPattern);
      if (match) {
        ticketWord = match[0];
        break;
      }
    }
  }
  const ticket = ticketWord || 'GLOBAL';
  const segments = relative.split('/').map((part) => part.toLowerCase());
  let kind = config.kinds.find((item) => segments.includes(item.name.toLowerCase()) ||
    segments.includes(item.label.toLowerCase()))?.name;
  let kindNote = 'kind: パスから';
  if (!kind) {
    const synonyms = new Map([
      ['req', ['req', 'reqs', 'requirement', 'requirements', 'spec', 'specs', '要求', '要件', '仕様']],
      ['design', ['design', 'designs', 'architecture', 'arch', '設計']],
      ['research', ['research', 'investigation', 'survey', 'notes', '調査']],
      ['decision', ['decision', 'decisions', 'adr', 'adrs', '決定', '判断']],
    ]);
    for (const item of config.kinds) {
      if (segments.some((part) => synonyms.get(item.name)?.includes(part))) {
        kind = item.name;
        kindNote = 'kind: 同義語から';
        break;
      }
    }
  }
  if (!kind) {
    kind = config.kinds.some((item) => item.name === 'research') ? 'research' : config.kinds[0].name;
    kindNote = 'kind: 推定なし';
  }
  let updatedAt = null;
  if (parsed.data) {
    for (const key of ['updated_at', 'updated', 'date', 'modified']) {
      const candidate = String(parsed.data[key] || '').slice(0, 10);
      if (validDate(candidate)) {
        updatedAt = candidate;
        break;
      }
    }
  }
  const history = gitInfo.history.get(relative);
  if (!updatedAt && history && validDate(history.date)) updatedAt = history.date;
  if (!updatedAt) updatedAt = localDate(fs.statSync(filename));
  const authorCandidate = history?.author
    ? history.author.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9._-]/g, '')
    : '';
  const author = MEMBER_PATTERN.test(authorCandidate) ? authorCandidate : null;
  const notes = [
    ticketWord ? 'ticket: パス・題・本文から' : 'ticket: 推定なし、GLOBAL',
    kindNote,
  ].join(' / ');
  return { title, ticket, kind, updated_at: updatedAt, author, notes };
}

function safeName(value) {
  const stem = path.posix.basename(value).replace(/\.md$/i, '');
  const name = stem.replace(/\s+/g, '-').replace(/[<>:"/\\|?*#%\x00-\x1f]/g, '');
  return name || 'doc';
}

function rootSpecialAction(root, relative, content) {
  if (relative === 'README.md' || relative === 'CLAUDE.md' || relative === 'GEMINI.md') return 'keep';
  if (relative === 'AGENTS.md') {
    return content.includes('.wiki-ops/PROTOCOL.md') ? 'keep' : 'legacy';
  }
  if (relative.startsWith('.github/')) return 'keep';
  if (relative === 'INDEX.md' && !content.startsWith('<!-- AUTO-GEN: このファイルは wiki-ops.mjs build')) return 'legacy';
  return null;
}

function linkTargets(text, originFile) {
  const result = [];
  const masked = maskCode(text);
  for (const match of masked.matchAll(MARKDOWN_LINK)) {
    const dest = match[2] || match[3];
    if (!dest || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(dest) || dest.startsWith('#')) continue;
    const raw = dest.split('#')[0].split('?')[0];
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // Invalid escaping remains literal.
    }
    result.push(path.resolve(path.dirname(originFile), ...decoded.split('/')));
  }
  for (const match of masked.matchAll(WIKILINK)) {
    const target = match[2].split('|')[0].split('#')[0].trim();
    if (!target) continue;
    result.push(target);
  }
  return result;
}

function isValidManaged(root, filename, text, config) {
  const file = rel(root, filename);
  if (file === 'INDEX.md') return false;
  if (file.startsWith('inbox/') || file.startsWith('knowledge/')) {
    return validateDocument(root, filename, text, config).errors.length === 0;
  }
  if (file.startsWith('tickets/') && file.endsWith('.md')) {
    return validateDocument(root, filename, text, config, true).errors.length === 0;
  }
  return false;
}

function uniqueDestination(base, root, reserved) {
  let candidate = base;
  let suffix = 2;
  while (reserved.has(candidate) || fs.existsSync(path.join(root, ...candidate.split('/')))) {
    const parsed = path.posix.parse(base);
    candidate = `${parsed.dir ? `${parsed.dir}/` : ''}${parsed.name}-${suffix}${parsed.ext}`;
    suffix += 1;
  }
  reserved.add(candidate);
  return candidate;
}

export async function scanMigration(root, config, fromArgs = []) {
  const sources = sourcePaths(root, fromArgs);
  const entries = [];
  let ignoredFiles = 0;
  const reserved = new Set();
  for (const source of sources) {
    const gitInfo = sourceGit(source.path);
    source.commit = gitInfo.commit;
    const files = walkFiles(source.path);
    const documents = [];
    const allRelative = new Set(files.map((file) => rel(source.path, file)));
    for (const filename of files) {
      const relative = rel(source.path, filename);
      if (!relative.toLowerCase().endsWith('.md')) continue;
      const buffer = fs.readFileSync(filename);
      const text = buffer.toString('utf8');
      let action = source.inPlace ? 'move' : 'copy';
      let target = null;
      if (source.inPlace) {
        if (relative === 'INDEX.md' && text.startsWith('<!-- AUTO-GEN: このファイルは wiki-ops.mjs build')) continue;
        if (isValidManaged(root, filename, text, config)) continue;
        const special = rootSpecialAction(root, relative, text);
        if (special === 'keep') action = 'keep';
        if (special === 'legacy') {
          action = 'move';
          target = relative === 'AGENTS.md'
            ? `knowledge/${config.kinds[0].name}/legacy-agents.md`
            : `knowledge/${config.kinds[0].name}/legacy-index.md`;
        }
      }
      const metadata = metadataFor(relative, text, filename, config, gitInfo);
      if (target === null && action !== 'keep') {
        target = `knowledge/${metadata.kind}/${safeName(relative)}.md`;
      }
      if (action !== 'keep') {
        // 既に既定の行き先にある文書（knowledge/<kind>/ の frontmatter だけが欠けた物）は名前を変えない
        if (source.inPlace && target === relative && !reserved.has(target)) reserved.add(target);
        else target = uniqueDestination(target, root, reserved);
      }
      if (specialLegacy(relative, target, text, source.inPlace)) {
        metadata.ticket = 'GLOBAL';
        metadata.kind = config.kinds[0].name;
        metadata.status = 'archived';
      }
      const secrets = scanText(text);
      documents.push({
        source: source.id,
        from: relative,
        sha256: hashText(buffer),
        type: 'doc',
        action,
        ...(target ? { to: target } : {}),
        title: metadata.title,
        ticket: metadata.ticket,
        kind: metadata.kind,
        status: metadata.status || 'active',
        updated_at: metadata.updated_at,
        ...(metadata.author ? { author: metadata.author } : {}),
        duplicateOf: null,
        secrets,
        notes: metadata.notes,
      });
    }
    const assetPaths = new Set();
    for (const document of documents) {
      const filename = path.join(source.path, ...document.from.split('/'));
      const text = fs.readFileSync(filename, 'utf8');
      for (const target of linkTargets(text, filename)) {
        if (typeof target !== 'string') continue;
        if (!path.isAbsolute(target)) {
          const name = target.split('|')[0].split('#')[0].trim();
          const matches = files.filter((candidate) => {
            const relative = rel(source.path, candidate);
            if (relative.toLowerCase().endsWith('.md')) return false;
            return path.posix.basename(relative) === name;
          });
          if (matches.length === 1) assetPaths.add(rel(source.path, matches[0]));
          continue;
        }
        if (!isInside(source.path, target)) continue;
        const targetRelative = rel(source.path, target);
        if (!allRelative.has(targetRelative) || targetRelative.toLowerCase().endsWith('.md')) continue;
        assetPaths.add(targetRelative);
      }
    }
    for (const relative of files.map((file) => rel(source.path, file))) {
      if (relative.toLowerCase().endsWith('.md') || assetPaths.has(relative)) continue;
      ignoredFiles += 1;
    }
    for (const relative of [...assetPaths].sort(compareCodePoints)) {
      const filename = path.join(source.path, ...relative.split('/'));
      const buffer = fs.readFileSync(filename);
      const entry = {
        source: source.id,
        from: relative,
        sha256: hashText(buffer),
        type: 'asset',
        action: source.inPlace ? 'keep' : 'copy',
      };
      if (!source.inPlace) entry.to = `assets/${source.id}/${relative}`;
      entries.push(entry);
    }
    entries.push(...documents);
  }
  entries.sort((a, b) => {
    const bySource = sources.findIndex((source) => source.id === a.source) - sources.findIndex((source) => source.id === b.source);
    return bySource || compareCodePoints(a.from, b.from);
  });
  const firstTitles = new Map();
  for (const entry of entries) {
    if (entry.type !== 'doc' || !entry.to) continue;
    const normalized = entry.title.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    if (firstTitles.has(normalized)) entry.duplicateOf = firstTitles.get(normalized);
    else firstTitles.set(normalized, entry.to);
  }
  const plan = {
    schemaVersion: 1,
    createdAt: today(),
    sources: sources.map((source) => ({
      id: source.id,
      path: normalizedPath(source.path),
      inPlace: source.inPlace,
      commit: source.commit,
    })),
    entries,
  };
  savePlan(root, plan);
  const rendered = inspectPlan(root, config, plan);
  if (rendered.errors.length) {
    safeRemove(root, '.wiki-ops/migration/plan.md');
    return {
      exitCode: 1,
      status: 'INVALID_PLAN',
      ok: false,
      errors: rendered.errors,
      warnings: rendered.warnings,
      plan: PLAN_PATH,
      counts: countActions(entries),
      ignoredFiles,
      secretFiles: entries.filter((entry) => entry.secrets?.length).length,
    };
  }
  safeWriteFile(root, '.wiki-ops/migration/plan.md', renderPlanMarkdown(plan, rendered));
  return {
    exitCode: 0,
    status: 'OK',
    ok: true,
    errors: [],
    warnings: rendered.warnings,
    plan: PLAN_PATH,
    approveCode: approvalCode(plan),
    counts: countActions(entries),
    ignoredFiles,
    secretFiles: entries.filter((entry) => entry.secrets?.length).length,
  };
}

function specialLegacy(relative, target, text, inPlace) {
  return inPlace && target && ((relative === 'AGENTS.md' && !text.includes('.wiki-ops/PROTOCOL.md')) ||
    (relative === 'INDEX.md' && !text.startsWith('<!-- AUTO-GEN: このファイルは wiki-ops.mjs build')));
}

function issue(code, message, file) {
  return { code, ...(file ? { file } : {}), message };
}

export function inspectPlan(root, config, plan) {
  const errors = [];
  const warnings = [];
  if (!plan || typeof plan !== 'object') return { errors: [issue('PLAN_TYPE', 'plan はオブジェクトである必要があります')], warnings };
  if (plan.schemaVersion !== 1) errors.push(issue('PLAN_SCHEMA', 'schemaVersion は 1 である必要があります'));
  if (!validDate(plan.createdAt)) errors.push(issue('PLAN_DATE', 'createdAt が実在する日付ではありません'));
  if (!Array.isArray(plan.sources)) errors.push(issue('PLAN_SOURCES', 'sources が配列である必要があります'));
  if (!Array.isArray(plan.entries)) errors.push(issue('PLAN_ENTRIES', 'entries が配列である必要があります'));
  if (!Array.isArray(plan.sources) || !Array.isArray(plan.entries)) return { errors, warnings };
  const sources = new Map();
  for (const source of plan.sources) {
    if (!source || typeof source.id !== 'string' || typeof source.path !== 'string' || typeof source.inPlace !== 'boolean' ||
        sources.has(source.id)) {
      errors.push(issue('PLAN_SOURCE', 'source の id・path・inPlace が不正か重複しています'));
      continue;
    }
    // その場の取り込み元は wiki root の wiki だけ。外の取り込み元は wiki root と重ならない（外へ書かないため）
    const misplaced = source.inPlace
      ? source.id !== 'wiki' || !samePath(source.path, root)
      : samePath(source.path, root) || isInside(root, source.path) || isInside(source.path, root);
    if (misplaced) {
      errors.push(issue('PLAN_SOURCE', 'inPlace の取り込み元は wiki root（id: wiki）だけ・外の取り込み元は wiki root と重ならないこと', source.id));
      continue;
    }
    sources.set(source.id, source);
  }
  const destinations = new Map();
  const byKey = new Map();
  for (const [index, entry] of plan.entries.entries()) {
    const key = `${entry?.source}:${entry?.from}`;
    if (byKey.has(key)) errors.push(issue('PLAN_ENTRY_DUPLICATE', 'entry の source/from が重複しています', key));
    else byKey.set(key, entry);
    const source = sources.get(entry?.source);
    if (!source) errors.push(issue('PLAN_ENTRY_SOURCE', 'entry の source が sources にありません', key));
    if (!entry || !['doc', 'asset'].includes(entry.type)) errors.push(issue('PLAN_ENTRY_TYPE', 'type は doc または asset である必要があります', key));
    const allowed = source?.inPlace
      ? new Set(entry?.type === 'doc' ? ['move', 'keep', 'delete'] : ['move', 'keep'])
      : new Set(['copy', 'skip']);
    if (!allowed.has(entry?.action)) errors.push(issue('PLAN_ACTION', `${entry?.type || 'entry'} の action が取り込み元に対して不正です`, key));
    if (entry?.action === 'move' || entry?.action === 'copy') {
      const target = entry.to;
      if (typeof target !== 'string' || !target || path.posix.isAbsolute(target) || target.includes('\\') ||
          target.split('/').includes('..') || target.startsWith('./')) {
        errors.push(issue('PLAN_TO', 'to は wiki root からの / 区切り相対パスである必要があります', key));
      } else {
        try {
          resolveSafe(root, target);
          if (target.startsWith('.git/') || target.startsWith('.wiki-ops/')) {
            errors.push(issue('PLAN_TO_RESERVED', '.git/ または .wiki-ops/ の下には配置できません', key));
          }
        } catch {
          errors.push(issue('PLAN_TO', 'to は wiki root の中である必要があります', key));
        }
        if (entry.type === 'doc' && !target.endsWith('.md')) errors.push(issue('PLAN_TO_EXTENSION', 'doc の to は .md で終わる必要があります', key));
        if (destinations.has(target)) errors.push(issue('PLAN_TO_DUPLICATE', `to が重複しています: ${destinations.get(target)}`, key));
        else destinations.set(target, key);
        const targetAbs = path.join(root, ...target.split('/'));
        const sourceAbs = source && path.join(source.path, ...String(entry.from || '').split('/'));
        if (fs.existsSync(targetAbs) && !(sourceAbs && samePath(sourceAbs, targetAbs))) {
          errors.push(issue('PLAN_TO_EXISTS', `配置先は既に存在します: ${target}`, key));
        }
        if (entry.type === 'doc' && !target.startsWith('inbox/') && !target.startsWith('knowledge/')) {
          warnings.push(issue('OUTSIDE_MANAGED', '配置先は INDEX に出ません', key));
        }
      }
    }
    if (entry?.type === 'doc' && ['move', 'copy'].includes(entry.action)) {
      if (typeof entry.title !== 'string' || !entry.title.trim()) errors.push(issue('PLAN_TITLE', 'title は空でない文字列が必要です', key));
      if (!(entry.ticket === 'GLOBAL' || (typeof entry.ticket === 'string' && new RegExp(config.ticket.pattern).test(entry.ticket)))) {
        errors.push(issue('PLAN_TICKET', 'ticket が設定の形式に一致しません', key));
      }
      if (!config.kinds.some((kind) => kind.name === entry.kind)) errors.push(issue('PLAN_KIND', 'kind が設定にありません', key));
      if (!STATUS_VALUES.includes(entry.status)) errors.push(issue('PLAN_STATUS', 'status が不正です', key));
      if (!validDate(entry.updated_at)) errors.push(issue('PLAN_DATE', 'updated_at が実在する日付ではありません', key));
      if (entry.author !== undefined && (typeof entry.author !== 'string' || !MEMBER_PATTERN.test(entry.author))) {
        errors.push(issue('PLAN_AUTHOR', 'author がメンバー名の規則に合いません', key));
      }
    }
    if (entry && entry.duplicateOf !== null && entry.duplicateOf !== undefined) {
      if (!plan.entries.some((other) => other !== entry && other.to === entry.duplicateOf)) {
        errors.push(issue('PLAN_DUPLICATE_OF', 'duplicateOf は別の entry の to である必要があります', key));
      }
    }
  }
  errors.sort((a, b) => compareCodePoints(a.file || '', b.file || '') || compareCodePoints(a.code, b.code));
  warnings.sort((a, b) => compareCodePoints(a.file || '', b.file || '') || compareCodePoints(a.code, b.code));
  return { errors, warnings };
}

export function renderMigration(root, config) {
  const loaded = parsePlan(root);
  if (loaded.error) {
    safeRemove(root, '.wiki-ops/migration/plan.md');
    return { exitCode: 1, status: 'INVALID_PLAN', ok: false, errors: [loaded.error], warnings: [] };
  }
  const checked = inspectPlan(root, config, loaded.plan);
  if (checked.errors.length) {
    safeRemove(root, '.wiki-ops/migration/plan.md');
    return {
      exitCode: 1,
      status: 'INVALID_PLAN',
      ok: false,
      errors: checked.errors,
      warnings: checked.warnings,
    };
  }
  safeWriteFile(root, '.wiki-ops/migration/plan.md', renderPlanMarkdown(loaded.plan, checked));
  return {
    exitCode: 0,
    status: 'OK',
    ok: true,
    errors: [],
    warnings: checked.warnings,
    approveCode: approvalCode(loaded.plan),
    counts: countActions(loaded.plan.entries),
  };
}

function sourceAbsolute(source, entry) {
  const relative = entry.from;
  if (typeof relative !== 'string' || relative.includes('\\') || relative.split('/').includes('..') ||
      path.posix.isAbsolute(relative)) throw new Error(`取り込み元のパスが不正です: ${entry.source}:${relative}`);
  const absolute = path.resolve(source.path, ...relative.split('/'));
  if (!isInside(source.path, absolute)) throw new Error(`取り込み元の外のパスです: ${entry.source}:${relative}`);
  return absolute;
}

function nextBackupTag(root) {
  const stamp = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const base = `migrate-backup/${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
  let tag = base;
  let suffix = 2;
  while (tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])) {
    tag = `${base}-${suffix}`;
    suffix += 1;
  }
  return tag;
}

function rewriteFrontmatter(text, entry, source) {
  const parsed = parseFrontmatter(text);
  const contract = {
    title: entry.title,
    ticket: entry.ticket,
    kind: entry.kind,
    status: entry.status,
    updated_at: entry.updated_at,
  };
  if (entry.author) contract.author = entry.author;
  else if (parsed.data?.author) contract.author = parsed.data.author;
  const extras = {};
  for (const [key, value] of Object.entries(parsed.data || {})) {
    const migratedKey = key === MIGRATED_KEY && !source.inPlace;
    if (!(key in contract) && !['title', 'ticket', 'kind', 'status', 'updated_at'].includes(key) && !migratedKey) {
      extras[key] = value;
    }
  }
  const ordered = { ...contract };
  if (!source.inPlace) ordered[MIGRATED_KEY] =`${source.id}:${entry.from}@${source.commit || 'nogit'}`;
  Object.assign(ordered, extras);
  if (parsed.error === 'FM_MISSING') {
    return `${serializeFrontmatter(ordered)}\n\n${parsed.body}`;
  }
  if (parsed.error) {
    const normalized = String(text).replace(/\r\n?/g, '\n');
    let end = normalized.indexOf('\n---\n', 4);
    let body = normalized;
    let raw = normalized;
    if (end < 0 && normalized.endsWith('\n---')) end = normalized.length - 4;
    if (end >= 0) {
      raw = normalized.slice(4, end);
      body = normalized.slice(end).startsWith('\n---\n')
        ? normalized.slice(end + 5)
        : '';
    }
    return `${serializeFrontmatter(ordered)}\n\n<!-- 取り込み前の frontmatter -->\n\`\`\`yaml\n${raw}\n\`\`\`\n\n${body}`;
  }
  return `${serializeFrontmatter(ordered)}\n\n${parsed.body.replace(/^\n+/, '')}`;
}

function splitDestination(dest) {
  const hashAt = dest.indexOf('#');
  const queryAt = dest.indexOf('?');
  const positions = [hashAt, queryAt].filter((value) => value >= 0);
  const at = positions.length ? Math.min(...positions) : dest.length;
  return { rawPath: dest.slice(0, at), suffix: dest.slice(at) };
}

function encodedRelative(fromFile, toFile) {
  const value = path.posix.relative(path.posix.dirname(fromFile), toFile) || path.posix.basename(toFile);
  return value.split('/').map((part) => encodeURIComponent(part)).join('/');
}

function resolveInventory(root, sources, entries) {
  const placed = new Map();
  const finalFiles = new Map();
  for (const entry of entries) {
    const source = sources.get(entry.source);
    if (!source) continue;
    const fromAbs = path.resolve(source.path, ...entry.from.split('/'));
    if (['move', 'copy'].includes(entry.action)) {
      placed.set(normalizedPath(fromAbs), entry.to);
      finalFiles.set(entry.to, { entry, source, fromAbs, original: entry.from });
    } else if (entry.action === 'keep') {
      placed.set(normalizedPath(fromAbs), entry.from);
      finalFiles.set(entry.from, { entry, source, fromAbs, original: entry.from });
    }
  }
  const files = walkFiles(root, new Set(['.git', '.wiki-ops']));
  for (const filename of files) {
    const relative = rel(root, filename);
    if (relative.startsWith('.wiki-ops/') || relative.startsWith('.git/')) continue;
    if (!placed.has(normalizedPath(filename))) placed.set(normalizedPath(filename), relative);
    if (!relative.toLowerCase().endsWith('.md') && !finalFiles.has(relative)) continue;
    if (!finalFiles.has(relative)) finalFiles.set(relative, { source: sources.get('wiki'), fromAbs: filename, original: relative });
  }
  return { placed, finalFiles };
}

function buildSourceIndex(source, entries) {
  const byPath = new Map();
  const byBase = new Map();
  const addBase = (name, entry) => {
    const list = byBase.get(name) || [];
    list.push(entry);
    byBase.set(name, list);
  };
  for (const entry of entries.filter((item) => item.source === source.id)) {
    const relative = entry.from;
    const extensionless = relative.replace(/\.md$/i, '');
    if (entry.type === 'doc') byPath.set(extensionless, entry);
    addBase(path.posix.basename(entry.type === 'doc' ? extensionless : relative), entry);
  }
  if (source.id === 'wiki') {
    const plannedTargets = new Set(entries
      .filter((entry) => entry.source === 'wiki' && ['move', 'copy'].includes(entry.action) && entry.to)
      .map((entry) => entry.to));
    for (const filename of walkFiles(source.path, new Set(['.git', '.wiki-ops']))) {
      const relative = rel(source.path, filename);
      if (plannedTargets.has(relative)) continue;
      const document = relative.toLowerCase().endsWith('.md');
      const kept = {
        source: 'wiki', from: relative, type: document ? 'doc' : 'asset', action: 'keep', to: relative,
      };
      if (document) byPath.set(relative.replace(/\.md$/i, ''), kept);
      addBase(path.posix.basename(document ? relative.replace(/\.md$/i, '') : relative), kept);
    }
  }
  return { byPath, byBase };
}

function inventoryEntry(index, name, desiredType) {
  const exact = index.byPath.get(name.replace(/\.md$/i, ''));
  if (exact && (!desiredType || exact.type === desiredType)) return exact;
  const matches = (index.byBase.get(name) || []).filter((entry) =>
    entry.type === desiredType && (entry.type === 'doc' ? entry.from.replace(/\.md$/i, '').split('/').at(-1) : entry.from.split('/').at(-1)) === name
  );
  const unique = new Map(matches.map((entry) => [`${entry.source}:${entry.from}`, entry]));
  return unique.size === 1 ? [...unique.values()][0] : null;
}

function rewriteLinks(text, file, info, inventory, sources, entries, output) {
  const masked = maskCode(text);
  let rewritten = String(text);
  const markdownMatches = [...masked.matchAll(MARKDOWN_LINK)];
  for (const match of markdownMatches.reverse()) {
    const dest = match[2] || match[3];
    if (!dest || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(dest) || dest.startsWith('#')) continue;
    const split = splitDestination(dest);
    let decoded = split.rawPath;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Leave invalid escaping literal.
    }
    const targetAbs = path.resolve(path.dirname(info.fromAbs), ...decoded.split('/'));
    const placedTo = inventory.placed.get(normalizedPath(targetAbs));
    if (placedTo) {
      const next = `${encodedRelative(file, placedTo)}${split.suffix}`;
      if (next !== dest) {
        // リンクの文字が行き先と同じ文字列でも、行き先の側を置き換える
        const destIndex = match[0].indexOf(dest, match[0].indexOf(']('));
        const start = match.index + destIndex;
        rewritten = `${rewritten.slice(0, start)}${next}${rewritten.slice(start + dest.length)}`;
        output.linksRewritten += 1;
      }
    } else {
      output.unresolvedLinks.push({ file, dest });
    }
  }
  const wiki = [...maskCode(rewritten).matchAll(WIKILINK)];
  const sourceIndex = output.sourceIndexes.get(info.source.id) || buildSourceIndex(info.source, entries);
  output.sourceIndexes.set(info.source.id, sourceIndex);
  for (const match of wiki.reverse()) {
    const [namePart, alias] = match[2].split('|', 2);
    const [name, heading] = namePart.split('#', 2);
    const cleanName = name.trim();
    const target = inventoryEntry(sourceIndex, cleanName, 'doc') || inventoryEntry(sourceIndex, cleanName, 'asset');
    if (!target || !['move', 'copy', 'keep'].includes(target.action) || !target.to && target.action !== 'keep') {
      output.unresolvedLinks.push({ file, dest: match[2] });
      continue;
    }
    const targetFile = target.to || target.from;
    const display = alias?.trim() || `${cleanName}${heading ? ` > ${heading}` : ''}`;
    // 見出しは GitHub / GitLab のアンカーの形（小文字・記号を除く・空白は -）
    const anchor = heading ? heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-') : '';
    const suffix = anchor ? `#${encodeURIComponent(anchor)}` : '';
    const relative = `${encodedRelative(file, targetFile)}${suffix}`;
    const replacement = `${target.type === 'asset' && match[1] ? '!' : ''}[${display}](${relative})`;
    rewritten = `${rewritten.slice(0, match.index)}${replacement}${rewritten.slice(match.index + match[0].length)}`;
    output.wikilinksConverted += 1;
  }
  return rewritten;
}

function trackedFiles(root) {
  return new Set(git(root, ['ls-files', '-z'], { encoding: 'buffer' }).stdout
    .toString('utf8').split('\0').filter(Boolean));
}

export async function applyMigration(root, config, local, approve) {
  const loaded = parsePlan(root);
  if (loaded.error) return { exitCode: 1, status: 'INVALID_PLAN', ok: false, errors: [loaded.error], warnings: [], backupTag: null };
  const checked = inspectPlan(root, config, loaded.plan);
  if (checked.errors.length) return {
    exitCode: 1,
    status: 'INVALID_PLAN',
    ok: false,
    errors: checked.errors,
    warnings: checked.warnings,
    backupTag: null,
  };
  const code = approvalCode(loaded.plan);
  if (approve !== code) return {
    exitCode: 1,
    status: 'APPROVAL_MISMATCH',
    ok: false,
    errors: [{ code: 'APPROVAL_MISMATCH', message: `承認コードが一致しません。現在: ${code}` }],
    warnings: checked.warnings,
    backupTag: null,
  };
  const sources = new Map(loaded.plan.sources.map((source) => [source.id, source]));
  const staleErrors = [];
  for (const entry of loaded.plan.entries.filter((item) => ['move', 'copy', 'delete'].includes(item.action))) {
    try {
      const source = sources.get(entry.source);
      const filename = sourceAbsolute(source, entry);
      const sha = hashText(fs.readFileSync(filename));
      if (sha !== entry.sha256) staleErrors.push({ code: 'STALE_PLAN', file: `${entry.source}:${entry.from}`, message: 'scan 後に取り込み元が変わりました' });
      if (['move', 'copy'].includes(entry.action)) {
        const targetAbs = resolveSafe(root, entry.to);
        if (fs.existsSync(targetAbs) && !(source.inPlace && samePath(filename, targetAbs))) {
          staleErrors.push({ code: 'STALE_PLAN', file: entry.to, message: '配置先が既に存在します' });
        }
      }
    } catch (error) {
      staleErrors.push({ code: 'STALE_PLAN', file: `${entry.source}:${entry.from}`, message: error.message });
    }
  }
  if (staleErrors.length) return {
    exitCode: 1,
    status: 'STALE_PLAN',
    ok: false,
    errors: staleErrors,
    warnings: checked.warnings,
    backupTag: null,
  };
  const state = await checkSyncState(root, config);
  if (!state.ok) return {
    exitCode: 2,
    status: 'BAD_STATE',
    ok: false,
    errors: state.errors.map((message) => ({ code: 'BAD_STATE', message })),
    warnings: checked.warnings,
    backupTag: null,
  };
  let backupTag = null;
  const output = {
    moved: 0,
    copied: 0,
    deleted: 0,
    linksRewritten: 0,
    wikilinksConverted: 0,
    unresolvedLinks: [],
    sourceIndexes: new Map(),
  };
  try {
    if (tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])) {
      backupTag = nextBackupTag(root);
      git(root, ['tag', backupTag, 'HEAD']);
    }
    const tracked = trackedFiles(root);
    for (const entry of loaded.plan.entries) {
      const source = sources.get(entry.source);
      const fromAbs = sourceAbsolute(source, entry);
      if (entry.action === 'move') {
        if (!fs.existsSync(fromAbs)) throw new Error(`移動元がありません: ${entry.source}:${entry.from}`);
        const toAbs = resolveSafe(root, entry.to);
        fs.mkdirSync(path.dirname(toAbs), { recursive: true });
        if (entry.to !== entry.from) {
          if (tracked.has(entry.from)) git(root, ['mv', '--', entry.from, entry.to]);
          else fs.renameSync(fromAbs, toAbs);
        }
        output.moved += 1;
      } else if (entry.action === 'copy') {
        if (entry.type === 'asset') safeCopyFile(root, fromAbs, entry.to);
        output.copied += 1;
      } else if (entry.action === 'delete') {
        if (tracked.has(entry.from)) git(root, ['rm', '-q', '--', entry.from]);
        else safeRemove(root, entry.from);
        output.deleted += 1;
      }
    }
    const inventory = resolveInventory(root, sources, loaded.plan.entries);
    const placedDocs = loaded.plan.entries.filter((entry) => entry.type === 'doc' && ['move', 'copy'].includes(entry.action));
    const processFiles = new Map();
    for (const entry of placedDocs) {
      const source = sources.get(entry.source);
      const fromAbs = path.resolve(source.path, ...entry.from.split('/'));
      processFiles.set(entry.to, { entry, source, fromAbs, original: entry.from });
    }
    for (const filename of walkFiles(root, new Set(['.git', '.wiki-ops']))) {
      const relative = rel(root, filename);
      if (!relative.toLowerCase().endsWith('.md') || relative.startsWith('.wiki-ops/') || relative.startsWith('.git/')) continue;
      if (processFiles.has(relative)) continue;
      const entry = loaded.plan.entries.find((item) =>
        item.source === 'wiki' && item.from === relative && ['move', 'copy', 'delete'].includes(item.action));
      if (entry) continue;
      processFiles.set(relative, { entry: null, source: sources.get('wiki'), fromAbs: filename, original: relative });
    }
    for (const [file, info] of [...processFiles].sort((a, b) => compareCodePoints(a[0], b[0]))) {
      const available = info.entry?.action === 'copy' || fs.existsSync(path.join(root, ...file.split('/')));
      if (!available) continue;
      let text = info.entry?.action === 'copy'
        ? fs.readFileSync(info.fromAbs, 'utf8')
        : fs.readFileSync(path.join(root, ...file.split('/')), 'utf8');
      // CRLF のままだと maskCode の位置とずれる
      text = text.replace(/\r\n?/g, '\n');
      if (info.entry) text = rewriteFrontmatter(text, info.entry, info.source);
      const original = text;
      text = rewriteLinks(text, file, info, inventory, sources, loaded.plan.entries, output);
      if (text !== original || info.entry) safeWriteFile(root, file, text);
    }
    git(root, ['add', '-A']);
    const buildWarnings = [];
    let devRepo = null;
    try {
      devRepo = resolveDevRepo(root, config, local, { cwd: process.cwd() });
    } catch (error) {
      buildWarnings.push({ code: 'DEV_REPO_UNRESOLVED', message: error.message });
    }
    const buildResult = await build(root, config, { devRepo });
    buildWarnings.push(...buildResult.warnings);
    git(root, ['add', '-A']);
    const validation = await validate(root, config);
    const docCount = placedDocs.length;
    let commit = tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.stdout.trim() || null;
    let staged = false;
    try {
      git(root, ['diff', '--cached', '--quiet']);
    } catch (error) {
      if (error.status !== 1) throw error;
      staged = true;
    }
    if (staged) {
      git(root, ['commit', '-q', '-m', `wiki-ops: 既存のノウハウを取り込む（${docCount} 件）`]);
      commit = git(root, ['rev-parse', 'HEAD']).stdout.trim();
    }
    output.unresolvedLinks.sort((a, b) => compareCodePoints(a.file, b.file) || compareCodePoints(a.dest, b.dest));
    return {
      exitCode: validation.errors.length ? 1 : 0,
      status: validation.errors.length ? 'APPLIED_WITH_ERRORS' : 'APPLIED',
      ok: validation.errors.length === 0,
      errors: validation.errors,
      warnings: [...checked.warnings, ...buildWarnings, ...validation.warnings],
      commit,
      backupTag,
      moved: output.moved,
      copied: output.copied,
      deleted: output.deleted,
      linksRewritten: output.linksRewritten,
      wikilinksConverted: output.wikilinksConverted,
      unresolvedLinks: output.unresolvedLinks,
      pendingMerges: loaded.plan.entries
        .filter((entry) => entry.duplicateOf && entry.to)
        .map((entry) => ({ file: entry.to, into: entry.duplicateOf })),
    };
  } catch (error) {
    return {
      exitCode: 1,
      status: 'ERROR',
      ok: false,
      errors: [{ code: 'EXCEPTION', message: error.stderr ? `${error.message}: ${error.stderr.trim()}` : error.message }],
      warnings: checked.warnings,
      backupTag,
      message: backupTag ? `変更は作業ツリーに残しています。戻す場合は git reset --hard ${backupTag}` : '変更は作業ツリーに残しています。',
      ...output,
      sourceIndexes: undefined,
    };
  }
}
