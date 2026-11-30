import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { execFileSync } from 'node:child_process';

const MEMBER_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

function normalizeText(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n');
  return normalized.replace(/\n*$/, '') + '\n';
}

function canonicalPath(value) {
  let resolved;
  try {
    resolved = fs.realpathSync.native(value);
  } catch {
    resolved = path.resolve(value);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function rel(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

export function samePath(a, b) {
  return canonicalPath(a) === canonicalPath(b);
}

export function isWithin(parent, child) {
  const relative = path.relative(canonicalPath(parent), canonicalPath(child));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function isInside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveSafe(root, target) {
  if (path.isAbsolute(target) || path.win32.isAbsolute(target)) {
    if (!isInside(root, target)) {
      throw new Error(`wiki root の外へのパスです: ${target}`);
    }
    return path.resolve(target);
  }
  const resolved = path.resolve(root, target);
  if (!isInside(root, resolved)) {
    throw new Error(`wiki root の外へのパスです: ${target}`);
  }
  return resolved;
}

export function safeWriteFile(root, target, content) {
  const filename = resolveSafe(root, target);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, normalizeText(content), 'utf8');
  return filename;
}

export function safeRemove(root, target) {
  const filename = resolveSafe(root, target);
  fs.rmSync(filename, { force: true });
  return filename;
}

export function safeCopyFile(root, sourceAbs, target) {
  const filename = resolveSafe(root, target);
  if (!path.isAbsolute(sourceAbs)) throw new Error(`コピー元は絶対パスが必要です: ${sourceAbs}`);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.copyFileSync(sourceAbs, filename);
  return filename;
}

function findWikiRoot(start) {
  let current = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(current, '.wiki-ops', 'config.json'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function findRoot(explicitRoot, scriptFile, cwd = process.cwd()) {
  if (explicitRoot) return path.resolve(cwd, explicitRoot);
  const scriptParent = path.dirname(path.dirname(scriptFile));
  if (fs.existsSync(path.join(scriptParent, '.wiki-ops', 'config.json'))) {
    return scriptParent;
  }
  return findWikiRoot(cwd);
}

export function loadJson(root, relative, optional = false) {
  const filename = path.join(root, relative);
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(`${relative} を読み込めません: ${error.message}`);
  }
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} は空でない文字列が必要です`);
  }
}

export function loadConfig(root) {
  const config = loadJson(root, path.join('.wiki-ops', 'config.json'));
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('config.json はオブジェクトである必要があります');
  }
  if (config.schemaVersion !== 1) throw new Error('schemaVersion は 1 である必要があります');
  for (const key of ['devRepoName', 'devRepoPath', 'remote', 'branch', 'language']) {
    requireString(config[key], key);
  }
  if (!config.ticket || typeof config.ticket.pattern !== 'string' || typeof config.ticket.example !== 'string') {
    throw new Error('ticket.pattern と ticket.example が必要です');
  }
  try {
    new RegExp(config.ticket.pattern);
  } catch {
    throw new Error('ticket.pattern が正規表現ではありません');
  }
  if (!Array.isArray(config.kinds) || config.kinds.length === 0) {
    throw new Error('kinds は 1 個以上必要です');
  }
  const names = new Set();
  for (const kind of config.kinds) {
    if (!kind || !/^[a-z][a-z0-9_-]*$/.test(kind.name) || typeof kind.label !== 'string' || names.has(kind.name)) {
      throw new Error('kinds の name/label が不正か重複しています');
    }
    names.add(kind.name);
  }
  if (!Array.isArray(config.ticketStatuses) || config.ticketStatuses.length === 0 ||
      config.ticketStatuses.some((item) => typeof item !== 'string' || !item)) {
    throw new Error('ticketStatuses は 1 個以上の文字列が必要です');
  }
  if (!Number.isInteger(config.inboxRetentionDays) || config.inboxRetentionDays <= 0) {
    throw new Error('inboxRetentionDays は正の整数が必要です');
  }
  if (typeof config.vaultGuard !== 'boolean') throw new Error('vaultGuard は boolean が必要です');
  return config;
}

export function loadLocal(root) {
  const local = loadJson(root, path.join('.wiki-ops', 'local.json'), true);
  if (local == null) return {};
  if (typeof local !== 'object' || Array.isArray(local)) {
    throw new Error('local.json はオブジェクトである必要があります');
  }
  if (local.member !== undefined && typeof local.member !== 'string') {
    throw new Error('local.json の member は文字列が必要です');
  }
  if (local.devRepoPath !== undefined && typeof local.devRepoPath !== 'string') {
    throw new Error('local.json の devRepoPath は文字列が必要です');
  }
  if (local.personalPaths !== undefined &&
      (!Array.isArray(local.personalPaths) ||
       local.personalPaths.some((item) => typeof item !== 'string'))) {
    throw new Error('local.json の personalPaths は文字列の配列が必要です');
  }
  return local;
}

function gitEnv() {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0' };
}

export function resolveDevRepo(root, config, local = {}, options = {}) {
  let value;
  let base;
  if (options.devRepo !== undefined) {
    value = options.devRepo;
    base = options.cwd || process.cwd();
  } else if (process.env.WIKI_DEV_REPO_PATH) {
    value = process.env.WIKI_DEV_REPO_PATH;
    base = options.cwd || process.cwd();
  } else if (local.devRepoPath !== undefined) {
    value = local.devRepoPath;
    base = root;
  } else {
    value = config.devRepoPath;
    base = root;
  }
  const candidate = path.resolve(base, value);
  try {
    const top = execFileSync('git', ['-c', 'core.quotepath=false', '-C', candidate, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      shell: false,
      env: gitEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const resolved = path.resolve(top);
    if (!options.allowSameRoot && samePath(resolved, root)) throw new Error('wiki root と同じです');
    return resolved;
  } catch (error) {
    throw new Error(`dev-repo を解決できません: ${candidate}${error.message ? ` (${error.message.split('\n')[0]})` : ''}`);
  }
}

export function resolveMember(root, local = {}, explicit) {
  let member = explicit || process.env.WIKI_MEMBER || local.member;
  if (!member) {
    try {
      const name = execFileSync('git', ['-c', 'core.quotepath=false', '-C', root, 'config', 'user.name'], {
        encoding: 'utf8',
        shell: false,
        env: gitEnv(),
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      member = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9._-]/g, '');
    } catch {
      member = '';
    }
  }
  if (!MEMBER_PATTERN.test(member || '')) {
    throw new Error('メンバー名が不正です。.wiki-ops/local.json に member を設定してください');
  }
  return member;
}

export async function listMarkdown(root, directories) {
  const found = [];
  async function visit(directory) {
    let entries;
    try {
      entries = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => compareCodePoints(a.name, b.name));
    await Promise.all(entries.map(async (entry) => {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filename);
      else if (entry.isFile() && entry.name.endsWith('.md')) found.push(filename);
    }));
  }
  await Promise.all(directories.map((directory) => visit(path.join(root, directory))));
  return found.sort((a, b) => compareCodePoints(rel(root, a), rel(root, b)));
}

export async function listTree(root) {
  const found = [];
  async function visit(directory) {
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => compareCodePoints(a.name, b.name));
    await Promise.all(entries.map(async (entry) => {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === '.wiki-ops' || entry.name === 'node_modules') return;
        await visit(filename);
      } else if (entry.isFile()) {
        found.push(filename);
      }
    }));
  }
  await visit(root);
  return found.sort((a, b) => compareCodePoints(rel(root, a), rel(root, b)));
}

export function ticketFileName(ticket) {
  return ticket.replace(/^#/, '').replace(/[^A-Za-z0-9._-]/g, '_');
}

export function compareCodePoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function today() {
  if (process.env.WIKI_OPS_TODAY) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(process.env.WIKI_OPS_TODAY)) {
      throw new Error('WIKI_OPS_TODAY は YYYY-MM-DD である必要があります');
    }
    return process.env.WIKI_OPS_TODAY;
  }
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export { normalizeText };
