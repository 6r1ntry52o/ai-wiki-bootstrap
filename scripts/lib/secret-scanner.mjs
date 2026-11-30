import fsp from 'node:fs/promises';
import path from 'node:path';

import { listTree, rel } from './paths.mjs';

const RULES = [
  ['aws-access-key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['github-token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g],
  ['github-fine-grained-pat', /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g],
  ['gitlab-token', /\bglpat-[A-Za-z0-9_-]{20,}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['openai-key', /\bsk-(proj-)?[A-Za-z0-9_-]{20,}\b/g],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['private-key', /-----BEGIN ([A-Z]+ )*PRIVATE KEY( BLOCK)?-----/g],
  ['bearer-token', /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{20,}=*/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
  ['password-assignment', /\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token)\b\s*[:=]\s*["']?[^\s"'<>]{8,}/gi],
];

export function scanText(text) {
  const found = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index];
    if (lineText.includes('wiki-ops:allow-secret')) continue;
    for (const [rule, expression] of RULES) {
      expression.lastIndex = 0;
      for (const match of lineText.matchAll(expression)) {
        const value = match[0];
        found.push({ rule, line: index + 1, masked: `${value.slice(0, 4)}…(${value.length} 文字)` });
      }
    }
  }
  return found;
}

export async function scanTree(root) {
  const results = [];
  const files = await listTree(root);
  for (const filename of files) {
    const stat = await fsp.stat(filename);
    if (stat.size > 2 * 1024 * 1024) {
      results.push({ file: rel(root, filename), warning: 'SECRET_SKIPPED_LARGE' });
      continue;
    }
    const buffer = await fsp.readFile(filename);
    if (buffer.subarray(0, 8192).includes(0)) continue;
    const text = buffer.toString('utf8');
    for (const finding of scanText(text)) {
      results.push({ file: rel(root, filename), ...finding });
    }
  }
  return results;
}
