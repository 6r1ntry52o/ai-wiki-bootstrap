#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { doctor } from './lib/doctor.mjs';
import { serializeFrontmatter } from './lib/frontmatter.mjs';
import { build } from './lib/index-builder.mjs';
import { git, syncPull, syncPush } from './lib/git.mjs';
import { applyMigration, renderMigration, scanMigration } from './lib/migrate.mjs';
import {
  findRoot,
  loadConfig,
  loadLocal,
  resolveDevRepo,
  resolveMember,
  safeWriteFile,
  ticketFileName,
  today,
} from './lib/paths.mjs';
import { checkStale, collectDocuments } from './lib/stale-checker.mjs';
import { validate } from './lib/validate.mjs';

const scriptFile = fileURLToPath(import.meta.url);
const FROM_OPTION = '--from';
const usage = `使い方:
  node wiki-ops.mjs doctor [--root <path>] [--dev-repo <path>] [--personal <path>]... [--json]
  node wiki-ops.mjs validate [--root <path>] [--json]
  node wiki-ops.mjs build [--check] [--root <path>] [--dev-repo <path>] [--json]
  node wiki-ops.mjs check-stale [--root <path>] [--dev-repo <path>] [--json]
  node wiki-ops.mjs sync --pull [--no-build] [--root <path>] [--dev-repo <path>] [--json]
  node wiki-ops.mjs sync --push -m <msg> [--max-retries <n>] [--abort-on-conflict] [--root <path>] [--json]
  node wiki-ops.mjs new --ticket <ID> --kind <kind> --title <title> [--slug <slug>] [--member <name>] [--ref <path>]... [--root <path>] [--json]
  node wiki-ops.mjs refs <path>... [--root <path>] [--dev-repo <path>] [--json]
  node wiki-ops.mjs migrate scan [--from <dir>]... [--root <path>] [--json]
  node wiki-ops.mjs migrate render [--root <path>] [--json]
  node wiki-ops.mjs migrate apply --approve <code> [--root <path>] [--json]
`;

class CliError extends Error {
  constructor(message, exitCode = 2, code = 'USAGE') {
    super(message);
    this.exitCode = exitCode;
    this.code = code;
  }
}

function parseArgs(argv) {
  const parsed = {
    command: null,
    json: false,
    root: undefined,
    devRepo: undefined,
    check: false,
    pull: false,
    push: false,
    noBuild: false,
    abortOnConflict: false,
    maxRetries: 3,
    ticket: undefined,
    kind: undefined,
    title: undefined,
    slug: undefined,
    member: undefined,
    message: undefined,
    approve: undefined,
    personalPaths: [],
    froms: [],
    refs: [],
    positionals: [],
  };
  const valueOptions = new Map([
    ['--root', 'root'],
    ['--dev-repo', 'devRepo'],
    ['--ticket', 'ticket'],
    ['--kind', 'kind'],
    ['--title', 'title'],
    ['--slug', 'slug'],
    ['--member', 'member'],
    ['--max-retries', 'maxRetries'],
    ['--ref', 'ref'],
    [FROM_OPTION, 'froms'],
    ['--approve', 'approve'],
    ['--personal', 'personal'],
    ['-m', 'message'],
  ]);
  const flags = new Map([
    ['--json', 'json'],
    ['--check', 'check'],
    ['--pull', 'pull'],
    ['--push', 'push'],
    ['--no-build', 'noBuild'],
    ['--abort-on-conflict', 'abortOnConflict'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (valueOptions.has(arg)) {
      if (index + 1 >= argv.length) throw new CliError(`${arg} の値が必要です`);
      const key = valueOptions.get(arg);
      const value = argv[index + 1];
      index += 1;
      if (key === 'ref') parsed.refs.push(value);
      else if (key === 'personal') parsed.personalPaths.push(value);
      else if (key === 'froms') parsed.froms.push(value);
      else parsed[key] = value;
    } else if (flags.has(arg)) {
      parsed[flags.get(arg)] = true;
    } else if (arg.startsWith('-')) {
      throw new CliError(`不明なオプション: ${arg}`);
    } else if (!parsed.command) {
      parsed.command = arg;
    } else {
      parsed.positionals.push(arg);
    }
  }
  if (typeof parsed.maxRetries !== 'number') {
    if (!/^\d+$/.test(parsed.maxRetries) || Number(parsed.maxRetries) < 1) {
      throw new CliError('--max-retries は 1 以上の整数が必要です');
    }
    parsed.maxRetries = Number(parsed.maxRetries);
  }
  return parsed;
}

function commandError(command, status, error, extra = {}) {
  return {
    command,
    status,
    ok: false,
    errors: [{ code: error.code || 'USAGE', message: error.message }],
    warnings: [],
    ...extra,
  };
}

function errorOutput(command, error) {
  const message = error instanceof Error ? error.message : String(error);
  if (error.exitCode === 2) {
    return { exitCode: 2, result: commandError(command, 'ERROR', { code: error.code || 'USAGE', message }) };
  }
  return { exitCode: 1, result: commandError(command, 'ERROR', { code: 'EXCEPTION', message }) };
}

function printJson(result) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

function printHuman(result) {
  const state = result.status || (result.ok ? 'OK' : 'ERROR');
  process.stdout.write(`${state}\n`);
  if (result.command === 'doctor') {
    for (const check of result.checks || []) {
      const marker = check.ok ? '✓' : check.level === 'warning' ? '!' : '✗';
      process.stdout.write(`${marker} ${check.id} ${check.message}\n`);
    }
    return;
  }
  for (const error of result.errors || []) {
    const location = error.file ? ` ${error.file}${error.line ? `:${error.line}` : ''}` : '';
    process.stdout.write(`エラー ${error.code}${location}: ${error.message}\n`);
  }
  for (const warning of result.warnings || []) {
    const location = warning.file ? ` ${warning.file}${warning.line ? `:${warning.line}` : ''}` : '';
    process.stdout.write(`警告 ${warning.code}${location}: ${warning.message}\n`);
  }
  if (result.command === 'refs') {
    for (const ref of result.refs || []) process.stdout.write(`  - ${ref}\n`);
  }
  if (result.command === 'new' && result.path) process.stdout.write(`${result.path}\n`);
}

function enforceShape(parsed) {
  const commonAllowedPositionals = new Set(['refs', 'migrate']);
  if (!commonAllowedPositionals.has(parsed.command) && parsed.positionals.length) {
    throw new CliError('不要な位置引数があります');
  }
  if (parsed.command !== 'doctor' && parsed.personalPaths.length) {
    throw new CliError('--personal は doctor にだけ指定できます');
  }
  if (parsed.command === 'doctor') {
    if (parsed.check || parsed.pull || parsed.push || parsed.noBuild || parsed.abortOnConflict ||
        parsed.maxRetries !== 3 || parsed.ticket || parsed.kind || parsed.title || parsed.slug ||
        parsed.member || parsed.message || parsed.approve || parsed.froms.length || parsed.refs.length) {
      throw new CliError('doctor に使えないオプションがあります');
    }
  } else if (parsed.command === 'validate') {
    if (parsed.check || parsed.pull || parsed.push || parsed.noBuild) throw new CliError('validate に使えないオプションがあります');
  } else if (parsed.command === 'build') {
    if (parsed.pull || parsed.push || parsed.noBuild || parsed.message) throw new CliError('build に使えないオプションがあります');
  } else if (parsed.command === 'check-stale') {
    if (parsed.pull || parsed.push || parsed.check || parsed.noBuild) throw new CliError('check-stale に使えないオプションがあります');
  } else if (parsed.command === 'sync') {
    if (parsed.pull === parsed.push) throw new CliError('sync では --pull または --push の一方を指定してください');
    if (parsed.pull && (parsed.message || parsed.abortOnConflict)) throw new CliError('sync --pull に使えないオプションがあります');
    if (parsed.push && parsed.noBuild) throw new CliError('sync --push に使えないオプションがあります');
  } else if (parsed.command === 'new') {
    if (!parsed.ticket || !parsed.kind || !parsed.title) throw new CliError('new には --ticket --kind --title が必要です');
  } else if (parsed.command === 'refs') {
    if (!parsed.positionals.length) throw new CliError('refs には path が必要です');
  } else if (parsed.command === 'migrate') {
    if (parsed.positionals.length !== 1 || !['scan', 'render', 'apply'].includes(parsed.positionals[0])) {
      throw new CliError('migrate には scan / render / apply のいずれかが必要です');
    }
    const subcommand = parsed.positionals[0];
    if (subcommand !== 'scan' && parsed.froms.length) throw new CliError(`migrate ${subcommand} に ${FROM_OPTION} は使えません`);
    if (subcommand !== 'apply' && parsed.approve) throw new CliError(`migrate ${subcommand} に --approve は使えません`);
    if (subcommand === 'apply' && !parsed.approve) throw new CliError('migrate apply には --approve が必要です');
    if (parsed.check || parsed.pull || parsed.push || parsed.noBuild || parsed.abortOnConflict ||
        parsed.ticket || parsed.kind || parsed.title || parsed.slug || parsed.member || parsed.message ||
        parsed.devRepo || parsed.refs.length) {
      throw new CliError(`migrate ${subcommand} に使えないオプションがあります`);
    }
  } else {
    throw new CliError('不明なコマンドです');
  }
}

async function withBuildWarnings(root, config, local, parsed) {
  try {
    return { devRepo: resolveDevRepo(root, config, local, { devRepo: parsed.devRepo, cwd: process.cwd() }), warnings: [] };
  } catch (error) {
    return { devRepo: null, warnings: [{ code: 'DEV_REPO_UNRESOLVED', message: error.message }] };
  }
}

function normalizeDevPath(devRepo, input) {
  const candidate = path.isAbsolute(input) ? path.resolve(input) : path.resolve(devRepo, input);
  const relative = path.relative(devRepo, candidate);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new CliError(`dev-repo の外のパスです: ${input}`, 2, 'DEV_PATH_OUTSIDE');
  }
  return relative.split(path.sep).join('/');
}

function refsAtHead(devRepo, inputs) {
  const paths = inputs.map((item) => normalizeDevPath(devRepo, item));
  const output = git(devRepo, ['ls-files', '-z', '--', ...paths]).stdout.replace(/\0+/g, '\0').split('\0').filter(Boolean);
  const tracked = new Set(output);
  const missing = paths.filter((item) => !tracked.has(item));
  if (missing.length) {
    throw new CliError(`追跡されていないパスです: ${missing.join(', ')}`, 2, 'REF_UNTRACKED');
  }
  const head = git(devRepo, ['rev-parse', '--short=12', 'HEAD']).stdout.trim();
  return { head, refs: paths.map((item) => `${item}@${head}`) };
}

function slugFrom(title, explicit) {
  if (explicit !== undefined) return explicit;
  const value = [...title.toLowerCase().replace(/[^a-z0-9]/g, '-')]
    .join('')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return value || 'note';
}

function nextInboxPath(root, member, ticket, slug) {
  const prefix = `${today().replace(/-/g, '')}_${ticketFileName(ticket)}_`;
  let number = 1;
  while (true) {
    const suffix = number === 1 ? slug : `${slug}-${number}`;
    const relative = `inbox/${member}/${prefix}${suffix}.md`;
    if (!fs.existsSync(path.join(root, ...relative.split('/')))) return relative;
    number += 1;
  }
}

async function runCommand(parsed) {
  const root = findRoot(parsed.root, scriptFile, process.cwd());
  if (parsed.command === 'doctor') {
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new CliError('wiki root が見つかりません', 2, 'ROOT_NOT_FOUND');
    }
    // 展開前の ASSET/scripts/ から呼ばれたときだけ ASSET を渡す（展開後は .wiki-ops/ の中にある）
    const scriptDir = path.dirname(scriptFile);
    const assetDir = path.basename(scriptDir) === 'scripts' ? path.dirname(scriptDir) : undefined;
    const result = doctor(root, { ...parsed, cwd: process.cwd(), assetDir });
    return { exitCode: result.errors.length ? 1 : 0, result: { command: 'doctor', ...result } };
  }
  if (!root || !fs.existsSync(path.join(root, '.wiki-ops', 'config.json'))) {
    throw new CliError('wiki root が見つかりません（.wiki-ops/config.json）', 2, 'ROOT_NOT_FOUND');
  }
  let config;
  let local;
  try {
    config = loadConfig(root);
    local = loadLocal(root);
  } catch (error) {
    throw new CliError(error.message, 2, 'CONFIG_INVALID');
  }
  const base = { command: parsed.command };
  if (parsed.command === 'validate') {
    const result = await validate(root, config);
    const { documents, ...publicResult } = result;
    return {
      exitCode: publicResult.errors.length ? 1 : 0,
      result: { ...base, status: publicResult.errors.length ? 'INVALID' : 'OK', ok: !publicResult.errors.length, ...publicResult },
    };
  }
  if (parsed.command === 'build') {
    const resolution = await withBuildWarnings(root, config, local, parsed);
    const result = await build(root, config, { check: parsed.check, devRepo: resolution.devRepo });
    result.warnings.push(...resolution.warnings);
    const status = result.errors.length ? 'ERROR' : parsed.check && result.outdated.length ? 'OUTDATED' : 'OK';
    return {
      exitCode: result.errors.length ? 1 : parsed.check && result.outdated.length ? 1 : 0,
      result: { ...base, status, ok: status === 'OK', ...result },
    };
  }
  if (parsed.command === 'check-stale') {
    let devRepo;
    try {
      devRepo = resolveDevRepo(root, config, local, { devRepo: parsed.devRepo, cwd: process.cwd() });
    } catch (error) {
      return {
        exitCode: 2,
        result: commandError(parsed.command, 'DEV_REPO_UNRESOLVED', { code: 'DEV_REPO_UNRESOLVED', message: error.message }),
      };
    }
    const documents = await collectDocuments(root, config);
    const result = await checkStale(root, config, devRepo, documents, git);
    return { exitCode: 0, result: { ...base, status: 'OK', ok: true, errors: [], warnings: [], ...result } };
  }
  if (parsed.command === 'new') {
    if (parsed.ticket !== 'GLOBAL' && !new RegExp(config.ticket.pattern).test(parsed.ticket)) {
      throw new CliError('チケット ID が設定の形式に一致しません');
    }
    if (!config.kinds.some((kind) => kind.name === parsed.kind)) throw new CliError('kind が設定にありません');
    const member = resolveMember(root, local, parsed.member);
    const slug = slugFrom(parsed.title, parsed.slug);
    let refs = [];
    if (parsed.refs.length) {
      let devRepo;
      try {
        devRepo = resolveDevRepo(root, config, local, { devRepo: parsed.devRepo, cwd: process.cwd() });
      } catch (error) {
        throw new CliError(error.message, 2, 'DEV_REPO_UNRESOLVED');
      }
      refs = refsAtHead(devRepo, parsed.refs).refs;
    }
    const relative = nextInboxPath(root, member, parsed.ticket, slug);
    const frontmatter = serializeFrontmatter({
      title: parsed.title,
      ticket: parsed.ticket,
      kind: parsed.kind,
      status: 'draft',
      author: member,
      updated_at: today(),
      refs,
    });
    safeWriteFile(root, relative, `${frontmatter}\n\n# ${parsed.title}\n`);
    return { exitCode: 0, result: { ...base, status: 'OK', ok: true, errors: [], warnings: [], path: relative } };
  }
  if (parsed.command === 'refs') {
    let devRepo;
    try {
      devRepo = resolveDevRepo(root, config, local, { devRepo: parsed.devRepo, cwd: process.cwd() });
    } catch (error) {
      return {
        exitCode: 2,
        result: commandError(parsed.command, 'DEV_REPO_UNRESOLVED', { code: 'DEV_REPO_UNRESOLVED', message: error.message }),
      };
    }
    const result = refsAtHead(devRepo, parsed.positionals);
    return { exitCode: 0, result: { ...base, status: 'OK', ok: true, errors: [], warnings: [], ...result } };
  }
  if (parsed.command === 'sync') {
    const resolution = await withBuildWarnings(root, config, local, parsed);
    const buildFn = async () => build(root, config, { devRepo: resolution.devRepo });
    const result = parsed.pull
      ? await syncPull(root, config, { noBuild: parsed.noBuild, build: buildFn })
      : await syncPush(root, config, {
          message: parsed.message,
          maxRetries: parsed.maxRetries,
          abortOnConflict: parsed.abortOnConflict,
          validate: () => validate(root, config),
          build: buildFn,
        });
    const { exitCode, ...fields } = result;
    fields.warnings = [...(fields.warnings || []), ...resolution.warnings];
    return { exitCode, result: { ...base, ok: exitCode === 0, errors: [], warnings: [], ...fields } };
  }
  if (parsed.command === 'migrate') {
    const subcommand = parsed.positionals[0];
    let migrated;
    try {
      if (subcommand === 'scan') migrated = await scanMigration(root, config, parsed.froms);
      else if (subcommand === 'render') migrated = renderMigration(root, config);
      else migrated = await applyMigration(root, config, local, parsed.approve);
    } catch (error) {
      throw new CliError(error.message, 2, 'MIGRATE_SOURCE');
    }
    const { exitCode, ...fields } = migrated;
    return { exitCode, result: { ...base, ...fields } };
  }
  throw new CliError('不明なコマンドです');
}

let parsed;
let exitCode = 0;
let result;
try {
  parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    if (parsed.json) {
      result = { command: 'help', status: 'OK', ok: true, errors: [], warnings: [], usage };
    } else {
      process.stdout.write(usage);
      process.exit(0);
    }
  } else {
    enforceShape(parsed);
    ({ exitCode, result } = await runCommand(parsed));
  }
} catch (error) {
  const command = parsed?.command || 'help';
  const handled = errorOutput(command, error);
  exitCode = handled.exitCode;
  result = handled.result;
  if (!parsed?.json) process.stderr.write(`${usage}\n`);
}
if (parsed?.json || (result && result.errors?.some((item) => item.code === 'EXCEPTION'))) {
  printJson(result);
} else {
  printHuman(result);
}
process.exitCode = exitCode;
