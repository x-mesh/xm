/**
 * Counts code tokens for the smaller mode: words and operators. Names, spacing,
 * comments, separators, brackets, and quotes do not change the count, so a
 * restyled file gains nothing.
 */

import { existsSync, lstatSync, readFileSync } from 'node:fs';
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

const list = (specs) => (specs.length ? git(['ls-files', '-z', '--full-name', '--', ...specs]).split('\0').filter(Boolean) : []);

const tokensInFile = (bytes, extension) => (bytes.includes(0) ? 0 : tokensIn(bytes.toString('utf8'), extension));

function tokensNow(name) {
  const extension = extname(name).toLowerCase();
  const path = join(topLevel(), name);
  return NOT_CODE.has(extension) || !existsSync(path) || !lstatSync(path).isFile() ? 0 : tokensInFile(readFileSync(path), extension);
}

function tokensAt(commit, name) {
  const extension = extname(name).toLowerCase();
  const entry = git(['ls-tree', '--full-tree', commit, '--', name]);
  if (NOT_CODE.has(extension) || !/^100\d{3} blob /.test(entry)) return 0;
  return tokensInFile(Buffer.from(git(['cat-file', 'blob', `${commit}:${name}`])), extension);
}

/** Counts the tracked code files under `paths`, except those under `exclude`. */
export function countTokens(paths, exclude = []) {
  const excluded = new Set(list(exclude));
  return list(paths).filter((name) => !excluded.has(name)).reduce((total, name) => total + tokensNow(name), 0);
}

/**
 * Counts the tokens that files outside `paths` gained since `commit`. Each file
 * counts on its own, so an unrelated removal cannot hide code moved out of the scope. A file renamed outside the scope gains nothing.
 */
export function tokensGainedOutside(commit, paths, exclude) {
  const changed = (specs) => git(['diff', '--name-only', '--no-renames', '-z', commit, 'HEAD', '--', ...specs]).split('\0').filter(Boolean);
  const ignored = new Set([...changed(paths), ...(exclude.length ? changed(exclude) : [])]);
  const moved = new Set();
  const status = git(['diff', '--name-status', '-M100%', '--diff-filter=R', '-z', commit, 'HEAD', '--', ':/']).split('\0');
  for (let i = 0; i + 2 < status.length; i += 3) if (!ignored.has(status[i + 1])) moved.add(status[i + 2]);
  return changed([':/']).filter((name) => !ignored.has(name) && !moved.has(name)).reduce((total, name) => total + Math.max(0, tokensNow(name) - tokensAt(commit, name)), 0);
}
