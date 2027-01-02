import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'xm-adaptive-routing-'));
process.env.X_BUILD_ROOT = root;

beforeEach(async () => {
  const { adaptiveRoutingPath } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
  rmSync(adaptiveRoutingPath(), { force: true });
});

afterAll(() => {
  delete process.env.X_BUILD_ROOT;
  rmSync(root, { recursive: true, force: true });
});

function git(cwd, args) {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
}

function fixtureRepo() {
  const cwd = mkdtempSync(join(tmpdir(), 'xm-route-receipt-'));
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 1;\n');
  git(cwd, ['init', '-q']);
  git(cwd, ['config', 'user.email', 'test@example.com']);
  git(cwd, ['config', 'user.name', 'Test']);
  git(cwd, ['add', '.']);
  git(cwd, ['commit', '-qm', 'fixture']);
  return cwd;
}

const eligible = {
  task_class: 'bounded-transform',
  scope: 'bounded',
  independent: true,
  file_count: 2,
  risk: 'low',
  failure_modes: 2,
  gates: ['test', 'boundary'],
};

let eventSequence = 0;
function event(route, outcome, quality, cost, duration) {
  return {
    type: 'adaptive_route_outcome', task_class: eligible.task_class, selected_route: route,
    decision_id: `route-fixture-${eventSequence += 1}`, outcome, quality_passed: quality,
    cost_usd: cost, duration_ms: duration, learning_eligible: true,
  };
}

describe('adaptive runtime routing', () => {
  test('resolves planner and executor routes for Claude and Codex from shared config', async () => {
    const { resolveAdaptiveModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const routes = resolveAdaptiveModelRoutes({
      model_overrides: { planner: 'opus', executor: 'sonnet' },
      vendor_models: { codex: { opus: 'gpt-5.6-sol:xhigh', sonnet: 'gpt-5.6-terra:high' } },
    });

    expect(routes.warnings).toEqual([]);
    expect(routes.plan).toEqual({
      role: 'planner',
      model: 'opus',
      model_by_vendor: { claude: 'opus', codex: 'gpt-5.6-sol:xhigh' },
    });
    expect(routes.execute).toEqual({
      role: 'executor',
      model: 'sonnet',
      model_by_vendor: { claude: 'sonnet', codex: 'gpt-5.6-terra:high' },
    });
  });

  test('keeps model routes in the route decision and rejects malformed Codex effort', async () => {
    const { decideAdaptiveRoute, resolveAdaptiveModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const routes = resolveAdaptiveModelRoutes({
      model_overrides: { planner: 'opus', executor: 'sonnet' },
      vendor_models: { codex: { opus: 'gpt-5.6-sol:turbo', sonnet: 'gpt-5.6-terra:high' } },
    });
    const decision = decideAdaptiveRoute({ ...eligible, model_routes: routes });

    expect(routes.plan.model_by_vendor.codex).toBeUndefined();
    expect(routes.warnings[0]).toContain('unknown effort');
    expect(decision.model_routes).toEqual(routes);
  });

  test('a direct codex pin on executor dispatches its exact spec, planner is untouched (t3/R5)', async () => {
    const { resolveAdaptiveModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const routes = resolveAdaptiveModelRoutes({
      model_overrides: { executor: 'codex:gpt-5.6-luna:xhigh' },
    });

    expect(routes.warnings).toEqual([]);
    expect(routes.execute).toEqual({
      role: 'executor',
      model: 'haiku',
      model_by_vendor: { claude: 'haiku', codex: 'gpt-5.6-luna:xhigh' },
    });
    // planner has no override — same tier-reversal path as before the change.
    expect(routes.plan.model_by_vendor).toEqual({ claude: 'inherit', codex: 'gpt-5.6-sol' });
  });

  test('an unpinned role emits exactly the same model_by_vendor map as before the change', async () => {
    const { resolveAdaptiveModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const routes = resolveAdaptiveModelRoutes({ model_overrides: { executor: 'sonnet' } });
    expect(routes.execute).toEqual({
      role: 'executor',
      model: 'sonnet',
      model_by_vendor: { claude: 'sonnet', codex: 'gpt-5.6-terra' },
    });
  });

  test('derives a stable class and high-risk signals from task facts', async () => {
    const { classifyAdaptiveTask, decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const classification = classifyAdaptiveTask({
      kind: 'bugfix', files: ['src/parser.mjs', 'test/parser.test.mjs'], independent: true, risk: 'low',
    });
    expect(classification).toMatchObject({ task_class: 'bugfix-code', scope: 'bounded', risk: 'low' });
    expect(decideAdaptiveRoute({ classification, failure_modes: 2, gates: ['test', 'boundary'] }).route).toBe('direct');
    const risky = classifyAdaptiveTask({
      kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
    });
    expect(risky.risk).toBe('high');
    expect(decideAdaptiveRoute({ classification: risky, failure_modes: 1, gates: ['schema'] }).route).toBe('planned');
  });

  test('selects direct only for bounded independent work with a strong deterministic gate', async () => {
    const { decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    expect(decideAdaptiveRoute(eligible).route).toBe('direct');
    expect(decideAdaptiveRoute({ ...eligible, independent: false }).blockers).toContain('files_not_independent');
    expect(decideAdaptiveRoute({ ...eligible, gates: ['test'] }).blockers).toContain('strong_quality_gate_missing');
    expect(decideAdaptiveRoute({ ...eligible, risk: 'high' }).route).toBe('planned');
  });

  test('fails closed on unknown requested gates while keeping the decision recordable', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute({ ...eligible, gates: [...eligible.gates, 'looks-good'] });
    expect(decision.route).toBe('planned');
    expect(decision.blockers).toContain('unknown_quality_gate');
    expect(decision.unknown_gates).toEqual(['looks-good']);
    expect(decision.gates).toEqual(eligible.gates);
    module.recordAdaptiveDecision(decision);
    expect(() => module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: decision.task_class, selected_route: 'planned',
      outcome: 'accepted', quality_passed: true, gates_run: eligible.gates,
    })).not.toThrow();
  });

  test('fails closed after any historical final quality failure', async () => {
    const { decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const result = decideAdaptiveRoute(eligible, [event('direct', 'failed', false, 0.1, 10)]);
    expect(result.route).toBe('planned');
    expect(result.blockers).toContain('historical_quality_failure');
  });

  test('disables direct when ten samples exceed the 40 percent escalation ceiling', async () => {
    const { decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const rows = Array.from({ length: 10 }, (_, index) => event('direct', index < 5 ? 'escalated' : 'accepted', true, 0.1, 10));
    const result = decideAdaptiveRoute(eligible, rows);
    expect(result.telemetry.escalation_rate).toBe(0.5);
    expect(result.route).toBe('planned');
    expect(result.blockers).toContain('escalation_rate_above_40_percent');
  });

  test('does not claim sufficient escalation evidence from planned-only samples', async () => {
    const { decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const rows = Array.from({ length: 10 }, () => event('planned', 'accepted', true, 1, 100));
    const result = decideAdaptiveRoute(eligible, rows);
    expect(result.telemetry.sufficient_sample).toBe(false);
    expect(result.blockers).not.toContain('escalation_rate_above_40_percent');
  });

  test('requires measured cost and latency improvements when both routes have samples', async () => {
    const { decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const rows = [
      ...Array.from({ length: 3 }, () => event('direct', 'accepted', true, 0.9, 90)),
      ...Array.from({ length: 3 }, () => event('planned', 'accepted', true, 1.0, 100)),
    ];
    const result = decideAdaptiveRoute(eligible, rows);
    expect(result.route).toBe('planned');
    expect(result.blockers).toContain('cost_saving_below_20_percent');
    expect(result.blockers).toContain('latency_saving_below_15_percent');
  });

  test('records only bounded numeric outcome metadata and feeds it back into decisions', async () => {
    const module = await import(`../x-build/lib/x-build/adaptive-routing.mjs?root=${Date.now()}`);
    const decision = module.decideAdaptiveRoute(eligible);
    module.recordAdaptiveDecision(decision);
    const recorded = module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true, duration_ms: 42, cost_usd: 0.02,
      gates_run: eligible.gates,
    });
    expect(recorded.type).toBe('adaptive_route_outcome');
    expect(recorded.learning_eligible).toBe(false);
    expect(module.readAdaptiveRoutingEvents()).toHaveLength(2);
    expect(JSON.stringify(recorded)).not.toContain('prompt');
    expect(JSON.stringify(recorded)).not.toContain('files');
  });

  test('keeps omitted cost unknown and measures duration from the recorded decision', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute(eligible);
    module.recordAdaptiveDecision(decision);
    const recorded = module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true,
      gates_run: eligible.gates,
    });
    expect(recorded.duration_ms).toBeGreaterThanOrEqual(0);
    expect(recorded.cost_usd).toBeNull();
    const stats = module.aggregateAdaptiveRouting(module.readAdaptiveRoutingEvents(), eligible.task_class);
    expect(stats.direct_cost_usd_avg).toBeNull();
    expect(stats.direct_latency_ms_p50).toBeNull();
  });

  test('deduplicates concurrent outcome replays when aggregating route evidence', async () => {
    const { aggregateAdaptiveRouting } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const duplicate = { ...event('direct', 'accepted', true, 0.1, 10), decision_id: 'route-duplicate' };
    const stats = aggregateAdaptiveRouting([duplicate, { ...duplicate, event_id: 'second' }], eligible.task_class);
    expect(stats.samples).toBe(1);
    expect(stats.direct_samples).toBe(1);
  });

  test('rejects unstable class ids, invalid metrics, and contradictory outcomes', async () => {
    const { decideAdaptiveRoute, recordAdaptiveDecision, recordAdaptiveOutcome } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = decideAdaptiveRoute(eligible);
    recordAdaptiveDecision(decision);
    expect(decideAdaptiveRoute({ ...eligible, task_class: 'src/foo.ts' }).blockers).toContain('task_class_invalid');
    expect(() => recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: 'bounded-transform', selected_route: 'planned', outcome: 'escalated',
      quality_passed: true, duration_ms: 1, cost_usd: 0.1,
      gates_run: eligible.gates,
    })).toThrow('planned route cannot have escalated outcome');
    expect(() => recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: 'bounded-transform', selected_route: 'direct', outcome: 'accepted',
      quality_passed: true, duration_ms: -1, cost_usd: 0.1,
    })).toThrow('duration_ms must be a non-negative number');
  });

  test('binds each outcome to one decision and rejects route mismatch or replay', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute(eligible);
    module.recordAdaptiveDecision(decision);
    expect(() => module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'planned',
      outcome: 'accepted', quality_passed: true, duration_ms: 1, cost_usd: 0.1,
      gates_run: eligible.gates,
    })).toThrow('selected_route does not match');
    module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true, duration_ms: 1, cost_usd: 0.1,
      gates_run: eligible.gates,
    });
    expect(() => module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true, duration_ms: 1, cost_usd: 0.1,
      gates_run: eligible.gates,
    })).toThrow('decision_id already has an outcome');
  });

  test('requires evidence that every selected gate ran before recording a quality pass', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute(eligible);
    module.recordAdaptiveDecision(decision);
    expect(() => module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true, gates_run: ['test'],
    })).toThrow('quality pass is missing required gates: boundary');
  });

  test('rejects unknown gate names so quality evidence stays comparable', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute(eligible);
    module.recordAdaptiveDecision(decision);
    expect(() => module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true, gates_run: [...eligible.gates, 'looks-good'],
    })).toThrow('gates_run contains an unknown quality gate');
  });

  test('measures elapsed time automatically when the caller omits duration', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute(eligible);
    const recordedDecision = module.recordAdaptiveDecision(decision);
    const recorded = module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: eligible.task_class, selected_route: 'direct',
      outcome: 'accepted', quality_passed: true, gates_run: eligible.gates,
      now_ms: Date.parse(recordedDecision.timestamp) + 123,
    });
    expect(recorded.duration_ms).toBe(123);
  });

  test('routes periodic planned calibration samples without lowering the quality gate', async () => {
    const { ADAPTIVE_CALIBRATION_INTERVAL, decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const rows = Array.from({ length: ADAPTIVE_CALIBRATION_INTERVAL }, () => event('direct', 'accepted', true, 0.1, 10));
    const result = decideAdaptiveRoute(eligible, rows);
    expect(result.route).toBe('planned');
    expect(result.blockers).toContain('calibration_sample_due');
    expect(result.quality_hard_gate).toBe(true);
  });

  test('collects three planned calibration samples in the active comparison window', async () => {
    const { ADAPTIVE_EVALUATION_WINDOW, aggregateAdaptiveRouting, decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const rows = [];
    for (let index = 0; index < ADAPTIVE_EVALUATION_WINDOW; index += 1) {
      const route = decideAdaptiveRoute(eligible, rows).route;
      rows.push(event(route, 'accepted', true, route === 'direct' ? 0.1 : 1, route === 'direct' ? 10 : 100));
    }
    const stats = aggregateAdaptiveRouting(rows, eligible.task_class);
    expect(stats.planned_samples).toBe(2);
    expect(decideAdaptiveRoute(eligible, rows).blockers).toContain('calibration_sample_due');
  });

  test('keeps a direct quality failure fail-closed after the performance window advances', async () => {
    const { ADAPTIVE_EVALUATION_WINDOW, decideAdaptiveRoute } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const rows = [
      event('direct', 'failed', false, 0.2, 20),
      ...Array.from({ length: ADAPTIVE_EVALUATION_WINDOW }, () => event('planned', 'accepted', true, 1, 100)),
    ];
    const result = decideAdaptiveRoute(eligible, rows);
    expect(result.telemetry.samples).toBe(ADAPTIVE_EVALUATION_WINDOW);
    expect(result.telemetry.observed_samples).toBe(ADAPTIVE_EVALUATION_WINDOW + 1);
    expect(result.telemetry.final_quality_failures).toBe(0);
    expect(result.telemetry.historical_final_quality_failures).toBe(1);
    expect(result.blockers).toContain('historical_quality_failure');
    expect(result.route).toBe('planned');
  });

  test('binds start, CLI-run gates, byte hashes, and finish into one receipt', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      const lease = module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'], now_ms: 1000,
      });
      expect(lease.baseline_head).toMatch(/^[0-9a-f]{40}$/);
      expect(statSync(join(root, 'adaptive-runs', `${decision.decision_id}.lease.json`)).mode & 0o077).toBe(0);
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 });
      expect(receipt.passed).toBe(true);
      expect(receipt.changed_expected_files).toEqual(['src/value.mjs']);
      expect(receipt.gates.every((gate) => gate.passed)).toBe(true);
      expect(JSON.stringify(receipt)).not.toContain('node --check');
      const finished = module.finishAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 });
      expect(finished.outcome.duration_ms).toBe(200);
      expect(finished.outcome.cost_usd).toBeNull();
      expect(finished.outcome.quality_passed).toBe(true);
      expect(finished.outcome.learning_eligible).toBe(true);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('rejects unexpected files and post-verification mutations', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'] });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(cwd, 'unexpected.txt'), 'not allowed\n');
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id });
      expect(receipt.passed).toBe(false);
      expect(receipt.unexpected_files).toContain('unexpected.txt');
      expect(() => module.finishAdaptiveRun({ decision_id: decision.decision_id })).toThrow('execution receipt did not pass');
    } finally { rmSync(cwd, { recursive: true, force: true }); }

    const second = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({ decision_id: decision.decision_id, cwd: second, expected_files: ['src/value.mjs'], gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'] });
      writeFileSync(join(second, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
      writeFileSync(join(second, 'src', 'value.mjs'), 'export const value = 3;\n');
      expect(() => module.finishAdaptiveRun({ decision_id: decision.decision_id })).toThrow('changed after verification receipt');
    } finally { rmSync(second, { recursive: true, force: true }); }
  });

  // `route start --help` used to ignore --help and open a real lease, which then blocked the actual start.
  test('route <verb> --help prints options without executing the verb', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      const gateArgs = ['--gate-cmd', 'test=node --check src/value.mjs', '--gate-cmd', 'boundary=test -s src/value.mjs'];
      const cli = join(import.meta.dir, '..', 'x-build', 'lib', 'x-build-cli.mjs');
      const result = Bun.spawnSync(['node', cli, 'route', 'start', '--decision-id', decision.decision_id, '--expected-files', 'src/value.mjs', ...gateArgs, '--help'], {
        cwd, env: { ...process.env, X_BUILD_ROOT: root }, stdout: 'pipe', stderr: 'pipe',
      });
      expect(result.exitCode).toBe(0);
      expect(new TextDecoder().decode(result.stdout)).toContain('--allow-dirty');
      const short = Bun.spawnSync(['node', cli, 'route', 'start', '--decision-id', decision.decision_id, '--expected-files', 'src/value.mjs', ...gateArgs, '-h'], {
        cwd, env: { ...process.env, X_BUILD_ROOT: root }, stdout: 'pipe', stderr: 'pipe',
      });
      expect(new TextDecoder().decode(short.stdout)).toContain('--allow-dirty');
      expect(() => module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], gate_commands: [gateArgs[1], gateArgs[3]],
      })).not.toThrow();
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  // A planned run had no way out of verification_failed: fallback is direct-only, verify
  // refused a non-started lease, and the failure erased the gate commands.
  test('a planned lease can be re-verified after fixing what failed', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const classification = module.classifyAdaptiveTask({
        kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
      });
      const decision = module.decideAdaptiveRoute({ classification, failure_modes: 1, gates: ['schema'] });
      expect(decision.route).toBe('planned');
      module.recordAdaptiveDecision(decision);
      // The gate passes only once the marker exists, so the first verify fails on the gate.
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: decision.gates.map((gate) => `${gate}=test -f src/ok.marker`), now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      const failed = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 });
      expect(failed.passed).toBe(false);
      expect(failed.gates.every((gate) => gate.passed)).toBe(false);
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('fix_then_verify');

      // gate_commands survive the failure, so the same lease can run its gates again.
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      const repaired = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 });
      expect(repaired.unexpected_files).toContain('src/ok.marker');
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('restore_undeclared_then_verify_or_close');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  // The undeclared file is one the gates need, so restoring it fails them and abandon needs the
  // baseline worktree: close is the only exit, and it must not count as accepted or failed.
  test('a planned lease that passed its gates but changed an undeclared file closes without an outcome', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const classification = module.classifyAdaptiveTask({
        kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
      });
      const decision = module.decideAdaptiveRoute({ classification, failure_modes: 1, gates: ['schema'] });
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: decision.gates.map((gate) => `${gate}=test -f src/ok.marker`), now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      const gateFailure = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 });
      expect(gateFailure.passed).toBe(false);
      expect(() => module.closeAdaptiveRun({ decision_id: decision.decision_id })).toThrow('gates all passed');

      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 }).passed).toBe(false);
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'changed after the receipt\n');
      writeFileSync(join(cwd, 'src', 'extra.marker'), 'new\n');
      expect(() => module.closeAdaptiveRun({ decision_id: decision.decision_id })).toThrow('verify again');
      rmSync(join(cwd, 'src', 'extra.marker'));
      // Same undeclared list, but its bytes are not the ones the gates ran against.
      expect(() => module.closeAdaptiveRun({ decision_id: decision.decision_id })).toThrow('verify again');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1250 }).passed).toBe(false);

      const closed = module.closeAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1300 });
      expect(closed).toMatchObject({ status: 'closed', closed_reason: 'undeclared_files', undeclared_files: ['src/ok.marker'] });
      expect(closed.gate_commands).toBeUndefined();
      expect(module.readAdaptiveRoutingEvents().filter((row) => row?.type === 'adaptive_route_outcome' && row.decision_id === decision.decision_id)).toHaveLength(0);
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0]).toMatchObject({ status: 'closed', next_action: 'none', stale: false });
      for (const call of [module.verifyAdaptiveRun, module.finishAdaptiveRun, module.abandonAdaptiveRun, module.closeAdaptiveRun]) {
        expect(() => call({ decision_id: decision.decision_id })).toThrow();
      }
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  // Closing a fallback writes no outcome, so the direct attempt's verification failure would
  // stay unresolved and block every later direct decision for the class.
  test('a planned-fallback lease cannot be closed, and status does not offer close for it', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=test -f src/ok.marker', 'boundary=true'], now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 }).passed).toBe(false);
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 1;\n');
      module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, fallback: true, now_ms: 1200 });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 3;\n');
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1300 });
      expect(receipt.passed).toBe(false);
      expect(receipt.unexpected_files).toEqual(['src/ok.marker']);
      expect(receipt.gates.every((gate) => gate.passed)).toBe(true);
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('restore_undeclared_then_verify');
      expect(() => module.closeAdaptiveRun({ decision_id: decision.decision_id })).toThrow('planned-fallback lease must finish or abandon');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('close refuses a lease whose baseline dirty bytes changed after the receipt', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      writeFileSync(join(cwd, 'notes.txt'), 'already dirty\n');
      const classification = module.classifyAdaptiveTask({
        kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
      });
      const decision = module.decideAdaptiveRoute({ classification, failure_modes: 1, gates: ['schema'] });
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], allow_dirty: true,
        gate_commands: decision.gates.map((gate) => `${gate}=test -f src/ok.marker`), now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 }).passed).toBe(false);
      writeFileSync(join(cwd, 'notes.txt'), 'edited after the receipt\n');
      expect(() => module.closeAdaptiveRun({ decision_id: decision.decision_id })).toThrow('baseline dirty bytes changed');
      writeFileSync(join(cwd, 'notes.txt'), 'already dirty\n');
      expect(module.closeAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 }).status).toBe('closed');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  // verify leaves expected files out of the baseline-dirty comparison; close must too, or an
  // expected file that was already dirty at start would block close however often verify runs.
  test('close accepts a lease whose expected file was already dirty at start', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 9;\n');
      const classification = module.classifyAdaptiveTask({
        kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
      });
      const decision = module.decideAdaptiveRoute({ classification, failure_modes: 1, gates: ['schema'] });
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], allow_dirty: true,
        gate_commands: decision.gates.map((gate) => `${gate}=test -f src/ok.marker`), now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 });
      expect(receipt.unexpected_files).toEqual(['src/ok.marker']);
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('restore_undeclared_then_verify_or_close');
      expect(module.closeAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 })).toMatchObject({ status: 'closed', undeclared_files: ['src/ok.marker'] });
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('a direct lease cannot be closed; it keeps fallback and abandon as its exits', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      expect(decision.route).toBe('direct');
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=true', 'boundary=true'], now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(cwd, 'src', 'undeclared.mjs'), 'export {};\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 }).passed).toBe(false);
      expect(() => module.closeAdaptiveRun({ decision_id: decision.decision_id })).toThrow('a direct lease uses route start --fallback');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('a planned-fallback lease can be re-verified after its own verify fails', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      // Fail the direct attempt, then escalate to the planned fallback with a gate that only
      // passes once the marker exists, so the fallback's own first verify also fails.
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=test -f src/ok.marker', 'boundary=test -s src/value.mjs'], now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 }).passed).toBe(false);
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 1;\n');
      const fallback = module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, fallback: true, now_ms: 1200 });
      expect(fallback.execution_phase).toBe('planned-fallback');
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 3;\n');
      const failedFallback = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1300 });
      expect(failedFallback.passed).toBe(false);
      // The predicate admits every non-direct phase, so the fallback is re-verifiable and the
      // status branch reads the receipt rather than offering the direct-only fallback again.
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('fix_then_verify');
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      expect(() => module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1400 })).not.toThrow();
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('a planned lease whose HEAD moved is advised an action abandon accepts', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const classification = module.classifyAdaptiveTask({
        kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
      });
      const decision = module.decideAdaptiveRoute({ classification, failure_modes: 1, gates: ['schema'] });
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: decision.gates.map((gate) => `${gate}=node --check src/value.mjs`), now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      for (const args of [['add', 'src/value.mjs'], ['commit', '-qm', 'mid-run']]) git(cwd, args);
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 });
      expect(receipt.head_changed).toBe(true);
      expect(receipt.passed).toBe(false);
      // `abandon` alone always throws in this state, so the advice has to name the restore first.
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('restore_head_then_abandon');
      expect(() => module.abandonAdaptiveRun({ decision_id: decision.decision_id }))
        .toThrow('cannot abandon after HEAD changed');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('a direct lease cannot be re-verified, so its escalation stays recorded', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=test -f src/ok.marker', 'boundary=test -s src/value.mjs'], now_ms: 1000,
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1100 }).passed).toBe(false);
      // finishAdaptiveRun labels anything that is not a planned-fallback `accepted`, and
      // escalation telemetry counts only `escalated`, so a second verify here would erase the
      // escalation the routing evidence gate depends on. Fallback and abandon stay the exits.
      writeFileSync(join(cwd, 'src', 'ok.marker'), 'ok\n');
      expect(() => module.verifyAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 }))
        .toThrow('execution lease is not verifiable: verification_failed');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('expected files are fixed at route start and cannot be amended on verify', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const classification = module.classifyAdaptiveTask({
        kind: 'feature', files: ['src/api.mjs'], independent: true, risk: 'low', public_contract: true,
      });
      const decision = module.decideAdaptiveRoute({ classification, failure_modes: 1, gates: ['schema'] });
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: decision.gates.map((gate) => `${gate}=node --check src/value.mjs`),
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(cwd, 'src', 'locale.mjs'), 'export const locale = "ko";\n');
      expect(() => module.verifyAdaptiveRun({
        decision_id: decision.decision_id, expected_files: ['src/value.mjs', 'src/locale.mjs'],
      })).toThrow('expected files are fixed at route start');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('restarts a failed direct run only from a clean planned fallback and records escalation', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'], now_ms: 1000 });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(cwd, 'unexpected.txt'), 'not allowed\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(false);
      expect(() => module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, fallback: true })).toThrow('working tree must be clean');
      rmSync(join(cwd, 'unexpected.txt'));
      git(cwd, ['checkout', '--', 'src/value.mjs']);
      const fallback = module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, fallback: true, now_ms: 1100 });
      expect(fallback.execution_phase).toBe('planned-fallback');
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 3;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
      const finished = module.finishAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1300 });
      expect(finished.outcome.outcome).toBe('escalated');
      expect(finished.outcome.duration_ms).toBe(300);
      expect(finished.lease.failed_direct_receipt).toContain('direct-failed.receipt.json');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('rejects expected files that resolve through a symlink outside the repository', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    const outside = mkdtempSync(join(tmpdir(), 'xm-route-outside-'));
    try {
      symlinkSync(outside, join(cwd, 'linked'));
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      expect(() => module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['linked/value.mjs'],
        gate_commands: ['test=true', 'boundary=true'], allow_dirty: true,
      })).toThrow('resolves outside cwd');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('fails verification when a gate mutates an unexpected file or changes HEAD', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        // Writes only once the change is in: route start refuses a gate that writes during the
        // baseline run, so the side effect has to first appear at verify for verify to see it.
        gate_commands: ['test=node --check src/value.mjs', 'boundary=if grep -q "value = 2" src/value.mjs; then touch gate-side-effect.txt; fi'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id });
      expect(receipt.passed).toBe(false);
      expect(receipt.unexpected_files).toContain('gate-side-effect.txt');
    } finally { rmSync(cwd, { recursive: true, force: true }); }

    const second = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd: second, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(second, 'src', 'value.mjs'), 'export const value = 2;\n');
      git(second, ['add', '.']);
      git(second, ['commit', '-qm', 'unexpected commit']);
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id });
      expect(receipt.passed).toBe(false);
      expect(receipt.head_changed).toBe(true);
    } finally { rmSync(second, { recursive: true, force: true }); }
  });

  test('allows an expected dirty file while preventing changes to unrelated dirty baseline files', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      writeFileSync(join(cwd, 'notes.txt'), 'user work\n');
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 1; // starting edit\n');
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], allow_dirty: true,
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
    } finally { rmSync(cwd, { recursive: true, force: true }); }

    const second = fixtureRepo();
    try {
      writeFileSync(join(second, 'notes.txt'), 'user work\n');
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd: second, expected_files: ['src/value.mjs'], allow_dirty: true,
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(second, 'src', 'value.mjs'), 'export const value = 2;\n');
      writeFileSync(join(second, 'notes.txt'), 'agent overwrote user work\n');
      const receipt = module.verifyAdaptiveRun({ decision_id: decision.decision_id });
      expect(receipt.passed).toBe(false);
      expect(receipt.baseline_dirty_changed).toContain('notes.txt');
    } finally { rmSync(second, { recursive: true, force: true }); }
  });

  test.each([
    ['edited', (cwd) => writeFileSync(join(cwd, 'notes.txt'), 'edited after the receipt\n')],
    ['deleted', (cwd) => rmSync(join(cwd, 'notes.txt'))],
    ['restored to HEAD', (cwd) => git(cwd, ['checkout', '--', 'notes.txt'])],
  ])('finish refuses a lease whose undeclared dirty file was %s after the receipt, until its bytes are back', async (_label, change) => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      writeFileSync(join(cwd, 'notes.txt'), 'committed\n');
      git(cwd, ['add', '.']);
      git(cwd, ['commit', '-qm', 'notes']);
      writeFileSync(join(cwd, 'notes.txt'), 'user work\n');
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 1; // starting edit\n');
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], allow_dirty: true,
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
      change(cwd);
      expect(() => module.finishAdaptiveRun({ decision_id: decision.decision_id })).toThrow('baseline dirty bytes changed after verification receipt; restore them and finish again: notes.txt');
      expect(module.readAdaptiveRoutingEvents().filter((row) => row.type === 'adaptive_route_outcome')).toEqual([]);
      writeFileSync(join(cwd, 'notes.txt'), 'user work\n');
      expect(module.finishAdaptiveRun({ decision_id: decision.decision_id }).outcome.outcome).toBe('accepted');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('rejects an external symlink swap after verification even when bytes match', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    const outside = mkdtempSync(join(tmpdir(), 'xm-route-swap-'));
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
      writeFileSync(join(outside, 'value.mjs'), 'export const value = 2;\n');
      rmSync(join(cwd, 'src', 'value.mjs'));
      symlinkSync(join(outside, 'value.mjs'), join(cwd, 'src', 'value.mjs'));
      expect(() => module.finishAdaptiveRun({ decision_id: decision.decision_id })).toThrow('resolves outside cwd');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('automatically sums only actual cost events bound to the route decision', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const { appendCostEvent } = await import('../x-build/lib/x-build/cost-engine.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
      appendCostEvent({ type: 'task_complete', cost_source: 'actual', cost_usd: 0.02, routing_decision_id: decision.decision_id });
      appendCostEvent({ type: 'task_complete', cost_source: 'actual', cost_usd: 0.03, correlation_id: decision.decision_id });
      appendCostEvent({ type: 'task_complete', cost_source: 'actual', cost_usd: 99, routing_decision_id: 'another-decision' });
      appendCostEvent({ type: 'task_complete', cost_source: 'estimated', cost_usd: 99, routing_decision_id: decision.decision_id });
      const finished = module.finishAdaptiveRun({ decision_id: decision.decision_id });
      expect(finished.outcome.cost_usd).toBeCloseTo(0.05, 8);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('keeps manual compatibility records out of routing decisions', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const decision = module.decideAdaptiveRoute(eligible);
    module.recordAdaptiveDecision(decision);
    module.recordAdaptiveOutcome({
      decision_id: decision.decision_id, task_class: decision.task_class, selected_route: decision.route,
      outcome: 'failed', quality_passed: false, gates_run: [], duration_ms: 1, cost_usd: 0.01,
    });
    const next = module.decideAdaptiveRoute(eligible, module.readAdaptiveRoutingEvents());
    expect(next.telemetry.samples).toBe(0);
    expect(next.blockers).not.toContain('historical_quality_failure');
  });

  test('reports interrupted lease recovery and abandons only an unchanged baseline', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'], now_ms: 0,
      });
      const status = module.adaptiveRunStatus(decision.decision_id, 25 * 60 * 60 * 1000).runs[0];
      expect(status).toMatchObject({ status: 'started', stale: true, next_action: 'abandon_or_resume', changed_files: [] });
      const abandoned = module.abandonAdaptiveRun({ decision_id: decision.decision_id, now_ms: 100 });
      expect(abandoned.status).toBe('abandoned');
      expect(() => module.startAdaptiveRun({ decision_id: decision.decision_id, cwd })).toThrow('already has an execution lease');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('refuses to abandon an interrupted run with changed files', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.adaptiveRunStatus(decision.decision_id).runs[0].next_action).toBe('verify');
      expect(() => module.abandonAdaptiveRun({ decision_id: decision.decision_id })).toThrow('worktree differs');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('blocks new direct decisions while a failed verification is unresolved', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      module.startAdaptiveRun({
        decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'],
        gate_commands: ['test=node --check src/value.mjs', 'boundary=false'],
      });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(false);
      const next = module.decideAdaptiveRoute(eligible, module.readAdaptiveRoutingEvents());
      expect(next.route).toBe('planned');
      expect(next.blockers).toContain('unresolved_verification_failure');

      git(cwd, ['checkout', '--', 'src/value.mjs']);
      module.abandonAdaptiveRun({ decision_id: decision.decision_id });
      const after = module.decideAdaptiveRoute(eligible, module.readAdaptiveRoutingEvents());
      expect(after.blockers).toContain('historical_quality_failure');
      expect(after.blockers).not.toContain('unresolved_verification_failure');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  for (const { phase, verifyFallback, recorded } of [
    { phase: 'started', verifyFallback: false, recorded: false },
    { phase: 'verified', verifyFallback: true, recorded: false },
    { phase: 'started and already recorded', verifyFallback: false, recorded: true },
  ]) {
    test(`abandoning a ${phase} planned fallback leaves exactly one failed outcome for the direct attempt`, async () => {
      const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
      const cwd = fixtureRepo();
      try {
        const decision = module.decideAdaptiveRoute(eligible);
        module.recordAdaptiveDecision(decision);
        const id = { decision_id: decision.decision_id };
        module.startAdaptiveRun({
          ...id, cwd, expected_files: ['src/value.mjs'],
          gate_commands: ['test=! grep -q BAD src/value.mjs', 'boundary=true'],
        });
        writeFileSync(join(cwd, 'src', 'value.mjs'), 'BAD\n');
        expect(module.verifyAdaptiveRun(id).passed).toBe(false);
        git(cwd, ['checkout', '--', 'src/value.mjs']);
        module.startAdaptiveRun({ ...id, cwd, fallback: true });
        if (verifyFallback) {
          writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
          expect(module.verifyAdaptiveRun(id).passed).toBe(true);
          git(cwd, ['checkout', '--', 'src/value.mjs']);
        }
        if (recorded) {
          module.recordAdaptiveOutcome({
            ...id, task_class: decision.task_class, selected_route: 'direct', outcome: 'failed', quality_passed: false,
          });
        }
        expect(module.abandonAdaptiveRun(id).status).toBe('abandoned');

        const events = module.readAdaptiveRoutingEvents();
        const outcomes = events.filter((row) => row.type === 'adaptive_route_outcome' && row.decision_id === decision.decision_id);
        expect(outcomes).toHaveLength(1);
        expect(outcomes[0]).toMatchObject({ outcome: 'failed', quality_passed: false });
        expect(module.decideAdaptiveRoute(eligible, events).blockers).not.toContain('unresolved_verification_failure');
      } finally { rmSync(cwd, { recursive: true, force: true }); }
    });
  }
});

describe('adaptive route model confirmation', () => {
  const cli = join(import.meta.dir, '..', 'x-build', 'lib', 'x-build-cli.mjs');
  const config = {
    model_overrides: { planner: 'opus', executor: 'sonnet' },
    vendor_models: { codex: { opus: 'gpt-5.6-sol:xhigh', sonnet: 'gpt-5.6-terra:high' } },
  };
  const gates = ['test=node --check src/value.mjs', 'boundary=test -s src/value.mjs'];

  function runCli(args) {
    const result = Bun.spawnSync(['node', cli, 'route', ...args], {
      env: { ...process.env, X_BUILD_ROOT: root }, stdout: 'pipe', stderr: 'pipe',
    });
    return { exitCode: result.exitCode, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
  }

  test.each([
    ['claude', 'claude-opus-5-5', undefined, 'inline'],
    ['claude', 'anthropic.claude-opus-5-5', undefined, 'inline'],
    ['claude', 'claude-opus-4-5@20251101', undefined, 'inline'],
    ['claude', 'claude-opus-5-5[1m]', undefined, 'inline'],
    ['claude', 'claude-sonnet-5-5', undefined, 'agent'],
    ['claude', 'my-custom-model', undefined, 'agent'],
    ['claude', 'claude-opus-5-5', 'fable', 'agent'],
    ['claude', 'claude-sonnet-5-5', 'inherit', 'inline'],
    ['codex', 'gpt-5.6-sol:xhigh', undefined, 'inline'],
    ['codex', 'gpt-5.6-sol:high', undefined, 'agent'],
  ])('plans %s session %s with plan=%s as %s', async (host, sessionModel, plan, execution) => {
    const { resolveConfirmedModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const resolved = resolveConfirmedModelRoutes({ host, session_model: sessionModel, plan }, config);
    expect(resolved.model_routes.plan.execution).toBe(execution);
    expect(resolved.model_routes.execute.execution).toBe('agent');
  });

  test('applies per-run overrides without mutating the shared config', async () => {
    const { resolveConfirmedModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const resolved = resolveConfirmedModelRoutes({ host: 'claude', session_model: 'claude-opus-5-5', plan: 'fable', exec: 'opus' }, config);
    expect(resolved.model_routes.plan.model_by_vendor.claude).toBe('fable');
    expect(resolved.model_routes.execute.model_by_vendor.claude).toBe('opus');
    expect(config.model_overrides).toEqual({ planner: 'opus', executor: 'sonnet' });
  });

  test.each([
    [{ host: 'claude' }, '--session-model is required'],
    [{ session_model: 'claude-opus-5-5' }, '--host must be claude or codex'],
    [{ host: 'gemini', session_model: 'claude-opus-5-5' }, '--host must be claude or codex'],
    [{ host: 'claude', session_model: 'claude-opus-5-5', plan: 'opsu' }, '--plan must be haiku'],
    [{ host: 'claude', session_model: 'claude-opus-5-5', exec: 'codex:' }, '--exec must be haiku'],
    [{ host: 'codex', session_model: 'gpt-5.6-sol:xhigh', plan: 'fable' }, 'codex has no model for plan'],
  ])('rejects %o', async (input, message) => {
    const { resolveConfirmedModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    expect(() => resolveConfirmedModelRoutes(input, config)).toThrow(message);
  });

  test.each([
    ['gpt-5.6-sol:xhigh', 'inline'],
    ['gpt-5.6-sol:high', 'agent'],
  ])('accepts a codex pin on a codex host and plans session %s as %s', async (sessionModel, execution) => {
    const { resolveConfirmedModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const resolved = resolveConfirmedModelRoutes(
      { host: 'codex', session_model: sessionModel, plan: 'codex:gpt-5.6-sol:xhigh', exec: 'codex:gpt-5.6-terra:high' },
      config,
    );
    expect(resolved.model_routes.plan.model_by_vendor.codex).toBe('gpt-5.6-sol:xhigh');
    expect(resolved.model_routes.execute.model_by_vendor.codex).toBe('gpt-5.6-terra:high');
    expect(resolved.model_routes.plan.execution).toBe(execution);
  });

  test('rejects a pin for a vendor other than the host', async () => {
    const { resolveConfirmedModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    expect(() => resolveConfirmedModelRoutes({ host: 'claude', session_model: 'claude-opus-5-5', plan: 'codex:gpt-5.6-sol:xhigh' }, config))
      .toThrow('targets codex, but this run\'s host is claude');
  });

  test('rejects inherit under the economy profile instead of swapping it', async () => {
    const { resolveConfirmedModelRoutes } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    expect(() => resolveConfirmedModelRoutes(
      { host: 'claude', session_model: 'claude-opus-5-5', plan: 'inherit' },
      { ...config, model_profile: 'economy' },
    )).toThrow('inherit is not allowed under the economy profile');
  });

  test('requires one confirmation before a marked decision can start, and reports its source', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision, { model_confirmation_required: true });
      expect(() => module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], gate_commands: gates }))
        .toThrow(`model routes are not confirmed for ${decision.decision_id}`);
      expect(() => module.confirmAdaptiveModels({ decision_id: 'route-missing', host: 'claude', session_model: 'claude-opus-5-5', source: 'asked' }, config))
        .toThrow('decision_id must match exactly one recorded route decision');
      expect(() => module.confirmAdaptiveModels({ decision_id: decision.decision_id, host: 'claude', session_model: 'claude-opus-5-5', source: 'guess' }, config))
        .toThrow('--source must be asked, args, or default');
      const confirmed = module.confirmAdaptiveModels({ decision_id: decision.decision_id, host: 'claude', session_model: 'claude-opus-5-5', source: 'asked' }, config);
      expect(confirmed.model_routes.plan.execution).toBe('inline');
      expect(() => module.confirmAdaptiveModels({ decision_id: decision.decision_id, host: 'claude', session_model: 'claude-opus-5-5', source: 'asked' }, config))
        .toThrow('decision_id already has confirmed model routes');
      module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], gate_commands: gates, now_ms: 1000 });
      writeFileSync(join(cwd, 'src', 'value.mjs'), 'export const value = 2;\n');
      expect(module.verifyAdaptiveRun({ decision_id: decision.decision_id }).passed).toBe(true);
      const finished = module.finishAdaptiveRun({ decision_id: decision.decision_id, now_ms: 1200 });
      expect(finished.model_confirmation_source).toBe('asked');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('leaves unmarked decisions startable without a confirmation', async () => {
    const module = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const cwd = fixtureRepo();
    try {
      const decision = module.decideAdaptiveRoute(eligible);
      module.recordAdaptiveDecision(decision);
      const lease = module.startAdaptiveRun({ decision_id: decision.decision_id, cwd, expected_files: ['src/value.mjs'], gate_commands: gates });
      expect(lease.status).toBe('started');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test('CLI rejects a model flag given without a value instead of confirming the default', () => {
    const result = runCli(['models', '--host', 'claude', '--session-model', 'claude-opus-5-5', '--plan']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('--plan requires a model value');
  });

  test('CLI decide marks the decision and route models writes nothing', async () => {
    const { adaptiveRoutingPath, readAdaptiveRoutingEvents } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const models = runCli(['models', '--host', 'claude', '--session-model', 'claude-opus-5-5', '--plan', 'opus']);
    expect(models.exitCode).toBe(0);
    expect(JSON.parse(models.stdout).model_routes.plan.execution).toBe('inline');
    expect(existsSync(adaptiveRoutingPath())).toBe(false);
    const decide = runCli(['decide', '--kind', 'feature', '--scope', 'broad', '--shared', '--files', 'a.mjs', '--risk', 'medium', '--failure-modes', '1', '--gates', 'test']);
    expect(decide.exitCode).toBe(0);
    const decision = JSON.parse(decide.stdout);
    expect(decision.model_confirmation.required).toBe(true);
    expect(decision.model_confirmation.command).toContain(`route confirm --decision-id ${decision.decision_id}`);
    const recorded = readAdaptiveRoutingEvents().find((row) => row.decision_id === decision.decision_id);
    expect(recorded.model_confirmation_required).toBe(true);
  });

  const DECIDE = ['decide', '--kind', 'bugfix', '--scope', 'bounded', '--files', 'a.mjs,b.mjs', '--risk', 'low', '--failure-modes', '2', '--gates', 'test,boundary'];
  const RISK_FLAGS = ['public-contract', 'external-dependency', 'data-migration', 'security-sensitive', 'shared', 'shared-state'];

  test.each(RISK_FLAGS)('CLI decide reads --%s=true like the bare flag and =false like its absence', (flag) => {
    const route = (...extra) => JSON.parse(runCli([...DECIDE, '--independent=true', ...extra]).stdout).route;
    expect(route()).toBe('direct');
    expect(route(`--${flag}`)).toBe('planned');
    expect(route(`--${flag}=true`)).toBe('planned');
    expect(route(`--${flag}=false`)).toBe('direct');
  });

  test.each([
    [['--public-contract=yes'], '--public-contract accepts only true or false (got "yes")'],
    [['--security-sensitive='], '--security-sensitive accepts only true or false (got "")'],
    [['--shared', '--shared=false'], '--shared is given as both true and false'],
    [['--security'], 'unknown option: --security'],
    [['--public_contract=true'], 'unknown option: --public_contract'],
    [['--independent', 'false'], 'unexpected argument: "false"'],
    [['--class', '--security'], 'unknown option: --security'],
  ])('CLI decide refuses %j and records no decision', async (extra, message) => {
    const { adaptiveRoutingPath } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const result = runCli([...DECIDE, '--independent', ...extra]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`❌ ${message}`);
    expect(existsSync(adaptiveRoutingPath())).toBe(false);
  });

  test('CLI confirm and models refuse a misspelled model option instead of using the default', async () => {
    const { readAdaptiveRoutingEvents } = await import('../x-build/lib/x-build/adaptive-routing.mjs');
    const { decision_id: id } = JSON.parse(runCli([...DECIDE, '--independent']).stdout);
    const host = ['--host', 'claude', '--session-model', 'unknown'];
    for (const args of [['confirm', '--decision-id', id, ...host, '--exce', 'haiku', '--source', 'args'], ['models', ...host, '--exce', 'haiku']]) {
      const result = runCli(args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('unknown option: --exce');
    }
    expect(readAdaptiveRoutingEvents()).toHaveLength(1);
  });

  test.each(['decide', 'confirm', 'models'])('CLI %s accepts every option that its help names', (verb) => {
    const options = new Set(runCli([verb, '--help']).stdout.match(/--[a-z][a-z-]*/g));
    expect(options.size).toBeGreaterThan(3);
    for (const option of [...options, '--json']) {
      expect(runCli([verb, option]).stderr).not.toContain('unknown option');
    }
  });
});
