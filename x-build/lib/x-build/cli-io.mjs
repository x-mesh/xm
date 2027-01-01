/**
 * cli-io.mjs — exit, colors, and JSON/Markdown files. Apart from core.mjs, which
 * re-exports it, so that `xm build progress` starts without loading core.mjs.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { withFileLock, writeJSONAtomic } from './json-file.mjs';

// ── CLI exit / library mode ──────────────────────────────────────────
// exitFail() replaces bare `process.exit(1)` in command/guard functions.
// In CLI mode (default) it exits the process exactly as before — byte-identical
// behavior, zero regression. An in-process caller (e.g. a long-running server)
// can call setLibraryMode(true) so guard failures throw CliError instead of
// killing the host process, then catch it. Guards print their reason via
// console.error before calling exitFail(); pass that reason as the optional
// `message` so a library caller can recover it from CliError without scraping
// stderr (existing call sites omit it and fall back to a generic message).
export class CliError extends Error {
  constructor(code = 1, message) {
    super(message || `x-build exited with code ${code}`);
    this.name = 'CliError';
    this.code = code;
  }
}

let LIBRARY_MODE = false;
export function setLibraryMode(on) { LIBRARY_MODE = !!on; }
export function exitFail(code = 1, message) {
  if (LIBRARY_MODE) throw new CliError(code, message);
  process.exit(code);
}

// ── ANSI Colors ──────────────────────────────────────────────────────

const isTTY = process.stdout.isTTY && !process.env.NO_COLOR;
export const C = isTTY ? {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m',
} : Object.fromEntries(['reset','bold','dim','red','green','yellow','blue','magenta','cyan'].map(k => [k, '']));

// ── Files ──

export function readJSON(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    // Try .bak recovery
    const bak = path + '.bak';
    if (existsSync(bak)) {
      try {
        const recovered = JSON.parse(readFileSync(bak, 'utf8'));
        console.error(`  ${C.yellow}⚠ Corrupted JSON: ${basename(path)} — recovered from .bak${C.reset}`);
        writeFileSync(path, readFileSync(bak, 'utf8'));
        return recovered;
      } catch { /* bak also corrupted */ }
    }
    console.error(`  ${C.red}⚠ Failed to parse ${basename(path)}: ${err.message}${C.reset}`);
    return null;
  }
}

/**
 * Atomic read-modify-write with file locking.
 * Use for high-contention files (e.g., tasks.json) where parallel agents
 * may read-modify-write simultaneously.
 * @param {string} path - JSON file path
 * @param {function} mutator - fn(data) => mutated data (or mutate in place)
 * @returns {*} the data after mutation
 */
export function modifyJSON(path, mutator) {
  return withFileLock(path, () => {
    const data = readJSON(path);
    const result = mutator(data);
    const out = result !== undefined ? result : data;
    // A missing file whose mutator latched an error (returned the null it was given)
    // must stay missing — writing would create a file containing literal `null`,
    // flipping existsSync-gated consumers. Creating a file is an explicit act:
    // return a real object for it.
    if (out === null && data === null) return out;
    writeJSONAtomic(path, out);
    return out;
  });
}

export function writeMD(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.tmp';
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, path);
}
