import fs from 'node:fs';
import path from 'node:path';

import { git } from './git.mjs';
import {
  isWithin,
  loadConfig,
  loadLocal,
  resolveDevRepo,
  resolveMember,
  samePath,
} from './paths.mjs';

function check(checks, id, level, ok, message, location) {
  checks.push({
    id,
    ok,
    level,
    message,
    ...(location ? { path: location } : {}),
  });
}

function deduplicatePaths(values) {
  const unique = [];
  for (const value of values) {
    const absolute = path.resolve(value);
    if (!unique.some((item) => samePath(item, absolute))) unique.push(absolute);
  }
  return unique;
}

function directoryExists(filename) {
  try {
    return fs.statSync(filename).isDirectory();
  } catch {
    return false;
  }
}

function nearestParentVault(root) {
  let current = path.dirname(root);
  while (current !== path.dirname(current)) {
    if (directoryExists(path.join(current, '.obsidian'))) return current;
    current = path.dirname(current);
  }
  if (directoryExists(path.join(current, '.obsidian'))) return current;
  return null;
}

function loadConfigForDoctor(root) {
  try {
    return { value: loadConfig(root), error: null };
  } catch (error) {
    return { value: null, error };
  }
}

function loadLocalForDoctor(root) {
  const filename = path.join(root, '.wiki-ops', 'local.json');
  try {
    return { value: loadLocal(root), error: null, missing: !fs.existsSync(filename) };
  } catch (error) {
    return { value: null, error, missing: false };
  }
}

function resolveDoctorDevRepo(root, installed, parsed, configState, localState) {
  if (parsed.devRepo !== undefined) {
    return resolveDevRepo(root, {}, {}, {
      devRepo: parsed.devRepo,
      cwd: parsed.cwd,
      allowSameRoot: true,
    });
  }
  if (!installed) throw new Error('dev-repo を指定してください（--dev-repo）');
  if (process.env.WIKI_DEV_REPO_PATH) {
    return resolveDevRepo(root, {}, {}, {
      cwd: parsed.cwd,
      allowSameRoot: true,
    });
  }
  if (localState.error) {
    throw new Error('local.json を読み込めないため dev-repo を解決できません');
  }
  if (localState.value.devRepoPath !== undefined) {
    return resolveDevRepo(root, {}, localState.value, {
      cwd: parsed.cwd,
      allowSameRoot: true,
    });
  }
  if (!configState.value) {
    throw new Error('config.json を読み込めないため dev-repo を解決できません');
  }
  return resolveDevRepo(root, configState.value, {}, {
    cwd: parsed.cwd,
    allowSameRoot: true,
  });
}

function addRootChecks(root, checks) {
  try {
    const top = git(root, ['rev-parse', '--show-toplevel']).stdout.trim();
    const ok = samePath(top, root);
    check(checks, 'ROOT_IS_GIT_TOP', 'error', ok,
      ok ? 'root は Git 作業ツリーのトップです' : `root は Git トップではありません: ${top}`);
  } catch (error) {
    check(checks, 'ROOT_IS_GIT_TOP', 'error', false, `Git 作業ツリーを確認できません: ${error.message}`);
  }

  const isVault = directoryExists(path.join(root, '.obsidian'));
  check(checks, 'ROOT_NOT_VAULT', 'error', !isVault,
    isVault ? 'root 直下に .obsidian/ があり、個人の Vault とみなされます' : 'root 直下に .obsidian/ はありません');

  const parentVault = nearestParentVault(root);
  check(checks, 'ROOT_INSIDE_VAULT', 'warning', parentVault === null,
    parentVault ? 'root は個人の Vault の中にあります' : 'root は親の Obsidian Vault の中にありません',
    parentVault || undefined);
}

function addDevChecks(root, devRepo, devResolutionError, checks) {
  if (devResolutionError) {
    check(checks, 'ROOT_VS_DEV', 'error', true, 'dev-repo を解決できないため ROOT_VS_DEV を省略');
    check(checks, 'DEV_HAS_NO_WIKI_OPS', 'error', true, 'dev-repo を解決できないため DEV_HAS_NO_WIKI_OPS を省略');
    check(checks, 'DEV_REPO_UNRESOLVED', 'warning', false, devResolutionError.message);
    return;
  }

  check(checks, 'DEV_REPO_OK', 'warning', true, 'dev-repo を解決できました', devRepo);
  const overlap = samePath(root, devRepo) || isWithin(root, devRepo) || isWithin(devRepo, root);
  check(checks, 'ROOT_VS_DEV', 'error', !overlap,
    overlap ? 'wiki root と dev-repo が同じか一方が他方の中にあります' : 'wiki root と dev-repo は分離されています',
    devRepo);
  const hasWikiOps = directoryExists(path.join(devRepo, '.wiki-ops'));
  check(checks, 'DEV_HAS_NO_WIKI_OPS', 'error', !hasWikiOps,
    hasWikiOps ? 'dev-repo 直下に .wiki-ops/ があります' : 'dev-repo 直下に .wiki-ops/ はありません',
    devRepo);
}

function addPersonalChecks(root, personalPaths, checks) {
  for (const personal of personalPaths) {
    const exists = directoryExists(personal);
    check(checks, 'PERSONAL_EXISTS', 'warning', exists,
      exists ? '個人のフォルダがあります' : '個人のフォルダが見つかりません（パスの誤りなら検査が効かない）',
      personal);
    const overlap = samePath(root, personal) || isWithin(root, personal) || isWithin(personal, root);
    check(checks, 'ROOT_VS_PERSONAL', 'error', !overlap,
      overlap ? 'wiki root と個人のフォルダが同じか一方が他方の中にあります' : 'wiki root と個人のフォルダは分離されています',
      personal);
    const hasWikiOps = directoryExists(path.join(personal, '.wiki-ops'));
    check(checks, 'PERSONAL_HAS_NO_WIKI_OPS', 'error', !hasWikiOps,
      hasWikiOps ? '個人のフォルダ直下に .wiki-ops/ があります' : '個人のフォルダ直下に .wiki-ops/ はありません',
      personal);
  }
}

function addInstalledChecks(root, checks, configState, localState) {
  check(checks, 'CONFIG_OK', 'error', !configState.error,
    configState.error ? configState.error.message : 'config.json を読み込めました');
  check(checks, 'LOCAL_OK', 'error', !localState.error,
    localState.error
      ? localState.error.message
      : localState.missing
        ? 'local.json が無い'
        : 'local.json を読み込めました');

  try {
    if (localState.error) throw localState.error;
    const member = resolveMember(root, localState.value);
    check(checks, 'MEMBER_OK', 'warning', true, `メンバーを解決しました: ${member}`);
  } catch (error) {
    check(checks, 'MEMBER_OK', 'warning', false, error.message);
  }

  try {
    if (configState.error) throw configState.error;
    const remotes = git(root, ['remote']).stdout.replace(/\r\n?/g, '\n').split('\n').filter(Boolean);
    const ok = remotes.includes(configState.value.remote);
    check(checks, 'REMOTE_OK', 'warning', ok,
      ok
        ? `Git remote ${configState.value.remote} があります`
        : `Git remote ${configState.value.remote} がありません`);
  } catch (error) {
    check(checks, 'REMOTE_OK', 'warning', false, error.message);
  }
}

export function doctor(root, parsed) {
  const installed = fs.existsSync(path.join(root, '.wiki-ops', 'config.json'));
  const checks = [];
  const configState = installed ? loadConfigForDoctor(root) : { value: null, error: null };
  const localState = installed ? loadLocalForDoctor(root) : { value: {}, error: null, missing: true };

  const cliPersonal = parsed.personalPaths.map((value) => path.resolve(parsed.cwd, value));
  const localPersonal = (localState.value?.personalPaths || []).map((value) =>
    path.resolve(root, value));
  const personalPaths = deduplicatePaths([...cliPersonal, ...localPersonal]);

  addRootChecks(root, checks);
  if (parsed.assetDir) {
    // ASSET の scripts/ から呼ばれた下見: 展開先が ASSET 自身でないこと
    const overlap = samePath(root, parsed.assetDir) || isWithin(root, parsed.assetDir) || isWithin(parsed.assetDir, root);
    check(checks, 'ROOT_VS_ASSET', 'error', !overlap,
      overlap ? 'wiki root と ASSET（このセットアップ用のリポジトリ）が同じか一方が他方の中にあります' : 'wiki root と ASSET は分離されています',
      parsed.assetDir);
    const hasWikiOps = directoryExists(path.join(parsed.assetDir, '.wiki-ops'));
    check(checks, 'ASSET_HAS_NO_WIKI_OPS', 'error', !hasWikiOps,
      hasWikiOps ? 'ASSET 直下に .wiki-ops/ があります' : 'ASSET 直下に .wiki-ops/ はありません',
      parsed.assetDir);
  }

  let devRepo = null;
  let devResolutionError = null;
  try {
    devRepo = resolveDoctorDevRepo(root, installed, parsed, configState, localState);
  } catch (error) {
    devResolutionError = error;
  }
  addDevChecks(root, devRepo, devResolutionError, checks);
  addPersonalChecks(root, personalPaths, checks);
  if (installed) addInstalledChecks(root, checks, configState, localState);

  const errors = checks
    .filter((item) => item.level === 'error' && !item.ok)
    .map(({ id, message, path: location }) => ({
      code: id,
      message,
      ...(location ? { path: location } : {}),
    }));
  const warnings = checks
    .filter((item) => item.level === 'warning' && !item.ok)
    .map(({ id, message, path: location }) => ({
      code: id,
      message,
      ...(location ? { path: location } : {}),
    }));
  return {
    status: errors.length ? 'PROBLEM' : 'OK',
    ok: errors.length === 0,
    root,
    installed,
    devRepo,
    personalPaths,
    checks,
    errors,
    warnings,
  };
}
