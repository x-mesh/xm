// Maps a file that scripts/sync-bundle.sh writes to the source that it is copied from.
// test/block-marketplace-copy.test.mjs runs the script and fails when a copy is missing here.

import fs from 'node:fs';
import path from 'node:path';

const SINGLE_FILES = {
  'xm/docs/korean-output-style.md': 'docs/korean-output-style.md',
  'xm/hooks/trace-session.mjs': '.claude/hooks/trace-session.mjs',
  'x-build/lib/review-budget.mjs': 'x-review/lib/review-budget.mjs',
  'x-plan/lib/is-main-module.mjs': 'x-review/lib/is-main-module.mjs',
};

const MIRRORED_TREES = {
  'xm/references/': 'references/',
  'xm/public/': 'x-dashboard/public/',
  'xm/templates/hooks/': 'x-build/templates/hooks/',
  'xm/lib/cost/': 'x-build/lib/cost/',
};

// Modules that a plugin carries from another plugin, in the same layout as xm/lib.
const VENDORED_MODULES = {
  'x-build': 'x-plan',
  'x-dashboard': 'x-build',
  'x-memory': 'x-build',
  'x-panel': 'x-build',
};

// The script copies every lib/*.mjs of these plugins, so they win over a file with the same name elsewhere.
const WHOLE_LIB_PLUGINS = ['x-review', 'x-solver', 'x-remote'];

function pluginDirs(root, file) {
  const dirs = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('x-'))
    .map((entry) => entry.name)
    .sort();
  return file.endsWith('.mjs') ? [...WHOLE_LIB_PLUGINS, ...dirs] : dirs;
}

/** The path that `rel` is copied from, or null when `rel` is edited in place. */
export function findSourcePath(rel, root) {
  const exists = (file) => fs.existsSync(path.join(root, file));

  if (Object.hasOwn(SINGLE_FILES, rel)) return SINGLE_FILES[rel];

  for (const [copy, source] of Object.entries(MIRRORED_TREES)) {
    if (rel.startsWith(copy)) return source + rel.slice(copy.length);
  }

  // A file that the source skill lacks is still a copy when its directory is mirrored,
  // because the next sync deletes it. A top-level file without a source is xm-native.
  const skill = rel.match(/^xm\/skills\/([^/]+)\/(([^/]+)(?:\/.+)?)$/);
  if (skill) {
    const [, name, rest, top] = skill;
    const source = `x-${name}/skills/${name}`;
    return exists(`${source}/${top}`) ? `${source}/${rest}` : null;
  }

  const module = rel.match(/^(xm|x-[^/]+)\/lib\/(x-[^/]+)\/(.+)$/);
  if (module) {
    const [, holder, owner, rest] = module;
    const source = `${owner}/lib/${owner}/${rest}`;
    if (holder === 'xm') return exists(`${owner}/lib/${owner}`) ? source : null;
    return VENDORED_MODULES[holder] === owner && exists(source) ? source : null;
  }

  const shared = rel.match(/^xm\/(lib|commands)\/([^/]+)$/);
  if (shared) {
    const [, dir, file] = shared;
    return pluginDirs(root, file).map((plugin) => `${plugin}/${dir}/${file}`).find(exists) ?? null;
  }

  return null;
}
