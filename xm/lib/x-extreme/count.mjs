/**
 * Counts code tokens for the smaller mode: words and operators. Names, spacing,
 * comments, separators, brackets, and quotes do not change the count, so a
 * restyled file gains nothing.
 */

import { lstatSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

import { git, topLevel } from './core.mjs';

const NOT_CODE = new Set(['.md', '.mdx', '.txt', '.json', '.jsonl', '.lock', '.csv', '.tsv', '.svg', '.xml', '.patch', '.diff', '.snap', '.log']);
const HASH_COMMENTS = new Set(['', '.sh', '.bash', '.zsh', '.py', '.rb', '.pl', '.yml', '.yaml', '.toml', '.r', '.ex', '.exs']);
// The string alternatives come first, so a comment marker inside a string stays.
const STRING = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + '`(?:\\\\[\\s\\S]|[^`\\\\])*`';
const HASH = new RegExp(`(${STRING})|(?<![^\\s;])#.*`, 'g');
const SLASH = new RegExp(`(${STRING})|\\/\\/.*|\\/\\*[\\s\\S]*?\\*\\/`, 'g');

const TOKEN = /[\p{L}\p{N}_]+|===|!==|\*\*|=>|->|::|\.\.\.|\?\?=?|\?\.|&&=?|\|\|=?|\+\+|--|<<|>>|[-+*/%&|^=!<>]=|[^\s\p{L}\p{N}_;,(){}[\]"'`]/gu;

export function tokensIn(text, extension = '.js') {
  const code = text.replace(HASH_COMMENTS.has(extension) ? HASH : SLASH, (match, string) => string ?? ' ');
  return code.match(TOKEN)?.length ?? 0;
}

/** Counts the tracked code files under `paths`, except those under `exclude`. */
export function countTokens(paths, exclude = []) {
  const list = (specs) => git(['ls-files', '-z', '--full-name', '--', ...specs]).split('\0').filter(Boolean);
  const excluded = new Set(exclude.length ? list(exclude) : []);
  const top = topLevel();
  let total = 0;
  for (const name of list(paths)) {
    const extension = extname(name).toLowerCase();
    const path = join(top, name);
    if (excluded.has(name) || NOT_CODE.has(extension) || !lstatSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    if (!bytes.includes(0)) total += tokensIn(bytes.toString('utf8'), extension);
  }
  return total;
}
