import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { safeRemove, safeWriteFile, samePath } from './paths.mjs';

const counts = new Map();

function invoke(cwd, args, options = {}) {
  const key = path.resolve(cwd);
  counts.set(key, (counts.get(key) || 0) + 1);
  const network = args[0] === 'fetch' || args[0] === 'push' || args[0] === 'ls-remote';
  try {
    const stdout = execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: options.encoding || 'utf8',
      input: options.input,
      shell: false,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(network ? { timeout: 120000 } : {}),
    });
    return { stdout, status: 0, stderr: '' };
  } catch (error) {
    const wrapped = new Error(
      (options.context ? `${options.context}: ` : '') +
      (error.stderr?.toString?.() || error.message || 'git コマンドが失敗しました').trim(),
    );
    wrapped.status = error.status;
    wrapped.stdout = error.stdout?.toString?.() || '';
    wrapped.stderr = error.stderr?.toString?.() || '';
    throw wrapped;
  }
}

export function git(cwd, args, options) {
  return invoke(cwd, args, options);
}

git.callsFor = (cwd) => counts.get(path.resolve(cwd)) || 0;
git.resetCounts = () => counts.clear();

export function tryGit(cwd, args, options) {
  try {
    return git(cwd, args, options);
  } catch (error) {
    return null;
  }
}

export function stripAuto(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const start = lines.indexOf('<!-- AUTO-GEN:START -->');
  const end = lines.indexOf('<!-- AUTO-GEN:END -->', start + 1);
  if (start < 0 || end < 0) return normalized;
  lines.splice(start + 1, end - start - 1);
  return lines.join('\n');
}

export function unmergedPaths(root) {
  const output = git(root, ['ls-files', '-u', '-z'], { encoding: 'buffer' }).stdout;
  const records = output.toString('utf8').split('\0').filter(Boolean);
  const paths = new Set();
  for (const record of records) {
    paths.add(record.slice(record.indexOf('\t') + 1));
  }
  return [...paths].sort();
}

export function resolveGeneratedConflicts(root, paths = unmergedPaths(root)) {
  const resolved = [];
  const semantic = [];
  for (const file of paths) {
    const stages = {};
    for (const stage of [1, 2, 3]) {
      try {
        stages[stage] = git(root, ['show', `:${stage}:${file}`], { encoding: 'buffer' }).stdout;
      } catch {
        stages[stage] = null;
      }
    }
    if (file === 'INDEX.md') {
      const content = stages[2] || stages[3];
      if (content === null) {
        semantic.push(file);
        continue;
      }
      safeWriteFile(root, file, content);
      git(root, ['add', '--', file]);
      resolved.push(file);
      continue;
    }
    if (file.startsWith('tickets/') && file.endsWith('.md') && stages[2] !== null && stages[3] !== null) {
      const base = stages[1] === null ? null : stages[1].toString('utf8');
      const ours = stages[2].toString('utf8');
      const theirs = stages[3].toString('utf8');
      let chosen = null;
      if (stripAuto(ours) === stripAuto(theirs)) chosen = ours;
      else if (base !== null && stripAuto(ours) === stripAuto(base)) chosen = theirs;
      else if (base !== null && stripAuto(theirs) === stripAuto(base)) chosen = ours;
      if (chosen !== null) {
        safeWriteFile(root, file, chosen);
        git(root, ['add', '--', file]);
        resolved.push(file);
        continue;
      }
    }
    semantic.push(file);
  }
  return { resolved, semantic };
}

export async function checkSyncState(root, config) {
  const errors = [];
  try {
    const top = git(root, ['rev-parse', '--show-toplevel']).stdout.trim();
    if (!samePath(top, root)) errors.push('wiki root は Git 作業ツリーのトップである必要があります');
  } catch {
    errors.push('wiki root が Git リポジトリではありません');
  }
  let branch = '';
  try {
    branch = git(root, ['symbolic-ref', '--short', 'HEAD']).stdout.trim();
    if (branch !== config.branch) errors.push(`現在のブランチを ${config.branch} にしてください`);
  } catch {
    errors.push('detached HEAD です。設定したブランチに切り替えてください');
  }
  for (const statePath of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD']) {
    try {
      const resolved = git(root, ['rev-parse', '--git-path', statePath]).stdout.trim();
      const absolute = path.isAbsolute(resolved) ? resolved : path.join(root, resolved);
      if (fs.existsSync(absolute)) errors.push('rebase / merge / cherry-pick の途中です。先に完了または中止してください');
    } catch {
      errors.push('Git の作業状態を確認できません');
    }
  }
  let unmerged = [];
  try {
    unmerged = unmergedPaths(root);
    if (unmerged.length) errors.push(`未解決の衝突があります: ${unmerged.join(', ')}`);
  } catch {
    errors.push('index の衝突状態を確認できません');
  }
  return { ok: errors.length === 0, errors, branch };
}

export function remoteNames(root) {
  return git(root, ['remote']).stdout.replace(/\r\n?/g, '\n').split('\n').filter(Boolean);
}

export function refExists(root, ref) {
  return Boolean(tryGit(root, ['rev-parse', '--verify', '--quiet', ref]));
}

function gitError(error) {
  return error.stderr?.trim() || error.message || 'git コマンドが失敗しました';
}

function timestamp() {
  const date = new Date();
  const part = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${part(date.getMonth() + 1)}${part(date.getDate())}-${part(date.getHours())}${part(date.getMinutes())}${part(date.getSeconds())}`;
}

function outputString(value) {
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

function hasRebase(root) {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const value = git(root, ['rev-parse', '--git-path', name]).stdout.trim();
    const filename = path.isAbsolute(value) ? value : path.join(root, value);
    if (fs.existsSync(filename)) return true;
  }
  return false;
}

function stagedHasChanges(root) {
  try {
    git(root, ['diff', '--cached', '--quiet']);
    return false;
  } catch (error) {
    if (error.status === 1) return true;
    throw error;
  }
}

function finishGeneratedRebase(root) {
  for (let iteration = 0; iteration < 100; iteration += 1) {
    if (!hasRebase(root)) return { ok: true, semantic: [] };
    const unmerged = unmergedPaths(root);
    if (unmerged.length) {
      const result = resolveGeneratedConflicts(root, unmerged);
      if (result.semantic.length) return { ok: false, semantic: result.semantic };
    }
    let continueError = null;
    try {
      git(root, ['-c', 'core.editor=true', 'rebase', '--continue']);
    } catch (error) {
      continueError = error;
    }
    if (!hasRebase(root)) return { ok: true, semantic: [] };
    if (continueError) {
      if (unmergedPaths(root).length) continue;
      if (stagedHasChanges(root)) throw continueError;
      git(root, ['-c', 'core.editor=true', 'rebase', '--skip']);
    }
  }
  throw new Error('rebase の処理が 100 回を超えました');
}

function runRebase(root, upstream) {
  try {
    try {
      git(root, ['-c', 'core.editor=true', 'rebase', upstream]);
    } catch (error) {
      if (!hasRebase(root)) throw error;
      const result = finishGeneratedRebase(root);
      if (!result.ok) {
        if (hasRebase(root)) git(root, ['rebase', '--abort']);
        return result;
      }
    }
    if (hasRebase(root)) throw new Error('rebase が終了しませんでした');
    return { ok: true, semantic: [] };
  } catch (error) {
    if (hasRebase(root)) {
      try {
        git(root, ['rebase', '--abort']);
      } catch (abortError) {
        error.message += `; rebase の中止にも失敗しました: ${gitError(abortError)}`;
      }
    }
    throw error;
  }
}

function isAncestor(root, ancestor, descendant) {
  try {
    git(root, ['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

function restoreStash(root, hash) {
  try {
    git(root, ['stash', 'apply', hash]);
  } catch (error) {
    const unmerged = unmergedPaths(root);
    if (unmerged.length) {
      const result = resolveGeneratedConflicts(root, unmerged);
      git(root, ['reset', '-q']);
      if (result.semantic.length) {
        return { ok: false, conflicts: result.semantic, stash: hash, error: gitError(error) };
      }
    } else {
      return { ok: false, conflicts: [], stash: hash, error: gitError(error) };
    }
  }
  const list = git(root, ['stash', 'list', '--format=%H']).stdout.trim().split(/\r?\n/).filter(Boolean);
  const index = list.indexOf(hash);
  if (index >= 0) git(root, ['stash', 'drop', `stash@{${index}}`]);
  return { ok: true };
}

function stashDirty(root) {
  const dirty = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'buffer' }).stdout;
  if (!dirty.length) return null;
  git(root, ['stash', 'push', '--include-untracked', '-m', `wiki-ops autostash ${timestamp()}`]);
  return git(root, ['rev-parse', 'refs/stash']).stdout.trim();
}

export async function syncPull(root, config, options = {}) {
  const state = await checkSyncState(root, config);
  if (!state.ok) {
    return { exitCode: 2, status: 'BAD_STATE', errors: state.errors.map((message) => ({ code: 'BAD_STATE', message })) };
  }
  if (!remoteNames(root).includes(config.remote)) {
    return { exitCode: 0, status: 'NO_REMOTE', warnings: [{ code: 'NO_REMOTE', message: '設定されたリモートがありません' }] };
  }
  const remoteHeads = git(root, ['ls-remote', '--heads', config.remote, config.branch]).stdout.trim();
  if (!remoteHeads) return { exitCode: 0, status: 'UP_TO_DATE', head: git(root, ['rev-parse', 'HEAD']).stdout.trim() };
  git(root, ['fetch', config.remote, `+refs/heads/${config.branch}:refs/remotes/${config.remote}/${config.branch}`]);
  const upstream = `refs/remotes/${config.remote}/${config.branch}`;
  const beforeHead = git(root, ['rev-parse', 'HEAD']).stdout.trim();
  if (isAncestor(root, upstream, beforeHead)) {
    return { exitCode: 0, status: 'UP_TO_DATE', head: beforeHead };
  }
  let stash = stashDirty(root);
  try {
    if (isAncestor(root, 'HEAD', upstream)) {
      git(root, ['merge', '--ff-only', upstream]);
    } else {
      const result = runRebase(root, upstream);
      if (!result.ok) {
        if (stash) {
          const restored = restoreStash(root, stash);
          if (!restored.ok) return { exitCode: 3, status: 'STASH_CONFLICT', mode: 'pull', conflicts: restored.conflicts, stash: restored.stash, errors: [{ code: 'STASH_CONFLICT', message: restored.error }] };
          stash = null;
        }
        return {
          exitCode: 3,
          status: 'CONFLICT',
          mode: 'pull',
          conflicts: result.semantic,
          errors: [{ code: 'CONFLICT', message: '意味のある衝突です。sync --push を実行すると統合用の印を入れて返します' }],
        };
      }
    }
    if (stash) {
      const restored = restoreStash(root, stash);
      if (!restored.ok) return {
        exitCode: 3,
        status: 'STASH_CONFLICT',
        mode: 'pull',
        conflicts: restored.conflicts,
        stash: restored.stash,
        errors: [{ code: 'STASH_CONFLICT', message: restored.error }],
      };
      stash = null;
    }
    if (!options.noBuild && options.build) await options.build();
    return { exitCode: 0, status: 'PULLED', head: git(root, ['rev-parse', 'HEAD']).stdout.trim() };
  } catch (error) {
    if (stash) {
      const restored = restoreStash(root, stash);
      if (!restored.ok) error.message += `; stash の復元にも失敗しました: ${restored.error}`;
    }
    throw error;
  }
}

function backupName(root) {
  const base = `backup/${timestamp()}`;
  let name = base;
  let suffix = 2;
  while (refExists(root, `refs/heads/${name}`)) {
    name = `${base}-${suffix}`;
    suffix += 1;
  }
  return name;
}

function objectAt(root, revision, file) {
  try {
    return git(root, ['cat-file', '-p', `${revision}:${file}`], { encoding: 'buffer' }).stdout;
  } catch {
    return null;
  }
}

function mergeThree(root, file, base, ours, theirs) {
  const id = randomBytes(6).toString('hex');
  const local = `.wiki-ops/.merge-${id}-local`;
  const ancestor = `.wiki-ops/.merge-${id}-base`;
  const remote = `.wiki-ops/.merge-${id}-remote`;
  safeWriteFile(root, local, ours);
  safeWriteFile(root, ancestor, base || Buffer.alloc(0));
  safeWriteFile(root, remote, theirs);
  try {
    try {
      const result = git(root, ['merge-file', '-p', '-L', 'local', '-L', 'base', '-L', 'remote', local, ancestor, remote]);
      return { content: result.stdout, conflicts: 0 };
    } catch (error) {
      if (typeof error.status === 'number' && error.status > 0) {
        return { content: error.stdout, conflicts: error.status };
      }
      throw error;
    }
  } finally {
    safeRemove(root, local);
    safeRemove(root, ancestor);
    safeRemove(root, remote);
  }
}

async function materializeConflict(root, config, localCommit, upstream, build) {
  const base = git(root, ['merge-base', localCommit, upstream]).stdout.trim();
  const paths = git(root, ['diff', '--name-only', '-z', '--no-renames', base, localCommit], { encoding: 'buffer' })
    .stdout.toString('utf8').split('\0').filter(Boolean);
  git(root, ['reset', '-q', '--hard', upstream]);
  const conflicts = [];
  for (const file of paths) {
    if (file === 'INDEX.md') continue;
    const baseContent = objectAt(root, base, file);
    const remoteContent = objectAt(root, upstream, file);
    let localContent = objectAt(root, localCommit, file);
    if (localContent === null) {
      const remoteEqualsBase = (remoteContent === null && baseContent === null) ||
        (remoteContent !== null && baseContent !== null && remoteContent.equals(baseContent));
      if (remoteEqualsBase) {
        safeRemove(root, file);
      } else {
        conflicts.push({ path: file, kind: 'deleted-locally' });
      }
      continue;
    }
    if (remoteContent === null && baseContent !== null) {
      safeWriteFile(root, file, localContent);
      conflicts.push({ path: file, kind: 'deleted-remotely' });
      continue;
    }
    if (remoteContent !== null && localContent.equals(remoteContent)) continue;
    if ((baseContent !== null && remoteContent !== null && remoteContent.equals(baseContent)) ||
        (baseContent === null && remoteContent === null)) {
      safeWriteFile(root, file, localContent);
      continue;
    }
    let baseForMerge = baseContent;
    let localForMerge = localContent;
    let remoteForMerge = remoteContent || Buffer.alloc(0);
    if (file.startsWith('tickets/') && file.endsWith('.md')) {
      baseForMerge = Buffer.from(stripAuto(outputString(baseContent || Buffer.alloc(0))));
      localForMerge = Buffer.from(stripAuto(outputString(localContent)));
      remoteForMerge = Buffer.from(stripAuto(outputString(remoteForMerge)));
    }
    const merged = mergeThree(root, file, baseForMerge, localForMerge, remoteForMerge);
    safeWriteFile(root, file, merged.content);
    if (merged.conflicts) conflicts.push({ path: file, kind: 'content' });
  }
  if (build) await build();
  return { base, conflicts };
}

async function preparePushCommit(root, message, remoteRef) {
  git(root, ['add', '-A']);
  const head = tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.stdout.trim();
  if (!head) {
    // まだコミットが無い（空のリポジトリへの最初の push）: 置いたものを最初のコミットにする
    if (!git(root, ['ls-files', '-z']).stdout.length) return { status: 'NOTHING_TO_PUSH' };
    git(root, ['commit', '-q', '-m', message]);
    return { status: 'COMMITTED', commit: git(root, ['rev-parse', 'HEAD']).stdout.trim() };
  }
  const hasStaged = stagedHasChanges(root);
  const remoteExists = Boolean(remoteRef && refExists(root, remoteRef));
  if (!hasStaged) {
    if (remoteExists && head === git(root, ['rev-parse', remoteRef]).stdout.trim()) {
      return { status: 'NOTHING_TO_PUSH' };
    }
    return { status: 'COMMITTED', commit: head };
  }
  let summaries = [];
  if (remoteExists) {
    const remoteHead = git(root, ['rev-parse', remoteRef]).stdout.trim();
    if (head !== remoteHead && isAncestor(root, remoteHead, head)) {
      const output = git(root, ['log', '--format=%s', `${remoteRef}..HEAD`]).stdout.trim();
      summaries = output ? output.split(/\r?\n/) : [];
      git(root, ['reset', '--soft', remoteRef]);
    }
  }
  const commitMessage = summaries.length
    ? `${message}\n\n${summaries.map((subject) => `- ${subject}`).join('\n')}`
    : message;
  git(root, ['commit', '-q', '-m', commitMessage]);
  return { status: 'COMMITTED', commit: git(root, ['rev-parse', 'HEAD']).stdout.trim() };
}

export async function syncPush(root, config, options = {}) {
  const state = await checkSyncState(root, config);
  if (!state.ok) {
    return { exitCode: 2, status: 'BAD_STATE', errors: state.errors.map((message) => ({ code: 'BAD_STATE', message })) };
  }
  if (!options.message) {
    return { exitCode: 2, status: 'USAGE', errors: [{ code: 'USAGE', message: '-m が必要です' }] };
  }
  for (const key of ['name', 'email']) {
    if (!tryGit(root, ['config', `user.${key}`])?.stdout.trim()) {
      return { exitCode: 2, status: 'BAD_STATE', errors: [{ code: 'BAD_STATE', message: `git config user.${key} を設定してください` }] };
    }
  }
  if (options.validate) {
    const result = await options.validate();
    if (result.errors.length) {
      return { exitCode: 1, status: 'VALIDATION_FAILED', errors: result.errors, warnings: result.warnings };
    }
  }
  if (options.build) await options.build();
  const remotePresent = remoteNames(root).includes(config.remote);
  const remoteRef = `refs/remotes/${config.remote}/${config.branch}`;
  const prepared = await preparePushCommit(root, options.message, remoteRef);
  if (prepared.status === 'NOTHING_TO_PUSH') return { exitCode: 0, status: 'NOTHING_TO_PUSH', ...prepared };
  if (!remotePresent) return {
    exitCode: 0,
    status: 'COMMITTED_LOCAL',
    commit: prepared.commit,
    warnings: [{ code: 'NO_REMOTE', message: 'リモートがないためローカルにだけコミットしました' }],
  };
  const maxRetries = options.maxRetries ?? 3;
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const remoteHeads = git(root, ['ls-remote', '--heads', config.remote, config.branch]).stdout.trim();
    if (!remoteHeads) {
      try {
        git(root, ['push', config.remote, `HEAD:refs/heads/${config.branch}`]);
        return { exitCode: 0, status: 'PUSHED', commit: git(root, ['rev-parse', 'HEAD']).stdout.trim(), attempts: attempt };
      } catch (error) {
        return { exitCode: 1, status: 'PUSH_FAILED', attempts: attempt, errors: [{ code: 'PUSH_FAILED', message: gitError(error) }] };
      }
    }
    git(root, ['fetch', config.remote, `+refs/heads/${config.branch}:${remoteRef}`]);
    let upstream = git(root, ['rev-parse', remoteRef]).stdout.trim();
    if (!isAncestor(root, upstream, 'HEAD')) {
      const localCommit = git(root, ['rev-parse', 'HEAD']).stdout.trim();
      const result = runRebase(root, upstream);
      if (!result.ok) {
        // localCommit は未 push の変更をすべて含む 1 コミット。退避はこれを指す
        const backup = backupName(root);
        git(root, ['branch', backup, localCommit]);
        if (options.abortOnConflict) {
          return {
            exitCode: 3,
            status: 'CONFLICT',
            mode: 'aborted',
            backupBranch: backup,
            conflicts: result.semantic,
            head: localCommit,
          };
        }
        const materialized = await materializeConflict(root, config, localCommit, upstream, options.build);
        if (!materialized.conflicts.length) {
          if (!options._restarted) {
            return syncPush(root, config, { ...options, _restarted: true });
          }
          return {
            exitCode: 3,
            status: 'CONFLICT',
            mode: 'worktree',
            backupBranch: backup,
            conflicts: result.semantic,
            base: materialized.base,
            remote: upstream,
          };
        }
        return {
          exitCode: 3,
          status: 'CONFLICT',
          mode: 'worktree',
          backupBranch: backup,
          conflicts: materialized.conflicts,
          base: materialized.base,
          remote: upstream,
        };
      }
    }
    if (options.build) {
      const buildResult = await options.build();
      if (buildResult?.written?.length) {
        git(root, ['add', '-A']);
        git(root, ['commit', '-q', '--amend', '--no-edit']);
      }
    }
    try {
      git(root, ['push', config.remote, `HEAD:refs/heads/${config.branch}`]);
      return { exitCode: 0, status: 'PUSHED', commit: git(root, ['rev-parse', 'HEAD']).stdout.trim(), attempts: attempt };
    } catch (error) {
      git(root, ['fetch', config.remote, `+refs/heads/${config.branch}:${remoteRef}`]);
      upstream = git(root, ['rev-parse', remoteRef]).stdout.trim();
      if (isAncestor(root, upstream, 'HEAD')) {
        return { exitCode: 1, status: 'PUSH_FAILED', attempts: attempt, errors: [{ code: 'PUSH_FAILED', message: gitError(error) }] };
      }
    }
  }
  return { exitCode: 1, status: 'RETRY_EXHAUSTED', attempts: maxRetries, errors: [{ code: 'PUSH_FAILED', message: 'push の再試行回数を使い切りました' }] };
}
