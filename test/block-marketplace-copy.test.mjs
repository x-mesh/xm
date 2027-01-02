// block-marketplace-copy hook — findSourcePath regex coverage.
//
// The hook runs main() at import time (reads stdin), so it can't be imported;
// exercise it as a subprocess with a stdin payload, exactly how Claude Code's
// PreToolUse hook invokes it. Covers the regex generalization from
// /^xm\/skills\/([^/]+)\// to /^xm\/skills\/([^/]+)\/(.+)$/ that makes the
// source hint accurate for sub-assets (flow.md, flow/*.mjs, strategies/*.md).
import { describe, test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSourcePath } from '../.claude/hooks/marketplace-copies.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const HOOK = join(REPO, '.claude', 'hooks', 'block-marketplace-copy.mjs');

function runHook(toolName, filePath) {
  const payload = JSON.stringify({ tool_name: toolName, tool_input: { file_path: filePath }, cwd: REPO });
  const r = spawnSync('node', [HOOK], {
    input: payload,
    env: { ...process.env, CLAUDE_PROJECT_DIR: REPO },
    encoding: 'utf8',
  });
  return { status: r.status, stderr: r.stderr || '' };
}

describe('block-marketplace-copy — blocks marketplace copies with accurate source hints', () => {
  test('blocks the flow engine copy and points at the flow/ source', () => {
    const r = runHook('Edit', 'xm/skills/agent/flow/flow-template.mjs');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('x-agent/skills/agent/flow/flow-template.mjs');
  });

  test('blocks the flow.md copy and points at the flow.md source', () => {
    const r = runHook('Write', 'xm/skills/agent/flow.md');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('x-agent/skills/agent/flow.md');
  });

  test('blocks a top-level SKILL.md copy (regression for the original behavior)', () => {
    const r = runHook('Edit', 'xm/skills/agent/SKILL.md');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('x-agent/skills/agent/SKILL.md');
  });

  test('blocks a nested strategy copy with the correct nested source hint', () => {
    const r = runHook('Edit', 'xm/skills/op/strategies/review.md');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('x-op/skills/op/strategies/review.md');
  });
});

describe('block-marketplace-copy — allows non-marketplace edits', () => {
  test('allows editing the source flow engine', () => {
    const r = runHook('Edit', 'x-agent/skills/agent/flow/flow-template.mjs');
    expect(r.status).toBe(0);
  });

  test('allows editing an unrelated repo file', () => {
    const r = runHook('Edit', 'README.md');
    expect(r.status).toBe(0);
  });

  test('ignores non-write tools even on a marketplace copy', () => {
    const r = runHook('Read', 'xm/skills/agent/flow/flow-template.mjs');
    expect(r.status).toBe(0);
  });
});

describe('block-marketplace-copy — protected set matches sync-bundle.sh', () => {
  // The xtrace output names both arguments of each sync_file call.
  const sync = spawnSync('bash', ['-x', 'scripts/sync-bundle.sh', '--check'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const sources = new Map([...sync.stderr.matchAll(/^\++ sync_file (\S+) (\S+)$/gm)].map(([, source, copy]) => [copy, source]));
  const reported = [...sync.stdout.matchAll(/^  OK {3}(.+)$/gm)].map((match) => match[1]);
  const tracked = spawnSync('git', ['ls-files', 'xm', 'x-*'], { cwd: REPO, encoding: 'utf8' });

  test('every copy is blocked and the hint names the source that the script copies', () => {
    expect(sync.status).toBe(0);
    expect(reported.length).toBeGreaterThan(300);
    expect([...sources.keys()].sort()).toEqual([...new Set(reported)].sort());
    const wrong = [...sources].filter(([copy, source]) => findSourcePath(copy, REPO) !== source);
    expect(wrong).toEqual([]);
  });

  test('a tracked file that is not a copy stays editable', () => {
    expect(tracked.status).toBe(0);
    const blocked = tracked.stdout.trim().split('\n').filter((file) => !sources.has(file) && findSourcePath(file, REPO));
    // x-agent holds the same TEAM.md, but the script does not copy it.
    expect(blocked).toEqual(['xm/skills/agent/TEAM.md']);
  });

  test('a file with the same name in another plugin does not change the hint', () => {
    const root = mkdtempSync(join(tmpdir(), 'xm-copies-'));
    try {
      for (const plugin of ['x-build', 'x-review']) {
        mkdirSync(join(root, plugin, 'lib'), { recursive: true });
        writeFileSync(join(root, plugin, 'lib', 'is-main-module.mjs'), '');
      }
      expect(findSourcePath('xm/lib/is-main-module.mjs', root)).toBe('x-review/lib/is-main-module.mjs');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each([
    'xm/skills/what-if/SKILL.md',
    'xm/skills/build/PRD-GUIDE.md',
    'xm/hooks/hooks.json',
    'xm/lib/x-extreme/core.mjs',
    'x-solver/lib/default-config.json',
    'x-build/lib/x-build/json-file.mjs',
    'x-solver/lib/x-build/local-helper.mjs',
    'x-panel/lib/x-build/local-helper.mjs',
  ])('allows %s, which has no other source', (file) => {
    expect(runHook('Edit', file).status).toBe(0);
  });

  test.each([
    ['xm/skills/wt/SKILL.md', 'x-wt/skills/wt/SKILL.md'],
    ['xm/lib/is-main-module.mjs', 'x-review/lib/is-main-module.mjs'],
    ['x-panel/lib/x-build/json-file.mjs', 'x-build/lib/x-build/json-file.mjs'],
  ])('blocks %s and names %s', (copy, source) => {
    const r = runHook('Edit', copy);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`  ${source}\n`);
  });

  test('blocks a new file in a mirrored directory, which the next sync would delete', () => {
    const r = runHook('Write', 'xm/skills/op/references/brand-new.md');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('x-op/skills/op/references/brand-new.md');
  });
});
