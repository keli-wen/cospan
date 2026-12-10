import fs from 'node:fs';
import path from 'node:path';

const MAX_CONFIG_BYTES = 1024 * 1024;
const BASIC = /"(?:[^"\\\r\n]|\\[^\r\n])*"/u.source;
const LITERAL = /'[^'\r\n]*'/u.source;
const KEY = `(?:[\\w-]+|${BASIC}|${LITERAL})`;
const rootKey = new RegExp(`^[\\t ]*(${KEY})[\\t ]*([.=])`, 'u');
const stringValue = new RegExp(`^(${BASIC}|${LITERAL})[\\t ]*(?:#.*)?$`, 'u');
const valueToken = new RegExp(
  `${BASIC}|${LITERAL}|#[^\\r\\n]*|[\\w \\t.:+,=\\-]+|[\\n\\r[\\]{}]`,
  'uy'
);

function unverifiable() {
  return new Error('could not verify sqlite_home in Codex config.toml');
}

function tomlString(token) {
  if (token[0] === "'") return token.slice(1, -1);
  if (token[0] !== '"') return token;
  return token.slice(1, -1).replace(/\\(?:u[0-9a-f]{4}|U[0-9a-f]{8}|.)/giu, (escape) => {
    if (/^\\[uU][0-9a-f]+$/iu.test(escape)) {
      const code = Number.parseInt(escape.slice(2), 16);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw unverifiable();
      return String.fromCodePoint(code);
    }
    try {
      return JSON.parse(`"${escape}"`);
    } catch {
      throw unverifiable();
    }
  });
}

function skipValue(config, start) {
  const closing = [];
  valueToken.lastIndex = start;
  while (valueToken.lastIndex < config.length) {
    // Reject ambiguous multiline strings at the root rather than misread a later assignment.
    if (/^(?:"""|''')/u.test(config.slice(valueToken.lastIndex, valueToken.lastIndex + 3))) {
      throw unverifiable();
    }
    const token = valueToken.exec(config)?.[0];
    if (!token) throw unverifiable();
    if (token === '[') closing.push(']');
    if (token === '{') closing.push('}');
    if ((token === ']' || token === '}') && closing.pop() !== token) throw unverifiable();
    if (token === '\n' && !closing.length) break;
  }
  if (closing.length) throw unverifiable();
  return valueToken.lastIndex;
}

function parseSqliteHome(config) {
  let sqlite = null;
  let offset = 0;
  while (offset < config.length) {
    const next = config.indexOf('\n', offset);
    const raw = config.slice(offset, next === -1 ? config.length : next);
    const line = raw.trim();
    if (!line || line.startsWith('#')) {
      offset = next === -1 ? config.length : next + 1;
      continue;
    }
    // After a table header, bare assignments belong to that table, not the root.
    if (line.startsWith('[')) break;
    const match = rootKey.exec(raw);
    if (!match) throw unverifiable();
    if (tomlString(match[1]) === 'sqlite_home') {
      const value = stringValue.exec(raw.slice(match[0].length).trim())?.[1];
      if (sqlite !== null || match[2] !== '=' || !value) throw unverifiable();
      sqlite = tomlString(value);
      if (!sqlite || ['\0', '\r', '\n'].some((char) => sqlite.includes(char))) throw unverifiable();
    }
    offset = skipValue(config, offset + match[0].length);
  }
  return sqlite;
}

export function configuredSqliteHome(home) {
  const file = path.join(home, 'config.toml');
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw unverifiable();
  }
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) throw unverifiable();
    const content = fs.readFileSync(file);
    if (content.length > MAX_CONFIG_BYTES) throw unverifiable();
    return parseSqliteHome(new TextDecoder('utf-8', { fatal: true }).decode(content));
  } catch {
    throw unverifiable();
  }
}
