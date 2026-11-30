import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const asset = path.dirname(here);

function command(cwd, commandName, args, env) {
  return execFileSync(commandName, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function git(cwd, args, env) {
  return command(cwd, 'git', args, env);
}

function isolatedEnv(base) {
  const gitconfig = path.join(base, 'gitconfig');
  fs.writeFileSync(gitconfig, `[user]\n\tname = test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[safe]\n\tdirectory = *\n`, 'utf8');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', WIKI_OPS_TODAY: '2026-11-30' };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_|PARAMETERS)/.test(key) || key === 'WIKI_DEV_REPO_PATH' || key === 'WIKI_MEMBER') delete env[key];
  }
  return env;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(content).replace(/\r\n?/g, '\n'), 'utf8');
}

function doc({ title = 'Document', ticket = 'PROJ-1', kind = 'research', status = 'active', updated = '2026-11-30', refs = [], extra = '' } = {}) {
  return `---
title: ${JSON.stringify(title)}
ticket: ${ticket}
kind: ${kind}
status: ${status}
updated_at: ${updated}
${refs.length ? `refs:\n${refs.map((ref) => `  - ${ref}`).join('\n')}\n` : 'refs: []\n'}---

# ${title}
${extra}
`;
}

function hub(ticket = 'PROJ-1', title = 'Ticket', body = '- status\n') {
  return `---
ticket: ${ticket}
title: ${JSON.stringify(title)}
status: open
updated_at: 2026-11-30
---

# ${ticket}: ${title}

## 現在の状況・次にすること
${body}
<!-- AUTO-GEN:START -->
<!-- AUTO-GEN:END -->
`;
}

function invoke(wiki, env, args) {
  try {
    const stdout = execFileSync(process.execPath, [path.join(wiki, '.wiki-ops', 'wiki-ops.mjs'), ...args, '--json'], {
      cwd: wiki,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, json: JSON.parse(stdout) };
  } catch (error) {
    const stdout = error.stdout?.toString('utf8') || '';
    return { status: error.status, json: JSON.parse(stdout) };
  }
}

function initClone(base, remote, name, env) {
  const dir = path.join(base, name);
  git(base, ['clone', remote, dir], env);
  return dir;
}

function setup(t, { initialPush = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-ops-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const env = isolatedEnv(base);
  const dev = path.join(base, 'dev');
  fs.mkdirSync(dev);
  git(dev, ['init'], env);
  write(path.join(dev, 'src', 'a.cpp'), 'int a = 1;\n');
  write(path.join(dev, 'src', 'b.cpp'), 'int b = 1;\n');
  git(dev, ['add', '-A'], env);
  git(dev, ['commit', '-m', 'initial'], env);
  const h1 = git(dev, ['rev-parse', 'HEAD'], env);
  const remote = path.join(base, 'remote.git');
  git(base, ['init', '--bare', remote], env);
  git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main'], env);
  const wiki = initClone(base, remote, 'wiki-a', env);
  fs.cpSync(path.join(asset, 'scripts'), path.join(wiki, '.wiki-ops'), { recursive: true });
  fs.cpSync(path.join(asset, 'templates', 'ticket-hub.md.tmpl'), path.join(wiki, '.wiki-ops', 'ticket-hub.md.tmpl'));
  const config = JSON.parse(fs.readFileSync(path.join(asset, 'templates', 'config.json.tmpl'), 'utf8'));
  config.devRepoPath = dev;
  write(path.join(wiki, '.wiki-ops', 'config.json'), JSON.stringify(config, null, 2) + '\n');
  write(path.join(wiki, '.gitignore'), fs.readFileSync(path.join(asset, 'templates', 'gitignore.tmpl'), 'utf8'));
  write(path.join(wiki, '.gitattributes'), fs.readFileSync(path.join(asset, 'templates', 'gitattributes.tmpl'), 'utf8'));
  for (const dir of ['tickets', 'knowledge/req', 'knowledge/design', 'knowledge/research', 'knowledge/decision', 'inbox/alice', 'inbox/bob']) {
    write(path.join(wiki, dir, '.gitkeep'), '');
  }
  if (initialPush) {
    // AGENTS.md の §4 と同じ: 空のリポジトリに未コミットのまま置いて sync --push だけで最初の push をする
    const result = invoke(wiki, env, ['sync', '--push', '-m', 'initial wiki']);
    assert.equal(result.status, 0, JSON.stringify(result.json));
    assert.equal(result.json.status, 'PUSHED', JSON.stringify(result.json));
  }
  return { base, env, dev, h1, remote, wiki };
}

function cloneB(ctx) {
  return initClone(ctx.base, ctx.remote, 'wiki-b', ctx.env);
}

test('frontmatter parses scalar and list forms with CRLF and reports missing', async (t) => {
  const { parseFrontmatter } = await import('../scripts/lib/frontmatter.mjs?frontmatter');
  const parsed = parseFrontmatter('---\r\ntitle: plain\r\nsingle: \'one\'\r\ndouble: "a\\"b"\r\nblock:\r\n  - x\r\n  - y\r\ninline: [a, "b"]\r\n---\r\nbody\r\n');
  assert.equal(parsed.error, null);
  assert.equal(parsed.data.double, 'a"b');
  assert.deepEqual(parsed.data.block, ['x', 'y']);
  assert.deepEqual(parsed.data.inline, ['a', 'b']);
  const edge = parseFrontmatter('---\ntitle: Tanaka\'s note\nstatus: active # memo\nrefs:\n- src/a.cpp@abcdef1\n---');
  assert.equal(edge.error, null);
  assert.equal(edge.data.title, "Tanaka's note");
  assert.equal(edge.data.status, 'active');
  assert.deepEqual(edge.data.refs, ['src/a.cpp@abcdef1']);
  assert.equal(parseFrontmatter('# no frontmatter\n').error, 'FM_MISSING');
});

test('validate reports protocol errors, secret and conflict markers safely', (t) => {
  const ctx = setup(t);
  write(path.join(ctx.wiki, 'knowledge/research/ok.md'), doc({ extra: '[missing](not-there.md)\n<<<<<<< theirs\n=======\n>>>>>>> ours\n' }));
  const secret = 'gh' + 'p_' + 'a'.repeat(36);
  write(path.join(ctx.wiki, 'knowledge/req/bad.md'), doc({ kind: 'wrong', status: 'bad', updated: '2026-02-30', refs: ['../bad@zzz'], extra: secret }));
  write(path.join(ctx.wiki, 'knowledge/research/missing.md'), '# missing\n');
  write(path.join(ctx.wiki, 'tickets/PROJ-1.md'), hub().replace('<!-- AUTO-GEN:END -->\n', ''));
  const result = invoke(ctx.wiki, ctx.env, ['validate']);
  assert.equal(result.status, 1);
  const codes = new Set(result.json.errors.map((error) => error.code));
  for (const code of ['FM_MISSING', 'FM_KIND', 'FM_STATUS', 'FM_DATE', 'FM_REFS', 'LINK_BROKEN', 'CONFLICT_MARKER', 'SECRET', 'MARKER']) assert.ok(codes.has(code), code);
  assert.ok(!JSON.stringify(result.json).includes(secret));
  write(path.join(ctx.wiki, 'knowledge/research/required.md'), doc().replace('title: "Document"\n', ''));
  write(path.join(ctx.wiki, 'knowledge/research/underline.md'), doc({ title: 'Underline', extra: 'Title\n=======\n' }));
  const focused = invoke(ctx.wiki, ctx.env, ['validate']);
  assert.ok(focused.json.errors.some((error) =>
    error.file === 'knowledge/research/required.md' && error.code === 'FM_REQUIRED'));
  assert.ok(!focused.json.errors.some((error) =>
    error.file === 'knowledge/research/underline.md' && error.code === 'CONFLICT_MARKER'));
});

test('build creates hubs and index idempotently while preserving hand-written sections', (t) => {
  const ctx = setup(t);
  write(path.join(ctx.wiki, 'knowledge/research/proj.md'), doc({ title: 'Knowledge', refs: [] }));
  write(path.join(ctx.wiki, 'inbox/alice/20261130_PROJ-1_note.md'), doc({ title: 'Inbox', status: 'draft' }));
  write(path.join(ctx.wiki, 'knowledge/design/global.md'), doc({ ticket: 'GLOBAL', kind: 'design', title: 'Global' }));
  write(path.join(ctx.wiki, 'knowledge/req/old.md'), doc({ kind: 'req', title: 'Old', status: 'superseded' }));
  write(path.join(ctx.wiki, 'knowledge/research/next.md'), doc({ ticket: 'PROJ-2', title: 'Next', extra: '[PROJ-1](../../tickets/PROJ-1.md)\n' }));
  const first = invoke(ctx.wiki, ctx.env, ['build']);
  assert.equal(first.status, 0, JSON.stringify(first.json));
  const hubFile = path.join(ctx.wiki, 'tickets/PROJ-1.md');
  let text = fs.readFileSync(hubFile, 'utf8');
  assert.match(text, /### research（調査）/);
  assert.match(text, /過去の文書（superseded \/ archived）/);
  const custom = text.replace('- （まだ書かれていない）', '- 手で維持する行');
  write(hubFile, custom);
  const second = invoke(ctx.wiki, ctx.env, ['build']);
  assert.ok(second.status === 0);
  assert.match(fs.readFileSync(hubFile, 'utf8'), /手で維持する行/);
  const index = fs.readFileSync(path.join(ctx.wiki, 'INDEX.md'), 'utf8');
  assert.match(index, /Global/);
  assert.match(index, /T0 --> T1/);
  const nextHub = fs.readFileSync(path.join(ctx.wiki, 'tickets/PROJ-2.md'), 'utf8');
  assert.match(nextHub, /### 関連チケット/);
  const third = invoke(ctx.wiki, ctx.env, ['build']);
  assert.deepEqual(third.json.written, []);
  assert.equal(invoke(ctx.wiki, ctx.env, ['build', '--check']).status, 0);
});

test('escapeMermaidLabel applies all escapes and truncates code points', async () => {
  const { escapeMermaidLabel } = await import('../scripts/lib/index-builder.mjs?mermaid');
  assert.equal(escapeMermaidLabel('a"b[c](d)#e&<>|`{}'), 'a#quot;b#91;c#93;#40;d#41;#35;e#amp;#lt;#gt;#124;#96;#123;#125;');
  const value = escapeMermaidLabel('界'.repeat(41));
  assert.equal([...value].length, 41);
  assert.ok(value.endsWith('…'));
});

test('stale checker isolates changed paths and reports unknown hashes efficiently', (t) => {
  const ctx = setup(t);
  write(path.join(ctx.wiki, 'knowledge/research/x.md'), doc({ title: 'X', refs: [`src/a.cpp@${ctx.h1}`] }));
  write(path.join(ctx.wiki, 'knowledge/research/y.md'), doc({ title: 'Y', refs: [`src/b.cpp@${ctx.h1}`] }));
  write(path.join(ctx.wiki, 'knowledge/research/z.md'), doc({ title: 'Z', refs: ['src/a.cpp@aaaaaaa'] }));
  write(path.join(ctx.dev, 'src/a.cpp'), 'int a = 2;\n');
  git(ctx.dev, ['add', '-A'], ctx.env);
  git(ctx.dev, ['commit', '-m', 'change a'], ctx.env);
  const result = invoke(ctx.wiki, ctx.env, ['check-stale']);
  assert.equal(result.status, 0);
  assert.deepEqual(result.json.stale.map((item) => item.file), ['knowledge/research/x.md']);
  assert.equal(result.json.unknown.length, 1);
  assert.ok(result.json.gitCalls <= result.json.checkedHashes + 2);
  invoke(ctx.wiki, ctx.env, ['build']);
  assert.match(fs.readFileSync(path.join(ctx.wiki, 'tickets/PROJ-1.md'), 'utf8'), /⚠️ stale: src\/a.cpp/);
});

test('new and refs normalize tracked paths and create valid inbox documents', (t) => {
  const ctx = setup(t);
  const created = invoke(ctx.wiki, ctx.env, ['new', '--ticket', 'PROJ-1', '--kind', 'research', '--title', 'Token refresh', '--ref', 'src/a.cpp', '--member', 'alice']);
  assert.equal(created.status, 0);
  assert.equal(created.json.path, 'inbox/alice/20261130_PROJ-1_token-refresh.md');
  assert.match(fs.readFileSync(path.join(ctx.wiki, created.json.path), 'utf8'), new RegExp(`src/a.cpp@${ctx.h1.slice(0, 12)}`));
  assert.equal(invoke(ctx.wiki, ctx.env, ['validate']).status, 0);
  const refs = invoke(ctx.wiki, ctx.env, ['refs', 'src/a.cpp']);
  assert.equal(refs.json.refs[0], `src/a.cpp@${ctx.h1.slice(0, 12)}`);
  assert.equal(invoke(ctx.wiki, ctx.env, ['refs', 'untracked.cpp']).status, 2);
  const global = invoke(ctx.wiki, ctx.env, ['new', '--ticket', 'GLOBAL', '--kind', 'design', '--title', 'Shared', '--member', 'alice']);
  assert.equal(global.status, 0, JSON.stringify(global.json));
  assert.equal(invoke(ctx.wiki, ctx.env, ['validate']).status, 0);
});

test('concurrent additions from two clones rebuild one shared generated hub', (t) => {
  const ctx = setup(t, { initialPush: true });
  const b = cloneB(ctx);
  write(path.join(ctx.wiki, 'inbox/alice/a.md'), doc({ title: 'Alice' }));
  write(path.join(b, 'inbox/bob/b.md'), doc({ title: 'Bob' }));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'alice'], ctx.env);
  assert.equal(invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'alice']).json.status, 'PUSHED');
  git(b, ['add', '-A'], ctx.env);
  git(b, ['commit', '-m', 'bob'], ctx.env);
  const result = invoke(b, ctx.env, ['sync', '--push', '-m', 'bob']);
  assert.equal(result.json.status, 'PUSHED', JSON.stringify(result.json));
  const fresh = initClone(ctx.base, ctx.remote, 'fresh', ctx.env);
  const hub = fs.readFileSync(path.join(fresh, 'tickets/PROJ-1.md'), 'utf8');
  assert.match(hub, /Alice/);
  assert.match(hub, /Bob/);
  assert.equal(invoke(fresh, ctx.env, ['build', '--check']).status, 0);
});

test('semantic hub conflict returns a marked worktree and recoverable backup', (t) => {
  const ctx = setup(t, { initialPush: true });
  write(path.join(ctx.wiki, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- local line\n'));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'local hub'], ctx.env);
  assert.equal(invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'local']).json.status, 'PUSHED');
  const b = cloneB(ctx);
  git(b, ['remote', 'update'], ctx.env);
  git(b, ['reset', '--hard', 'origin/main'], ctx.env);
  const originalB = git(b, ['rev-parse', 'HEAD'], ctx.env);
  write(path.join(b, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- remote? no local B\n'));
  git(b, ['add', '-A'], ctx.env);
  git(b, ['commit', '-m', 'b hub'], ctx.env);
  const localB = git(b, ['rev-parse', 'HEAD'], ctx.env);
  write(path.join(ctx.wiki, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- remote A\n'));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'remote conflict'], ctx.env);
  assert.equal(invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'remote']).json.status, 'PUSHED');
  const result = invoke(b, ctx.env, ['sync', '--push', '-m', 'b']);
  assert.equal(result.status, 3, JSON.stringify(result.json));
  assert.equal(result.json.mode, 'worktree');
  assert.equal(git(b, ['symbolic-ref', 'HEAD'], ctx.env), 'refs/heads/main');
  assert.ok(git(b, ['branch', '--list', `${result.json.backupBranch}`], ctx.env));
  assert.match(result.json.backupBranch, /^backup\//);
  // 退避は B の変更（手のコミット＋build の再生成を 1 つにまとめたもの）を指す。HEAD はリモートの先頭
  const backupCommit = git(b, ['rev-parse', result.json.backupBranch], ctx.env);
  assert.equal(git(b, ['merge-base', '--is-ancestor', originalB, backupCommit], ctx.env), '');
  assert.match(git(b, ['show', `${backupCommit}:tickets/PROJ-1.md`], ctx.env), /- remote\? no local B/);
  assert.equal(git(b, ['rev-parse', 'HEAD'], ctx.env), result.json.remote);
  for (const statePath of ['rebase-merge', 'rebase-apply']) {
    const resolved = git(b, ['rev-parse', '--git-path', statePath], ctx.env);
    const absolute = path.isAbsolute(resolved) ? resolved : path.join(b, resolved);
    assert.equal(fs.existsSync(absolute), false, statePath);
  }
  let text = fs.readFileSync(path.join(b, 'tickets/PROJ-1.md'), 'utf8');
  assert.match(text, /<<<<<<< local/);
  assert.ok(text.indexOf('<!-- AUTO-GEN:START -->') > text.indexOf('## 現在の状況・次にすること'));
  assert.equal(invoke(b, ctx.env, ['validate']).json.errors.some((error) => error.code === 'CONFLICT_MARKER'), true);
  assert.notEqual(originalB, localB);
  text = text.replace(/<<<<<<< local\n([\s\S]*?)=======\n([\s\S]*?)>>>>>>> remote\n/, '$1$2');
  write(path.join(b, 'tickets/PROJ-1.md'), text);
  const pushed = invoke(b, ctx.env, ['sync', '--push', '-m', 'resolve']);
  assert.equal(pushed.json.status, 'PUSHED', JSON.stringify(pushed.json));
  const fresh = initClone(ctx.base, ctx.remote, 'fresh-resolved', ctx.env);
  const resolvedHub = fs.readFileSync(path.join(fresh, 'tickets/PROJ-1.md'), 'utf8');
  assert.match(resolvedHub, /- remote A/);
  assert.match(resolvedHub, /- remote\? no local B/);
  assert.equal(invoke(fresh, ctx.env, ['build', '--check']).status, 0);
});

test('frontmatter hub conflict preserves the file and is recoverable', (t) => {
  const ctx = setup(t, { initialPush: true });
  write(path.join(ctx.wiki, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- base line\n'));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'base hub'], ctx.env);
  assert.equal(invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'base']).json.status, 'PUSHED');
  const b = cloneB(ctx);

  write(path.join(ctx.wiki, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- remote A\n')
    .replace('updated_at: 2026-11-30', 'updated_at: 2026-12-01'));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'A frontmatter'], ctx.env);
  assert.equal(invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'A']).json.status, 'PUSHED');

  write(path.join(b, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- local B\n')
    .replace('updated_at: 2026-11-30', 'updated_at: 2026-12-02'));
  git(b, ['add', '-A'], ctx.env);
  git(b, ['commit', '-m', 'B frontmatter'], ctx.env);
  const result = invoke(b, ctx.env, ['sync', '--push', '-m', 'B']);
  assert.equal(result.status, 3, JSON.stringify(result.json));
  assert.equal(result.json.mode, 'worktree');
  const text = fs.readFileSync(path.join(b, 'tickets/PROJ-1.md'), 'utf8');
  assert.match(text, /<<<<<<< local/);
  assert.match(text, /- remote A/);
  assert.match(text, /- local B/);
  assert.equal(invoke(b, ctx.env, ['validate']).status, 1);

  const resolved = text
    .replace(/<<<<<<< local\n([\s\S]*?)=======\n([\s\S]*?)>>>>>>> remote\n/g, '$1$2')
    .replace('updated_at: 2026-12-01\n=======\nupdated_at: 2026-12-02', 'updated_at: 2026-12-02');
  write(path.join(b, 'tickets/PROJ-1.md'), resolved.replace(/<<<<<<< local\n|=======\n|>>>>>>> remote\n/g, ''));
  assert.equal(invoke(b, ctx.env, ['validate']).status, 0);
  assert.equal(invoke(b, ctx.env, ['sync', '--push', '-m', 'resolve frontmatter']).json.status, 'PUSHED');
});

test('abort-on-conflict keeps the local head and clean tree', (t) => {
  const ctx = setup(t, { initialPush: true });
  const b = cloneB(ctx);
  write(path.join(ctx.wiki, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- A\n'));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'A'], ctx.env);
  invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'A']);
  write(path.join(b, 'tickets/PROJ-1.md'), hub('PROJ-1', 'Ticket', '- B\n'));
  git(b, ['add', '-A'], ctx.env);
  git(b, ['commit', '-m', 'B'], ctx.env);
  // B の未コミットの変更も含めて退避されること
  write(path.join(b, 'inbox/bob/uncommitted.md'), doc({ title: 'Uncommitted B' }));
  const remoteA = git(ctx.wiki, ['rev-parse', 'origin/main'], ctx.env);
  const result = invoke(b, ctx.env, ['sync', '--push', '-m', 'B', '--abort-on-conflict']);
  assert.equal(result.status, 3);
  assert.equal(result.json.mode, 'aborted');
  const headB = git(b, ['rev-parse', 'HEAD'], ctx.env);
  assert.equal(result.json.head, headB);
  assert.equal(git(b, ['rev-parse', result.json.backupBranch], ctx.env), headB);
  assert.equal(git(b, ['symbolic-ref', 'HEAD'], ctx.env), 'refs/heads/main');
  assert.match(git(b, ['show', `${headB}:tickets/PROJ-1.md`], ctx.env), /- B/);
  assert.match(git(b, ['show', `${headB}:inbox/bob/uncommitted.md`], ctx.env), /Uncommitted B/);
  assert.equal(git(ctx.wiki, ['ls-remote', ctx.remote, 'refs/heads/main'], ctx.env).split(/\s+/)[0], remoteA);
  assert.equal(git(b, ['status', '--porcelain'], ctx.env), '');
});

test('pull restores uncommitted work after taking another clone addition', (t) => {
  const ctx = setup(t, { initialPush: true });
  const b = cloneB(ctx);
  write(path.join(b, 'inbox/bob/local.md'), doc({ title: 'Local' }));
  write(path.join(ctx.wiki, 'inbox/alice/remote.md'), doc({ title: 'Remote' }));
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'remote'], ctx.env);
  invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'remote']);
  const result = invoke(b, ctx.env, ['sync', '--pull', '--no-build']);
  assert.equal(result.json.status, 'PULLED', JSON.stringify(result.json));
  assert.ok(fs.existsSync(path.join(b, 'inbox/bob/local.md')));
  assert.ok(fs.existsSync(path.join(b, 'inbox/alice/remote.md')));
  assert.equal(git(b, ['stash', 'list'], ctx.env), '');
});

test('push stops on secrets before creating a local commit', (t) => {
  const ctx = setup(t, { initialPush: true });
  const beforeRemote = git(ctx.wiki, ['rev-parse', 'origin/main'], ctx.env);
  const beforeHead = git(ctx.wiki, ['rev-parse', 'HEAD'], ctx.env);
  const secret = 'AK' + 'IA' + 'X'.repeat(16);
  write(path.join(ctx.wiki, 'knowledge/research/secret.md'), doc({ extra: secret }));
  const result = invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'secret']);
  assert.equal(result.json.status, 'VALIDATION_FAILED');
  assert.equal(git(ctx.wiki, ['rev-parse', 'origin/main'], ctx.env), beforeRemote);
  assert.equal(git(ctx.wiki, ['rev-parse', 'HEAD'], ctx.env), beforeHead);
});

test('manually committed first push creates the remote main branch', (t) => {
  const ctx = setup(t);
  assert.equal(invoke(ctx.wiki, ctx.env, ['build']).status, 0);
  git(ctx.wiki, ['add', '-A'], ctx.env);
  git(ctx.wiki, ['commit', '-m', 'manual initial'], ctx.env);
  const result = invoke(ctx.wiki, ctx.env, ['sync', '--push', '-m', 'init']);
  assert.equal(result.status, 0, JSON.stringify(result.json));
  assert.equal(result.json.status, 'PUSHED', JSON.stringify(result.json));
  assert.equal(git(ctx.wiki, ['ls-remote', ctx.remote, 'refs/heads/main'], ctx.env).split(/\s+/)[0],
    git(ctx.wiki, ['rev-parse', 'HEAD'], ctx.env));
});

test('safety helpers reject escape paths and scripts avoid prohibited APIs', async (t) => {
  const { safeWriteFile } = await import('../scripts/lib/paths.mjs?safe');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-safe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(() => safeWriteFile(root, '../outside.md', 'x'));
  const outside = path.join(path.dirname(root), 'outside.md');
  assert.throws(() => safeWriteFile(root, outside, 'x'));
  assert.ok(!fs.existsSync(outside));
  const forbidden = ['exec(', 'execSync(', 'spawn(', 'spawnSync(', 'fetch(', 'node:http', 'node:https', 'node:net', 'node:tls', 'shell: true'];
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(name);
      else if (name.endsWith('.mjs')) files.push(name);
    }
  }
  walk(path.join(asset, 'scripts'));
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const text of forbidden) assert.ok(!source.includes(text), `${text} in ${file}`);
    for (const match of source.matchAll(/(?:from|import)\s*(?:\()?['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('./') || match[1].startsWith('../'), match[1]);
    }
  }
});
