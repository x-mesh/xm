import { createHash } from 'node:crypto';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'x-review', 'lib', 'x-review-cli.mjs');
const PANEL = join(ROOT, 'x-panel', 'lib', 'x-panel-cli.mjs');
const FAKE_PANEL = join(import.meta.dirname, 'fixtures', 'fake-review-panel.mjs');
const FAKE_ROUTE = join(import.meta.dirname, 'fixtures', 'fake-review-route.mjs');
const PANEL_STUB = join(import.meta.dirname, 'fixtures', 'panel-stub-model.mjs');
const TRACE = join(import.meta.dirname, 'fixtures', 'fake-review-trace.mjs');
const dirs = [];

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'x-review-lifecycle-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1;\nexport const b = 2;\n');
  writeFileSync(join(dir, 'target.patch'), [
    'diff --git a/src/a.js b/src/a.js',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -1 +1,2 @@',
    ' export const a = 1;',
    '+export const b = 2;',
  ].join('\n'));
  for (const args of [['init'], ['config', 'user.email', 'review@example.test'], ['config', 'user.name', 'Review Fixture'], ['add', 'src/a.js'], ['commit', '-m', 'fixture']]) {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
  }
  return dir;
}

function env(dir, extra = {}) {
  return {
    ...process.env,
    XM_REVIEW_ROOT: join(dir, '.xm'),
    XM_REVIEW_PANEL_COMMAND: JSON.stringify(['node', FAKE_PANEL]),
    XM_REVIEW_TRACE_COMMAND: JSON.stringify(['node', TRACE]),
    ...extra,
  };
}

afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

describe('xm review executable lifecycle', () => {
  test('freezes immediate directory files and respects Git ignores', () => {
    const dir = workspace();
    mkdirSync(join(dir, 'src', 'nested'));
    writeFileSync(join(dir, 'src', 'nested', 'child.js'), 'export const child = 3;\n');
    writeFileSync(join(dir, '.gitignore'), 'src/ignored.js\n');
    writeFileSync(join(dir, 'src', 'ignored.js'), 'export const ignored = 4;\n');
    writeFileSync(join(dir, 'src', 'empty.js'), '');
    const result = spawnSync('node', [CLI, 'prepare', 'src', '--run-id', 'directory', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, '.xm/review/runs/directory/run.json'), 'utf8'));
    expect(manifest.target_files).toEqual(['src/a.js', 'src/empty.js']);
    expect(readFileSync(join(dir, '.xm/review/runs/directory/target.patch'), 'utf8')).toContain('export const b = 2;');
  });

  test('snapshots a checked out gitlink without reading its directory as a file', () => {
    const dir = workspace();
    mkdirSync(join(dir, 'vendor'));
    const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
    const staged = spawnSync('git', ['update-index', '--add', '--cacheinfo', `160000,${sha},vendor`], { cwd: dir, encoding: 'utf8' });
    expect(staged.status).toBe(0);
    const result = spawnSync('node', [CLI, 'prepare', 'src/a.js', '--run-id', 'gitlink', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, '.xm/review/runs/gitlink/run.json'), 'utf8'));
    expect(Buffer.from(manifest.snapshot.files.vendor, 'base64').toString()).toBe(`Subproject commit ${sha}\n`);
  });

  test('commit reviews bind gitlink snapshots to the committed pointer', () => {
    const dir = workspace();
    mkdirSync(join(dir, 'vendor'));
    const base = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
    for (const args of [['update-index', '--add', '--cacheinfo', `160000,${base},vendor`], ['commit', '-m', 'add gitlink']]) {
      expect(spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).status).toBe(0);
    }
    const result = spawnSync('node', [CLI, 'prepare', '--base-ref', base, '--run-id', 'committed-gitlink', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, '.xm/review/runs/committed-gitlink/run.json'), 'utf8'));
    expect(manifest.target_files).toEqual(['vendor']);
    expect(Buffer.from(manifest.snapshot.files.vendor, 'base64').toString()).toBe(`Subproject commit ${base}\n`);
  });

  test('workspace snapshots record tracked and untracked changes in initialized submodules', () => {
    for (const file of ['src/a.js', 'untracked.js']) {
      const dir = workspace();
      expect(spawnSync('git', ['clone', dir, join(dir, 'vendor')], { cwd: dir, encoding: 'utf8' }).status).toBe(0);
      const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
      expect(spawnSync('git', ['update-index', '--add', '--cacheinfo', `160000,${sha},vendor`], { cwd: dir, encoding: 'utf8' }).status).toBe(0);
      writeFileSync(join(dir, 'vendor', file), 'export const a = 9;\n');
      const result = spawnSync('node', [CLI, 'prepare', 'src/a.js', '--run-id', 'dirty-gitlink', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
      expect(result.status).toBe(0);
      const manifest = JSON.parse(readFileSync(join(dir, '.xm/review/runs/dirty-gitlink/run.json'), 'utf8'));
      expect(Buffer.from(manifest.snapshot.files.vendor, 'base64').toString()).toBe(`Subproject commit ${sha}-dirty\n`);
    }
  });

  test('preparation failures return a stop action without dispatch or budget consumption', () => {
    const dir = workspace();
    const log = join(dir, 'panel.jsonl');
    const result = spawnSync('node', [CLI, 'prepare', 'missing-target', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log }), encoding: 'utf8' });
    expect(result.status).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output).toMatchObject({ ok: false, action: { decision: 'stop', reason_code: 'review_command_failed', auto_review_allowed: false, auto_fix_allowed: false, continuation: 'human_decision', coverage_complete: false } });
    expect(output.recovery).toContain('Do not dispatch');
    expect(existsSync(log)).toBe(false);
    expect(existsSync(join(dir, '.xm/review/budget.json'))).toBe(false);
  });

  test('plain output exposes terminal stop and required human triage', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--no-trace'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_SEVERITY: 'high' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('action: stop');
    expect(result.stdout).toContain('continuation: human_triage');
    expect(result.stdout).toContain('Automatic review and fix are forbidden');
  });

  test('invalid preparation arguments expose the same stop guidance', () => {
    const dir = workspace();
    for (const json of [false, true]) {
      const result = spawnSync('node', [CLI, 'prepare', '--chunk-file-budget', '0', ...(json ? ['--json'] : [])], { cwd: dir, env: env(dir), encoding: 'utf8' });
      expect(result.status).toBe(2);
      if (json) expect(JSON.parse(result.stdout).action).toMatchObject({ decision: 'stop', continuation: 'human_decision', auto_review_allowed: false, auto_fix_allowed: false });
      else expect(result.stderr).toContain('action: stop');
      expect(existsSync(join(dir, '.xm'))).toBe(false);
    }
  });

  test('owns freeze, plan, chunk×lens dispatch, synthesis, trace, and success cleanup', () => {
    const dir = workspace();
    const log = join(dir, 'panel.jsonl');
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'run-ok', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    const runDir = join(dir, '.xm', 'review', 'runs', 'run-ok');
    expect(output.coverage).toEqual({ expected: 2, completed: 2, valid: 2, ok: true, complete: true });
    expect(output.verdict).toBe('LGTM');
    expect(output.findings).toHaveLength(1);
    for (const file of ['target.patch', 'plan.json', 'run.json', 'status.json', 'result.json', 'events.jsonl', 'trace.jsonl']) expect(existsSync(join(runDir, file))).toBe(true);
    expect(readdirSync(join(runDir, 'children')).sort()).toEqual(['correctness-chunk-001.json', 'risk-chunk-001.json']);
    expect(existsSync(join(runDir, 'work'))).toBe(false);
    expect(JSON.parse(readFileSync(join(runDir, 'trace-receipt.json'), 'utf8')).state).toBe('recorded');
    const invocations = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    expect(invocations).toHaveLength(2);
    expect(invocations.every((entry) => entry.args.includes('--engine') && entry.args.includes('native'))).toBe(true);
  });

  test('preserves failed artifacts and resume skips completed children', () => {
    const dir = workspace();
    const log = join(dir, 'panel.jsonl');
    const marker = join(dir, 'failed.marker');
    const runArgs = ['run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'run-resume', '--json'];
    const first = spawnSync('node', [CLI, ...runArgs], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log, XM_FAKE_PANEL_FAIL_LENS: 'risk', XM_FAKE_PANEL_FAIL_MARKER: marker }), encoding: 'utf8' });
    expect(first.status).toBe(1);
    expect(first.stderr).toContain('resume with: xm review resume run-resume');
    const runDir = join(dir, '.xm', 'review', 'runs', 'run-resume');
    expect(JSON.parse(readFileSync(join(runDir, 'status.json'), 'utf8')).state).toBe('failed');
    expect(existsSync(join(runDir, 'work'))).toBe(true);

    const resumed = spawnSync('node', [CLI, 'resume', 'run-resume', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log, XM_FAKE_PANEL_FAIL_LENS: 'risk', XM_FAKE_PANEL_FAIL_MARKER: marker }), encoding: 'utf8' });
    expect(resumed.status).toBe(0);
    const invocations = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    expect(invocations.slice(0, 2).map((entry) => entry.lens).sort()).toEqual(['correctness', 'risk']);
    expect(invocations[2].lens).toBe('risk');
    expect(readFileSync(join(runDir, 'events.jsonl'), 'utf8')).toContain('child_skipped');
    expect(existsSync(join(runDir, 'work'))).toBe(false);
  });

  test('resume re-dispatches a child that completed but failed validation', () => {
    const dir = workspace();
    const log = join(dir, 'panel.jsonl');
    const first = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'invalid-child', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log, XM_FAKE_PANEL_MODE: 'foreign-target' }), encoding: 'utf8' });
    expect(first.status).toBe(1);
    const runDir = join(dir, '.xm', 'review', 'runs', 'invalid-child');
    const childPath = join(runDir, 'children', 'risk-chunk-001.json');
    const rejected = JSON.parse(readFileSync(childPath, 'utf8'));
    expect(rejected.status).toBe('completed');
    expect(rejected.valid).toBe(false);
    expect(rejected.invalid_codes).toContain('finding_outside_target');
    expect(JSON.parse(readFileSync(join(runDir, 'status.json'), 'utf8')).invalid).toEqual(['risk-chunk-001']);

    const resumed = spawnSync('node', [CLI, 'resume', 'invalid-child', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log }), encoding: 'utf8' });
    expect(resumed.status).toBe(0);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(readFileSync(join(runDir, 'events.jsonl'), 'utf8')).toContain('child_redispatched');
    const repaired = JSON.parse(readFileSync(childPath, 'utf8'));
    expect(repaired.valid).toBe(true);
    expect(repaired.attempt).toBe(2);
    expect(repaired.invalid_codes).toBeUndefined();
  });

  test('salvages validated reports when one child fails report-scoped validation', () => {
    const dir = workspace();
    const log = join(dir, 'panel.jsonl');
    const first = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'partial-salvage', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log, XM_FAKE_PANEL_MODE: 'foreign-target' }), encoding: 'utf8' });
    expect(first.status).toBe(1);
    const runDir = join(dir, '.xm', 'review', 'runs', 'partial-salvage');
    const status = JSON.parse(readFileSync(join(runDir, 'status.json'), 'utf8'));
    expect(status.state).toBe('partial');
    expect(status.invalid).toEqual(['risk-chunk-001']);
    expect(status.valid_reports).toEqual(['correctness-chunk-001']);
    expect(readFileSync(join(runDir, 'events.jsonl'), 'utf8')).toContain('run_partial');
    // The salvage stays inside the run: an incomplete review must not become the project's
    // last result, which is what the review-fix gate reads as truth.
    expect(existsSync(join(runDir, 'partial-result.json'))).toBe(true);
    expect(existsSync(join(dir, '.xm', 'review', 'last-result.json'))).toBe(false);
    expect(existsSync(join(runDir, 'result.json'))).toBe(false);
    // The salvage carries the reports that validated, never the rejected one. risk-chunk-001
    // was refused for finding_outside_target; its src/foreign.js finding must not survive.
    const salvaged = JSON.parse(readFileSync(join(runDir, 'partial-result.json'), 'utf8'));
    expect(salvaged.findings.map((finding) => finding.file)).not.toContain('src/foreign.js');
    expect(salvaged.findings).toEqual([]);

    const resumed = spawnSync('node', [CLI, 'resume', 'partial-salvage', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log }), encoding: 'utf8' });
    expect(resumed.status).toBe(0);
    // Only the invalid child was re-dispatched: 2 initial + 1 repair.
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(JSON.parse(readFileSync(join(runDir, 'status.json'), 'utf8')).state).toBe('completed');
    expect(existsSync(join(dir, '.xm', 'review', 'last-result.json'))).toBe(true);
  });

  test('uses one canonical generated-copy-filtered target and integrity-bound provenance', () => {
    const dir = workspace();
    mkdirSync(join(dir, 'x-review/lib'), { recursive: true }); mkdirSync(join(dir, 'xm/lib/x-review'), { recursive: true });
    writeFileSync(join(dir, '.xm-review.json'), JSON.stringify({ generated_copy_roots: ['xm/lib'] }));
    writeFileSync(join(dir, 'generated.patch'), [
      'diff --git a/x-review/lib/a.mjs b/x-review/lib/a.mjs', '--- a/x-review/lib/a.mjs', '+++ b/x-review/lib/a.mjs', '@@ -1 +1 @@', '-export const v = 1;', '+export const v = 2;',
      'diff --git a/xm/lib/x-review/a.mjs b/xm/lib/x-review/a.mjs', '--- a/xm/lib/x-review/a.mjs', '+++ b/xm/lib/x-review/a.mjs', '@@ -1 +1 @@', '-export const v = 1;', '+export const v = 2;',
    ].join('\n'));
    const result = spawnSync('node', [CLI, 'run', 'generated.patch', '--lenses', 'correctness', '--run-id', 'canonical', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'clean' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const runDir = join(dir, '.xm/review/runs/canonical'); const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
    const target = readFileSync(join(runDir, 'target.patch'), 'utf8');
    expect(target).toContain('x-review/lib/a.mjs'); expect(target).not.toContain('xm/lib/x-review/a.mjs');
    expect(manifest.target_files).toEqual(['x-review/lib/a.mjs']);
    expect(manifest.chunks.flatMap(chunk => chunk.files)).toEqual(['x-review/lib/a.mjs']);
    expect(manifest.target.excluded_generated_copies).toEqual([{ file: 'xm/lib/x-review/a.mjs', source_file: 'x-review/lib/a.mjs' }]);
    expect(manifest.target.source_hash).not.toBe(manifest.target_hash);

    const terminal = join(runDir, 'terminal.json'); rmSync(terminal);
    const budgetPath = join(dir, '.xm/review/budget.json'); const state = JSON.parse(readFileSync(budgetPath, 'utf8')); state.active = 'canonical'; writeFileSync(budgetPath, JSON.stringify(state));
    manifest.target.excluded_generated_copies = []; writeFileSync(join(runDir, 'run.json'), JSON.stringify(manifest));
    const tampered = spawnSync('node', [CLI, 'finalize', 'canonical', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(tampered.status).not.toBe(0); expect(tampered.stderr).toContain('provenance');
  });

  test('keeps the report when one panel slot is unusable and the others reviewed', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'suspect-slot', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'suspect-slot' }), encoding: 'utf8' });
    // x-panel treats failed/suspect_empty as warn-only. Failing the whole report on one of them
    // discarded the other models' reviews — twice in real runs, once costing a chunk with 3 findings.
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    const report = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'suspect-slot', 'reports', 'risk-chunk-001.json'), 'utf8'));
    expect(report.excluded_models).toEqual(['fixture-challenger']);
  });

  test('still fails when no panel slot produced anything usable', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'no-usable-slot', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'all-slots-unusable' }), encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('no successful reviewer evidence');
  });

  test('drops only the finding whose line is unusable and keeps its well-formed sibling', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'malformed-line', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'malformed-line' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    // Two findings went in; the one without a line must be the only casualty. Invalidating the
    // whole report for it discarded 13 well-formed findings across 7 real reports.
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    expect(output.findings[0].line).toBe(2);
    const validation = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'malformed-line', 'validation.json'), 'utf8'));
    expect(validation.ok).toBe(true);
    expect(validation.valid_reports).toContain('risk-chunk-001');
    expect(validation.issues.map((entry) => entry.code)).toEqual(['finding_line']);
    expect(validation.finding_grounding).toMatchObject({ findings: 2, grounded: 1 });
    expect(validation.finding_grounding.reports).toContainEqual(
      expect.objectContaining({ report_id: 'risk-chunk-001', malformed_findings: [1] }),
    );
  });

  test('drops a finding whose citation belongs to a file other than the one it names', () => {
    const dir = workspace();
    writeFileSync(join(dir, 'src', 'b.js'), 'export const b = 1;\n');
    writeFileSync(join(dir, 'two.patch'), ['a', 'b'].flatMap((name) => [
      `diff --git a/src/${name}.js b/src/${name}.js`, `--- a/src/${name}.js`, `+++ b/src/${name}.js`, '@@ -1 +1 @@', `-export const ${name} = 0;`, `+export const ${name} = 1;`,
    ]).join('\n'));
    const result = spawnSync('node', [CLI, 'run', 'two.patch', '--lenses', 'risk', '--run-id', 'wrong-file', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'wrong-file' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    // The citation is real, so the report stays valid — but it names src/a.js while quoting
    // src/b.js, so the finding must not reach synthesis and steer the review-fix scope.
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(0);
    const validation = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'wrong-file', 'validation.json'), 'utf8'));
    expect(validation.ok).toBe(true);
    expect(validation.issues.map((entry) => entry.code)).toEqual(['finding_code_wrong_file']);
    expect(validation.finding_grounding).toMatchObject({ findings: 1, grounded: 0, wrong_file: 1 });
  });

  test('drops an ungrounded finding from synthesis instead of failing the run', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'ungrounded', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'ungrounded-finding' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(0);
    const validation = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'ungrounded', 'validation.json'), 'utf8'));
    expect(validation.ok).toBe(true);
    expect(validation.finding_grounding).toMatchObject({ findings: 1, grounded: 0, ungrounded: 1 });
    expect(validation.issues.map((entry) => entry.code)).toEqual(['finding_code_mismatch']);
  });

  test('fails closed on unknown flags and invalid targets', () => {
    const dir = workspace();
    const unknown = spawnSync('node', [CLI, 'run', 'target.patch', '--typo'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('unknown flag: --typo');
    const missing = spawnSync('node', [CLI, 'run', 'missing.patch'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('review target does not exist');
    expect(existsSync(join(dir, '.xm', 'review', 'runs'))).toBe(false);
    const escaped = spawnSync('node', [CLI, 'run', 'target.patch', '--run-id', '../escape'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(escaped.status).toBe(1);
    expect(escaped.stderr).toContain('invalid review run id');
    expect(existsSync(join(dir, '.xm', 'review', 'escape'))).toBe(false);
  });

  test('accepts the canonical x-panel verdict shape through the report validator', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--models', 'claude,codex', '--lenses', 'risk', '--rounds', '1', '--run-id', 'canonical-panel', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.coverage).toEqual({ expected: 1, completed: 1, valid: 1, ok: true, complete: true });
    expect(output.verdict).toBe('LGTM');
    expect(output.findings).toHaveLength(1);
    const runDir = join(dir, '.xm', 'review', 'runs', 'canonical-panel');
    expect(JSON.parse(readFileSync(join(runDir, 'validation.json'), 'utf8')).ok).toBe(true);
    expect(readdirSync(join(runDir, 'reports'))).toEqual(['risk-chunk-001.json']);
    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
    expect(manifest.plan.chunks[0].files).toEqual(['src/a.js']);
  });

  test('fails closed on foreign-target findings and evidence-free zero reports', () => {
    for (const [mode, code] of [['foreign-target', 'finding_outside_target']]) {
      const dir = workspace();
      const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', mode === 'foreign-target' ? 'risk' : 'correctness', '--run-id', mode, '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: mode }), encoding: 'utf8' });
      expect(result.status).toBe(1);
      const validation = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', mode, 'validation.json'), 'utf8'));
      expect(validation.ok).toBe(false);
      expect(validation.issues.map((entry) => entry.code)).toContain(code);
      expect(existsSync(join(dir, '.xm', 'review', 'last-result.json'))).toBe(false);
    }
    const dir = workspace();
    const evidenceFree = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness', '--run-id', 'evidence-free-zero', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'evidence-free-zero' }), encoding: 'utf8' });
    expect(evidenceFree.status).toBe(1);
    expect(evidenceFree.stderr).toContain('supplied no clean-review reason');
    expect(existsSync(join(dir, '.xm', 'review', 'last-result.json'))).toBe(false);
  });

  test('default target freezes untracked files before creating review artifacts', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', '--lenses', 'correctness', '--run-id', 'untracked', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const runDir = join(dir, '.xm', 'review', 'runs', 'untracked');
    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
    expect(manifest.reviewed_files_all).toContain('target.patch');
    expect(readFileSync(join(runDir, 'target.patch'), 'utf8')).toContain('diff --git a/target.patch b/target.patch');
  });

  test('rejects panel coverage claims that omit a frozen target file', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'missing-coverage', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'missing-coverage' }), encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('omitted checked files: src/a.js');
  });

  test('deduplicates equivalent findings across lenses before verdict counts', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'dedupe', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'duplicate' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    expect(output.findings[0].lenses).toEqual(['correctness', 'risk']);
    expect(output.counts.medium).toBe(1);
  });

  test('merges one Korean defect worded differently by two lenses and keeps the higher severity', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'korean-paraphrase', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'korean-paraphrase' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    expect(output.findings[0]).toMatchObject({ severity: 'Medium', lenses: ['correctness', 'risk'] });
  });

  test('merges identical Korean descriptions that cite different nearby lines', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'korean-identical', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'korean-identical' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    expect(output.findings[0].lenses).toEqual(['correctness', 'risk']);
  });

  test('merges a Korean description contained in a longer one on a nearby line', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'korean-partial', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'korean-partial' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    expect(output.findings[0].lenses).toEqual(['correctness', 'risk']);
  });

  test('keeps two distinct defects separate even when they quote the same line', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'shared-code-distinct', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'shared-code-distinct' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings.map((finding) => finding.lenses.join()).sort()).toEqual(['correctness', 'risk']);
  });

  test('keeps a missing-test finding separate from the production defect on the same line', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,tests', '--run-id', 'test-gap', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'test-gap' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings.map((finding) => finding.lenses.join()).sort()).toEqual(['correctness', 'tests']);
  });

  test('deduplicates equivalent findings with mixed dispositions conservatively', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'mixed-dedupe', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'mixed-disposition' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.findings).toHaveLength(1);
    expect(output.findings[0]).toMatchObject({ disposition: 'unreviewed', confidence: 'unresolved', source_dispositions: ['confirmed', 'unreviewed'] });
    expect(output.counts.medium).toBe(1);
  });

  test('dedupe preserves the highest severity and cited code/fix evidence', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--rounds', '1', '--run-id', 'evidence-dedupe', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'mixed-severity' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const shared = JSON.parse(result.stdout).findings.find((finding) => finding.file === 'src/a.js');
    expect(shared).toMatchObject({ severity: 'High', code: 'export const b = 2;', fix: 'Guard the exported value.', lenses: ['correctness', 'risk'] });
    expect(JSON.parse(result.stdout).counts.high).toBe(1);
  });

  test('executes one planner wave concurrently and records the measured wave count', () => {
  const dir = workspace();
    const log = join(dir, 'panel.jsonl');
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', 'parallel-wave', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_DELAY_MS: '250', XM_FAKE_PANEL_LOG: log }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    expect(calls).toHaveLength(2);
    expect(Math.max(...calls.map((call) => call.started_at))).toBeLessThan(Math.min(...calls.map((call) => call.ended_at)));
    expect(JSON.parse(result.stdout).execution.waves).toBe(1);
  });

  test('runs bounded waves sequentially while keeping each wave parallel', () => {
    const dir = workspace();
    for (const name of ['b', 'c']) writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 1;\n`);
    writeFileSync(join(dir, 'multi.patch'), ['a', 'b', 'c'].flatMap((name) => [
      `diff --git a/src/${name}.js b/src/${name}.js`, `--- a/src/${name}.js`, `+++ b/src/${name}.js`, '@@ -1 +1 @@', `-export const ${name} = 0;`, `+export const ${name} = 1;`,
    ]).join('\n'));
    const log = join(dir, 'panel.jsonl');
    const result = spawnSync('node', [CLI, 'run', 'multi.patch', '--lenses', 'correctness,risk', '--chunk-file-budget', '1', '--max-concurrent-reports', '4', '--run-id', 'two-waves', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_DELAY_MS: '150', XM_FAKE_PANEL_MODE: 'clean', XM_FAKE_PANEL_LOG: log, XM_FAKE_PANEL_WAVES: '4,2' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).sort((a, b) => a.started_at - b.started_at);
    expect(calls).toHaveLength(6);
    expect(Math.max(...calls.slice(0, 4).map((call) => call.ended_at))).toBeLessThanOrEqual(Math.min(...calls.slice(4).map((call) => call.started_at)));
    const output = JSON.parse(result.stdout);
    expect(output.execution.waves).toBe(2);
    const manifest = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'two-waves', 'run.json'), 'utf8'));
    expect(manifest.expected_reports.map((report) => report.wave).sort()).toEqual([1, 1, 1, 1, 2, 2]);
  });

  test('default concurrency is independent of lens count and collapses the same target into one wave', () => {
    const dir = workspace();
    for (const name of ['b', 'c']) writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 1;\n`);
    writeFileSync(join(dir, 'multi.patch'), ['a', 'b', 'c'].flatMap((name) => [
      `diff --git a/src/${name}.js b/src/${name}.js`, `--- a/src/${name}.js`, `+++ b/src/${name}.js`, '@@ -1 +1 @@', `-export const ${name} = 0;`, `+export const ${name} = 1;`,
    ]).join('\n'));
    const result = spawnSync('node', [CLI, 'run', 'multi.patch', '--lenses', 'correctness,risk', '--chunk-file-budget', '1', '--run-id', 'default-wave', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_DELAY_MS: '150', XM_FAKE_PANEL_MODE: 'clean' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.execution.waves).toBe(1);
    const manifest = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'default-wave', 'run.json'), 'utf8'));
    expect(manifest.expected_reports.every((report) => report.wave === 1)).toBe(true);
    expect(manifest.options.max_concurrent_reports).toBe(8);
  });

  test('a partly failed wave still dispatches the waves behind it', () => {
    const dir = workspace();
    for (const name of ['b', 'c']) writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 1;\n`);
    writeFileSync(join(dir, 'multi.patch'), ['a', 'b', 'c'].flatMap((name) => [
      `diff --git a/src/${name}.js b/src/${name}.js`, `--- a/src/${name}.js`, `+++ b/src/${name}.js`, '@@ -1 +1 @@', `-export const ${name} = 0;`, `+export const ${name} = 1;`,
    ]).join('\n'));
    const result = spawnSync('node', [CLI, 'run', 'multi.patch', '--lenses', 'correctness,risk', '--chunk-file-budget', '1', '--max-concurrent-reports', '4', '--run-id', 'partial-wave', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'correctness-unusable' }), encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    const children = join(dir, '.xm', 'review', 'runs', 'partial-wave', 'children');
    // chunk-003 sits in wave 2, behind the wave that failed; it used to never be dispatched.
    const wave2 = JSON.parse(readFileSync(join(children, 'risk-chunk-003.json'), 'utf8'));
    expect(wave2.status).toBe('completed');
    const risks = ['risk-chunk-001', 'risk-chunk-002', 'risk-chunk-003']
      .map((id) => JSON.parse(readFileSync(join(children, `${id}.json`), 'utf8')).status);
    expect(risks).toEqual(['completed', 'completed', 'completed']);
    const runDir = join(dir, '.xm/review/runs/partial-wave');
    expect(existsSync(join(runDir, 'partial-result.json'))).toBe(true);
    const terminal = JSON.parse(readFileSync(join(runDir, 'terminal.json'), 'utf8'));
    expect(terminal.action).toMatchObject({ decision: 'stop', reason_code: 'review_incomplete', auto_review_allowed: false, auto_fix_allowed: false, continuation: 'human_decision', coverage_complete: false });
    expect(terminal.partial_result_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  test('stops when a whole wave fails instead of burning the remaining waves', () => {
    const dir = workspace();
    for (const name of ['b', 'c']) writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 1;\n`);
    writeFileSync(join(dir, 'multi.patch'), ['a', 'b', 'c'].flatMap((name) => [
      `diff --git a/src/${name}.js b/src/${name}.js`, `--- a/src/${name}.js`, `+++ b/src/${name}.js`, '@@ -1 +1 @@', `-export const ${name} = 0;`, `+export const ${name} = 1;`,
    ]).join('\n'));
    const result = spawnSync('node', [CLI, 'run', 'multi.patch', '--lenses', 'correctness', '--chunk-file-budget', '1', '--max-concurrent-reports', '2', '--run-id', 'dead-wave', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_FAIL_LENS: 'correctness' }), encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    const children = join(dir, '.xm', 'review', 'runs', 'dead-wave', 'children');
    expect(existsSync(join(children, 'correctness-chunk-001.json'))).toBe(true);
    expect(existsSync(join(children, 'correctness-chunk-002.json'))).toBe(true);
    // wave 2 is never reached once wave 1 loses every child.
    expect(existsSync(join(children, 'correctness-chunk-003.json'))).toBe(false);
  });

  test('keeps a target inside the token budget in one chunk up to the default file budget', () => {
    const dir = workspace();
    const names = ['b', 'c', 'd', 'e', 'f', 'g'];
    for (const name of names) writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 1;\n`);
    writeFileSync(join(dir, 'wide.patch'), ['a', ...names].flatMap((name) => [
      `diff --git a/src/${name}.js b/src/${name}.js`, `--- a/src/${name}.js`, `+++ b/src/${name}.js`, '@@ -1 +1 @@', `-export const ${name} = 0;`, `+export const ${name} = 1;`,
    ]).join('\n'));
    const result = spawnSync('node', [CLI, 'run', 'wide.patch', '--lenses', 'correctness', '--run-id', 'one-chunk', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: 'clean' }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, '.xm', 'review', 'runs', 'one-chunk', 'run.json'), 'utf8'));
    // 7 files, far inside the 24k token budget: the file budget must not force a split.
    expect(manifest.chunks.length).toBe(1);
    expect(manifest.expected_reports.length).toBe(1);
  });

  test('rejects a non-positive --max-concurrent-reports', () => {
    const dir = workspace();
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--max-concurrent-reports', '0', '--json'], { cwd: dir, env: env(dir), encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('--max-concurrent-reports');
  });

  test('persists compatible result metadata from Phase 1 snapshots', () => {
    const dir = workspace();
    const traceLog = join(dir, 'trace.jsonl');
    const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', 'artifacts', '--json'], { cwd: dir, env: env(dir, { XM_FAKE_TRACE_LOG: traceLog }), encoding: 'utf8' });
    expect(result.status).toBe(0);
    const reviewDir = join(dir, '.xm', 'review');
    const saved = JSON.parse(readFileSync(join(reviewDir, 'last-result.json'), 'utf8'));
    expect(saved.reviewed_commit).toMatch(/^[0-9a-f]{40}$/);
    expect(saved.reviewed_files_all).toEqual(['src/a.js']);
    expect(saved.reviewed_file_snapshots).toEqual([{ file: 'src/a.js', exists: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(saved.target_coverage).toEqual({ expected: 1, checked: 1, complete: true, missing_files: [] });
    expect(saved.findings[0]).toMatchObject({ id: 'F1', finding_id: expect.stringMatching(/^rf_[0-9a-f]{16}$/), sources: ['fixture-risk'], confidence: 'challenged' });
    expect(existsSync(join(reviewDir, 'last-result.md'))).toBe(true);
    expect(readdirSync(join(reviewDir, 'history'))).toHaveLength(1);
    expect(existsSync(join(reviewDir, 'finding-lifecycle.json'))).toBe(true);
    expect(JSON.parse(readFileSync(traceLog, 'utf8'))).toEqual(['record', 'review', '--ref', saved.reviewed_commit, '--status', 'lgtm', '--artifact', join(reviewDir, 'runs', 'artifacts', 'result.json')]);
  });

  test('preserves unresolved and contested semantics in verdict thresholds', () => {
    for (const [name, mode, severity, verdict, disposition, count] of [
      ['unresolved-high', 'unchallenged', 'high', 'Request Changes', 'unreviewed', 1],
      ['unresolved-critical', 'unchallenged', 'critical', 'Block', 'unreviewed', 1],
      ['contested-critical', 'contested', 'critical', 'LGTM', 'contested', 0],
    ]) {
      const dir = workspace();
      const traceLog = join(dir, 'trace.jsonl');
      const result = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'risk', '--run-id', name, '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_MODE: mode, XM_FAKE_PANEL_SEVERITY: severity, XM_FAKE_TRACE_LOG: traceLog }), encoding: 'utf8' });
      expect(result.status).toBe(0);
      const output = JSON.parse(result.stdout);
      expect(output.verdict).toBe(verdict);
      expect(output.findings[0].disposition).toBe(disposition);
      expect(output.counts[severity]).toBe(count);
      expect(output.findings[0].sources).toEqual(['fixture-risk']);
      expect(JSON.parse(readFileSync(traceLog, 'utf8'))[5]).toBe(verdict.toLowerCase().replace(/\s+/g, '-'));
    }
  });

  test('fails closed when frozen target, chunk, prompt, or completed child report is tampered', () => {
    const cases = [
      ['target', (runDir) => writeFileSync(join(runDir, 'target.patch'), 'tampered\n'), 'frozen target bytes'],
      ['chunk', (runDir) => writeFileSync(join(runDir, 'chunks', 'chunk-001.patch'), 'tampered\n'), 'frozen chunk bytes'],
      ['prompt', (runDir) => writeFileSync(join(runDir, 'prompts', 'correctness.md'), 'tampered\n'), 'prompt bytes'],
      ['report', (runDir) => writeFileSync(join(runDir, 'reports', 'correctness-chunk-001.json'), '{}\n'), 'completed child binding mismatch'],
    ];
    for (const [name, tamper, message] of cases) {
      const dir = workspace();
      const log = join(dir, 'panel.jsonl');
      const marker = join(dir, 'failure.marker');
      const first = spawnSync('node', [CLI, 'run', 'target.patch', '--lenses', 'correctness,risk', '--run-id', name, '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log, XM_FAKE_PANEL_FAIL_LENS: 'risk', XM_FAKE_PANEL_FAIL_MARKER: marker }), encoding: 'utf8' });
      expect(first.status).toBe(1);
      const runDir = join(dir, '.xm', 'review', 'runs', name);
      tamper(runDir);
      const before = readFileSync(log, 'utf8').trim().split('\n').length;
      const resumed = spawnSync('node', [CLI, 'resume', name, '--json'], { cwd: dir, env: env(dir, { XM_FAKE_PANEL_LOG: log }), encoding: 'utf8' });
      expect(resumed.status).toBe(1);
      expect(resumed.stderr).toContain(message);
      expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(before);
      // Tampering is run-scoped: no salvaged synthesis, and no last result either.
      expect(existsSync(join(runDir, 'partial-result.json'))).toBe(false);
      expect(existsSync(join(dir, '.xm', 'review', 'last-result.json'))).toBe(false);
    }
  });
});

describe('xm panel review routing', () => {
  test('explicit review delegates with cross-vendor while shorthand remains native', () => {
    const dir = workspace();
    const log = join(dir, 'route.jsonl');
    const delegated = spawnSync('node', [PANEL, 'review', 'target.patch', '--models', 'claude,codex'], { cwd: dir, env: { ...process.env, XM_PANEL_REVIEW_COMMAND: JSON.stringify(['node', FAKE_ROUTE]), XM_FAKE_ROUTE_LOG: log, NO_COLOR: '1' }, encoding: 'utf8' });
    expect(delegated.status).toBe(0);
    expect(JSON.parse(delegated.stdout)).toEqual({ delegated: true });
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual(['run', 'target.patch', '--models', 'claude,codex', '--cross-vendor']);

    const delegatedEquals = spawnSync('node', [PANEL, 'review', 'target.patch', '--engine=lifecycle'], { cwd: dir, env: { ...process.env, XM_PANEL_REVIEW_COMMAND: JSON.stringify(['node', FAKE_ROUTE]), XM_FAKE_ROUTE_LOG: log, NO_COLOR: '1' }, encoding: 'utf8' });
    expect(delegatedEquals.status).toBe(0);
    expect(readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).at(-1)).toEqual(['run', 'target.patch', '--cross-vendor']);

    const shorthand = spawnSync('node', [PANEL, 'target.patch', '--models', 'claude,codex', '--rounds', '1', '--json'], {
      cwd: dir,
      env: { ...process.env, XM_PANEL_REVIEW_COMMAND: JSON.stringify(['node', FAKE_ROUTE]), XM_FAKE_ROUTE_LOG: log, X_PANEL_ROOT: join(dir, '.panel'), X_PANEL_GLOBAL_ROOT: join(dir, '.global'), X_PANEL_CMD_CLAUDE: PANEL_STUB, X_PANEL_CMD_CODEX: PANEL_STUB, NO_COLOR: '1' },
      encoding: 'utf8',
    });
    expect(shorthand.status).toBe(0);
    expect(JSON.parse(shorthand.stdout).run).toMatch(/^panel-/);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2);

    const invalidEngine = spawnSync('node', [PANEL, 'review', '--engine', 'other', 'target.patch'], { cwd: dir, env: process.env, encoding: 'utf8' });
    expect(invalidEngine.status).toBe(2);
    expect(invalidEngine.stderr).toContain('--engine must be native or lifecycle');
  });
});


describe('functional plan lifecycle binding', () => {
  test('rejects explicit false-valued plans without legacy splitting', () => {
    for (const value of [null, false, 0, '']) {
      const dir = workspace();
      writeFileSync(join(dir, 'plan.json'), JSON.stringify(value));
      const result = spawnSync('node', [CLI, 'prepare', 'target.patch', '--review-plan-file', 'plan.json', '--run-id', 'invalid-plan', '--json'], {cwd: dir, env: env(dir), encoding: 'utf8'});
      expect(result.status).not.toBe(0);
      expect(JSON.parse(result.stdout).error).toContain('invalid functional review plan');
      expect(existsSync(join(dir, '.xm/review/runs/invalid-plan/run.json'))).toBe(false);
    }
  });

  test('CLI preserves a feature across the legacy file limit and refuses a modified plan on resume', () => {
    const dir = workspace();
    const files = ['src/a.js', ...Array.from({length: 8}, (_, i) => `src/caller${i}.js`)];
    const original = readFileSync(join(dir, 'target.patch'), 'utf8');
    const patch = [original, ...files.slice(1).map(file => {
      writeFileSync(join(dir, file), 'export const caller = 2;\n');
      return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+export const caller = 2;`;
    })].join('\n');
    writeFileSync(join(dir, 'target.patch'), patch);
    const plan = {schema_version: 1, target_hash: `sha256:${createHash('sha256').update(patch).digest('hex')}`, summary: 'Shared API contract', groups: [{id: 'api', summary: 'Implementation and caller', files}]};
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
    const result = spawnSync('node', [CLI, 'prepare', 'target.patch', '--review-plan-file', 'plan.json', '--chunk-file-budget', '1', '--run-id', 'functional', '--json'], {cwd: dir, env: env(dir), encoding: 'utf8'});
    expect(result.status).toBe(0);
    const runDir = join(dir, '.xm/review/runs/functional');
    const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
    expect(manifest.chunks[0].feature_id).toBe('api');
    expect(manifest.chunks[0].files).toEqual(files);
    expect(manifest.chunks).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(runDir, 'plan.json'), 'utf8')).chunks).toHaveLength(1);
    expect(readFileSync(join(runDir, manifest.prompts[0].file), 'utf8')).toContain('Shared API contract');
    writeFileSync(join(runDir, 'review-plan.json'), JSON.stringify({...plan, summary: 'modified'}));
    const resumed = spawnSync('node', [CLI, 'resume', 'functional', '--json'], {cwd: dir, env: env(dir), encoding: 'utf8'});
    expect(resumed.status).not.toBe(0);
    expect(resumed.stdout).toContain('functional review plan bytes do not match');
  });
});
