import fs from 'node:fs';

import { rel } from './paths.mjs';

export function parseFrontmatter(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) return { error: 'FM_MISSING', data: null, body: normalized };
  let end = normalized.indexOf('\n---\n', 4);
  let bodyStart = end + 5;
  if (end < 0 && normalized.endsWith('\n---')) {
    end = normalized.length - 4;
    bodyStart = normalized.length;
  }
  if (end < 0) return { error: 'FM_PARSE', data: null, body: normalized, line: 1 };
  const raw = normalized.slice(4, end);
  const lines = raw.split('\n');
  const data = {};
  let currentList = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 2;
    if (/^\s*#/.test(line) || line.trim() === '') {
      continue;
    }
    const listMatch = line.match(/^\s*-(?:\s+(.*))?$/);
    if (listMatch) {
      if (!currentList) return { error: 'FM_PARSE', data: null, body: normalized, line: lineNumber };
      const parsed = parseScalar(listMatch[1] || '', lineNumber);
      if (parsed.error) return parsed;
      currentList.push(parsed.value);
      continue;
    }
    const match = line.match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/);
    if (!match) return { error: 'FM_PARSE', data: null, body: normalized, line: lineNumber };
    const key = match[1];
    const rest = match[2] || '';
    if (!rest) {
      data[key] = [];
      currentList = data[key];
      continue;
    }
    currentList = null;
    if (rest === '[]') {
      data[key] = [];
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      const inside = rest.slice(1, -1);
      try {
        data[key] = inside.trim() ? splitInlineList(inside).map((item) => {
          const parsed = parseScalar(item.trim(), lineNumber);
          if (parsed.error) throw parsed;
          return parsed.value;
        }) : [];
      } catch (parsed) {
        if (parsed?.error === 'FM_PARSE') return parsed;
        throw parsed;
      }
    } else {
      const parsed = parseScalar(rest, lineNumber);
      if (parsed.error) return parsed;
      data[key] = parsed.value;
    }
  }
  return { data, body: normalized.slice(bodyStart), raw, error: null };
}

function splitInlineList(value) {
  const items = [];
  let quote = null;
  let current = '';
  let escaped = false;
  for (const char of value) {
    if (escaped) {
      current += char;
      escaped = false;
    } else if (quote === '"' && char === '\\') {
      current += char;
      escaped = true;
    } else if (quote) {
      current += char;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ',') {
      items.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (quote) throw { error: 'FM_PARSE', data: null, line: 1 };
  items.push(current);
  return items;
}

function parseScalar(input, line) {
  let value = String(input).trim();
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) return { error: 'FM_PARSE', data: null, line };
    return { value: value.slice(1, -1) };
  }
  if (value.startsWith('"')) {
    let result = '';
    for (let index = 1; index < value.length; index += 1) {
      const char = value[index];
      if (index === value.length - 1 && char === '"') return { value: result };
      if (char === '\\') {
        const next = value[index + 1];
        if (next !== '"' && next !== '\\') return { error: 'FM_PARSE', data: null, line };
        result += next;
        index += 1;
      } else {
        result += char;
      }
    }
    return { error: 'FM_PARSE', data: null, line };
  }
  if (!value.startsWith('#')) value = value.replace(/\s+#.*$/, '').trimEnd();
  return { value };
}

export function yamlValue(value) {
  const text = String(value);
  if (text === '' || /^\s|\s$/.test(text) || /^[#:[\]{}&,*!|>'"%@`]/.test(text) ||
      /^[-?] /.test(text) || text.includes(':') || text.includes(' #')) {
    return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return text;
}

export function serializeFrontmatter(data) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) lines.push(`  - ${yamlValue(item)}`);
      }
    } else {
      lines.push(`${key}: ${yamlValue(value)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

function issue(code, file, line, message) {
  return { code, file, ...(line ? { line } : {}), message };
}

export function validateDocument(root, filename, text, config, hub = false) {
  const file = rel(root, filename);
  const parsed = parseFrontmatter(text);
  const errors = [];
  const warnings = [];
  if (parsed.error) {
    errors.push(issue(parsed.error, file, parsed.line, parsed.error === 'FM_MISSING' ? 'frontmatter がありません' : 'frontmatter を解析できません'));
    return { errors, warnings, data: null, body: parsed.body, valid: false };
  }
  const required = hub ? ['ticket', 'title', 'status', 'updated_at'] : ['title', 'ticket', 'kind', 'status', 'updated_at'];
  for (const key of required) {
    if (typeof parsed.data[key] !== 'string' || parsed.data[key] === '') {
      errors.push(issue('FM_REQUIRED', file, 1, `${key} は必須です`));
    }
  }
  const ticketPattern = new RegExp(config.ticket.pattern);
  if (hub && (parsed.data.ticket === 'GLOBAL' || (parsed.data.ticket && !ticketPattern.test(parsed.data.ticket)))) {
    errors.push(issue('FM_TICKET', file, 1, 'チケットの形式が不正です'));
  } else if (!hub && parsed.data.ticket !== 'GLOBAL' && parsed.data.ticket && !ticketPattern.test(parsed.data.ticket)) {
    errors.push(issue('FM_TICKET', file, 1, 'チケットの形式が不正です'));
  }
  if (!hub) {
    if (parsed.data.kind && !config.kinds.some((kind) => kind.name === parsed.data.kind)) {
      errors.push(issue('FM_KIND', file, 1, 'kind が設定にありません'));
    }
    if (parsed.data.status && !['draft', 'active', 'superseded', 'archived'].includes(parsed.data.status)) {
      errors.push(issue('FM_STATUS', file, 1, '文書の status が不正です'));
    }
    if (parsed.data.refs !== undefined && (!Array.isArray(parsed.data.refs) || parsed.data.refs.some((item) => !validRef(item)))) {
      errors.push(issue('FM_REFS', file, 1, 'refs の形式が不正です'));
    }
  } else if (parsed.data.status && !config.ticketStatuses.includes(parsed.data.status)) {
    errors.push(issue('FM_STATUS', file, 1, 'ハブの status が不正です'));
  }
  if (parsed.data.updated_at && !validDate(parsed.data.updated_at)) {
    errors.push(issue('FM_DATE', file, 1, 'updated_at が実在する日付ではありません'));
  }
  if (!hub) {
    const prefix = file.startsWith('knowledge/') ? 'knowledge/' : file.startsWith('inbox/') ? 'inbox/' : '';
    if (prefix === 'knowledge/' && parsed.data.kind) {
      const dir = file.split('/')[1];
      if (dir !== parsed.data.kind) warnings.push(issue('KIND_DIR_MISMATCH', file, undefined, 'knowledge の配置と kind が一致しません'));
    }
    if (prefix === 'inbox/' && parsed.data.ticket) {
      const expected = new RegExp(`^\\d{8}_${escapeRegExp(ticketSafe(parsed.data.ticket))}_[^/]+\\.md$`);
      if (!expected.test(file.split('/').at(-1))) warnings.push(issue('INBOX_NAME', file, undefined, 'inbox のファイル名が命名規則に一致しません'));
    }
  }
  return { errors, warnings, data: parsed.data, body: parsed.body, valid: errors.length === 0 };
}

function ticketSafe(ticket) {
  return ticket.replace(/^#/, '').replace(/[^A-Za-z0-9._-]/g, '_');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function validRef(ref) {
  if (typeof ref !== 'string') return false;
  const at = ref.lastIndexOf('@');
  if (at <= 0) return false;
  const refPath = ref.slice(0, at);
  const hash = ref.slice(at + 1);
  if (refPath.includes('\\') || refPath.startsWith('/') || /^[A-Za-z]:/.test(refPath)) return false;
  if (refPath.split('/').includes('..') || !/^[0-9a-f]{7,40}$/.test(hash)) return false;
  return refPath.length > 0;
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
