/**
 * x-projects-registry.mjs — machine-local project registry at ~/.xm/projects.json
 *
 * Schema:
 *   {
 *     "version": 1,
 *     "updated_at": "ISO8601",
 *     "projects": [
 *       { "id": "<basename>", "path": "<canonical>", "name": "<display>",
 *         "added_at": "ISO8601", "last_seen": "ISO8601",
 *         "tags": [], "archived": false }
 *     ]
 *   }
 *
 * Identity: canonical project path. Worktrees of the same repo collapse to the
 * main working tree path so they register as a single entry.
 */

import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, basename, dirname } from 'node:path';
import { execSync } from 'node:child_process';

import { withFileLock, writeJSONAtomic } from './x-build/json-file.mjs';

export const REGISTRY_PATH = join(homedir(), '.xm', 'projects.json');
const SCHEMA_VERSION = 1;

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg',
  'dist', 'build', 'target', 'out', '.next', '.nuxt',
  '__pycache__', '.venv', 'venv', '.tox',
  '.cache', '.claude', '.xm',
]);

function nowIso() { return new Date().toISOString(); }

function emptyRegistry() {
  return { version: SCHEMA_VERSION, updated_at: nowIso(), projects: [] };
}

export function loadRegistry() {
  if (!existsSync(REGISTRY_PATH)) return emptyRegistry();
  try {
    const obj = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8'));
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.projects)) return emptyRegistry();
    if (obj.version !== SCHEMA_VERSION) return emptyRegistry();
    return obj;
  } catch {
    return emptyRegistry();
  }
}

/**
 * Applies `change` to the registry that is on disk now, under a lock. `change`
 * returns the caller's result, and calls `save` when it changed the registry.
 */
function updateRegistry(change) {
  return withFileLock(REGISTRY_PATH, () => {
    const reg = loadRegistry();
    return change(reg, () => {
      reg.updated_at = nowIso();
      writeJSONAtomic(REGISTRY_PATH, reg);
    });
  });
}

/**
 * Resolve the canonical project path for `cwd`.
 * If cwd is a git worktree, returns the main worktree path. Otherwise returns cwd.
 */
export function resolveCanonicalPath(cwd) {
  const abs = resolve(cwd);
  try {
    const commonDir = execSync('git rev-parse --git-common-dir', {
      cwd: abs, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    const absCommon = resolve(abs, commonDir);
    if (basename(absCommon) === '.git') {
      return dirname(absCommon);
    }
  } catch { /* not in a git repo */ }
  return abs;
}

/**
 * Detect whether `cwd` (or its main repo) owns a .xm/.
 * Returns the canonical project path that owns the .xm/, or null.
 */
export function detectXmOwner(cwd) {
  const canonical = resolveCanonicalPath(cwd);
  if (existsSync(join(canonical, '.xm'))) return canonical;
  const abs = resolve(cwd);
  if (abs !== canonical && existsSync(join(abs, '.xm'))) return abs;
  return null;
}

function findEntry(reg, path) {
  return reg.projects.find((p) => p.path === path) || null;
}

/**
 * Idempotent register: bumps last_seen if entry exists; inserts otherwise.
 * Skips when no .xm/ is reachable from cwd.
 */
export function registerProject(cwd, opts = {}) {
  const owner = detectXmOwner(cwd);
  if (!owner) return { action: 'skipped', reason: 'no .xm/' };

  // noTouch: event-based callers (hooks/bootstrap) skip the lock and the write when
  // already registered, so the common path is read-only.
  if (opts.noTouch) {
    const known = findEntry(loadRegistry(), owner);
    if (known) return { action: 'unchanged', entry: known };
  }

  return updateRegistry((reg, save) => {
    const existing = findEntry(reg, owner);
    if (existing) {
      if (opts.noTouch) return { action: 'unchanged', entry: existing };
      existing.last_seen = nowIso();
      if (opts.unarchive && existing.archived) existing.archived = false;
      save();
      return { action: 'updated', entry: existing };
    }

    const entry = {
      id: opts.id || basename(owner),
      path: owner,
      name: opts.name || basename(owner),
      added_at: nowIso(),
      last_seen: nowIso(),
      tags: opts.tags || [],
      archived: false,
    };
    reg.projects.push(entry);
    save();
    return { action: 'added', entry };
  });
}

// Best-effort idempotent registration for event-based callers (dispatcher self-register,
// trace-session hook, CLI bootstrap). Writes ONLY when the project is newly added —
// already-registered projects incur a single registry read and no write. Never throws.
export function ensureRegistered(cwd) {
  try {
    return registerProject(cwd, { noTouch: true });
  } catch {
    return { action: 'error' };
  }
}

export function removeProject(idOrPath) {
  return updateRegistry((reg, save) => {
    const before = reg.projects.length;
    reg.projects = reg.projects.filter((p) => p.id !== idOrPath && p.path !== idOrPath);
    if (reg.projects.length === before) return { action: 'not_found' };
    save();
    return { action: 'removed', count: before - reg.projects.length };
  });
}

export function archiveProject(idOrPath, archived = true) {
  return updateRegistry((reg, save) => {
    const entry = reg.projects.find((p) => p.id === idOrPath || p.path === idOrPath);
    if (!entry) return { action: 'not_found' };
    entry.archived = archived;
    save();
    return { action: 'archived', entry };
  });
}

/** Drop entries whose path no longer exists or has no .xm/. */
export function gcRegistry({ dryRun = false } = {}) {
  const split = (reg) => {
    const stale = [];
    const kept = [];
    for (const p of reg.projects) (existsSync(join(p.path, '.xm')) ? kept : stale).push(p);
    return { stale, kept };
  };
  if (dryRun) return split(loadRegistry());
  return updateRegistry((reg, save) => {
    const { stale, kept } = split(reg);
    if (stale.length > 0) {
      reg.projects = kept;
      save();
    }
    return { stale, kept };
  });
}

/** Recursively scan rootDir for `.xm/` projects, collapsing worktrees. */
export function scanForProjects(rootDir, maxDepth = 4) {
  const results = new Set();
  const root = resolve(rootDir);

  function visit(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      const xmPath = join(fullPath, '.xm');
      if (existsSync(xmPath)) {
        try {
          if (statSync(xmPath).isDirectory()) {
            const canonical = resolveCanonicalPath(fullPath);
            results.add(existsSync(join(canonical, '.xm')) ? canonical : fullPath);
            continue;
          }
        } catch { /* skip */ }
      }
      visit(fullPath, depth + 1);
    }
  }

  if (existsSync(join(root, '.xm'))) {
    const canonical = resolveCanonicalPath(root);
    results.add(existsSync(join(canonical, '.xm')) ? canonical : root);
  } else {
    visit(root, 1);
  }
  return [...results];
}

export function importProjects(rootDir, { depth = 4, dryRun = false } = {}) {
  const found = scanForProjects(rootDir, depth);
  const summary = { added: [], updated: [], total: found.length };
  if (dryRun) {
    summary.dryRun = true;
    summary.found = found;
    return summary;
  }
  for (const path of found) {
    const result = registerProject(path);
    if (result.action === 'added') summary.added.push(result.entry);
    else if (result.action === 'updated') summary.updated.push(result.entry);
  }
  return summary;
}
