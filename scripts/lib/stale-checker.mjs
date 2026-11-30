import fsp from 'node:fs/promises';
import path from 'node:path';

import { validateDocument } from './frontmatter.mjs';
import { compareCodePoints, listMarkdown, rel, today } from './paths.mjs';

export async function collectDocuments(root, config) {
  const files = await listMarkdown(root, ['inbox', 'knowledge']);
  const documents = await Promise.all(files.map(async (filename) => {
    const text = (await fsp.readFile(filename, 'utf8')).replace(/\r\n?/g, '\n');
    const checked = validateDocument(root, filename, text, config, false);
    return {
      file: rel(root, filename),
      filename,
      text,
      body: checked.body,
      data: checked.data || {},
      valid: checked.valid,
      errors: checked.errors,
      warnings: checked.warnings,
    };
  }));
  return documents.sort((a, b) => compareCodePoints(a.file, b.file));
}

export function computeGcCandidates(documents, config) {
  const base = Date.parse(`${today()}T00:00:00Z`);
  const candidates = [];
  for (const document of documents) {
    if (!document.valid || !document.file.startsWith('inbox/') || !document.data.title || !document.data.updated_at) continue;
    let reason = null;
    if (['superseded', 'archived'].includes(document.data.status)) {
      reason = document.data.status;
    } else {
      const updated = Date.parse(`${document.data.updated_at}T00:00:00Z`);
      const days = Math.floor((base - updated) / 86400000);
      if (days >= config.inboxRetentionDays) reason = `${days} 日更新なし`;
    }
    if (reason) candidates.push({ file: document.file, title: document.data.title, reason });
  }
  return candidates.sort((a, b) => compareCodePoints(a.file, b.file));
}

export async function checkStale(root, config, devRepo, documents, runGit) {
  const active = documents.filter((document) =>
    document.valid &&
    ['draft', 'active'].includes(document.data.status) &&
    Array.isArray(document.data.refs) &&
    document.data.refs.length
  );
  const refs = [];
  const hashSet = new Set();
  for (const document of active) {
    for (const ref of document.data.refs) {
      const at = ref.lastIndexOf('@');
      refs.push({ document, path: ref.slice(0, at), hash: ref.slice(at + 1), ref });
      hashSet.add(ref.slice(at + 1));
    }
  }
  if (!hashSet.size) {
    const head = runGit(devRepo, ['rev-parse', 'HEAD']).stdout.trim();
    return { devRepo, head, stale: [], unknown: [], checkedHashes: 0, gitCalls: runGit.callsFor(devRepo) };
  }
  const head = runGit(devRepo, ['rev-parse', 'HEAD']).stdout.trim();
  const hashes = [...hashSet].sort(compareCodePoints);
  const checked = runGit(devRepo, ['cat-file', '--batch-check'], {
    input: hashes.map((hash) => `${hash}^{commit}\n`).join(''),
  }).stdout.replace(/\r\n?/g, '\n').split('\n').filter(Boolean);
  const existing = new Set();
  checked.forEach((line, index) => {
    if (/^[0-9a-f]{40,64} commit \d+$/.test(line)) existing.add(hashes[index]);
  });
  const changed = new Map();
  for (const hash of hashes) {
    if (!existing.has(hash)) continue;
    const output = runGit(devRepo, ['diff', '--name-only', '-z', '--no-renames', hash, 'HEAD'], { encoding: 'buffer' }).stdout;
    changed.set(hash, new Set(output.toString('utf8').split('\0').filter(Boolean)));
  }
  const staleByFile = new Map();
  const unknownByFile = new Map();
  for (const item of refs) {
    if (!existing.has(item.hash)) {
      const list = unknownByFile.get(item.document.file) || [];
      list.push({ file: item.document.file, ref: item.ref });
      unknownByFile.set(item.document.file, list);
    } else if (changed.get(item.hash)?.has(item.path)) {
      const itemList = staleByFile.get(item.document.file) || [];
      itemList.push({ path: item.path, hash: item.hash });
      staleByFile.set(item.document.file, itemList);
    }
  }
  const stale = [...staleByFile].map(([file, changedRefs]) => {
    const document = documents.find((item) => item.file === file);
    return {
      file,
      title: document?.data.title || '',
      refs: changedRefs.sort((a, b) => compareCodePoints(a.path, b.path) || compareCodePoints(a.hash, b.hash)),
    };
  }).sort((a, b) => compareCodePoints(a.file, b.file));
  const unknown = [...unknownByFile.values()].flat().sort((a, b) =>
    compareCodePoints(a.file, b.file) || compareCodePoints(a.ref, b.ref));
  return {
    devRepo,
    head,
    stale,
    unknown,
    checkedHashes: hashes.length,
    gitCalls: runGit.callsFor(devRepo),
  };
}
