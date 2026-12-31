import { describe, test, expect, setDefaultTimeout } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveTaskChecks, taskCheckFingerprint } from '../x-build/lib/x-build/build-policy.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, '..', 'x-build', 'lib', 'x-build-cli.mjs');

// Some tests run the CLI about 24 times in a row, so a loaded machine needs minutes.
setDefaultTimeout(120_000);

// X_BUILD_ROOT wins over XM_ROOT in core.mjs's ROOT resolution, and sibling test
// files (core-unit, cost-engine) set it at module scope — under bun's shared
// process that value leaks into our children and points them at a foreign root,
// so every spawned CLI must clear it explicitly.
function childEnv(cwd, env) {
  return { ...process.env, XKIT_SERVER: undefined, X_BUILD_ROOT: undefined, XM_ROOT: join(cwd, '.xm'), ...env };
}

function run(cwd, args, env = {}) {
  const out = spawnSync('node', [CLI, ...args], {
    cwd, encoding: 'utf8', timeout: 10000,
    env: childEnv(cwd, env),
  });
  return { stdout: out.stdout || '', stderr: out.stderr || '', code: out.status ?? 1 };
}

function runAsync(cwd, args, env = {}) {
  return new Promise((done) => {
    const child = spawn('node', [CLI, ...args], {
      cwd,
      env: childEnv(cwd, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => done({ stdout, stderr, code: code ?? 1 }));
  });
}

function git(cwd, args) {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr || `git ${args.join(' ')} failed`);
}

function setup(cwd) {
  git(cwd, ['init', '-q']);
  git(cwd, ['config', 'user.email', 'xm-test@example.com']);
  git(cwd, ['config', 'user.name', 'xm test']);
  writeFileSync(join(cwd, '.baseline'), 'baseline\n');
  git(cwd, ['add', '.baseline']);
  git(cwd, ['commit', '-qm', 'baseline']);
  run(cwd, ['init', 'demo']);
  return join(cwd, '.xm', 'build', 'projects', 'demo');
}

describe('x-build init git exclude', () => {
  test('uses the shared git exclude from a linked worktree', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-linked-init-'));
    const linked = join(tmpdir(), `xb-linked-init-wt-${process.pid}-${Date.now()}`);
    try {
      git(tmp, ['init', '-q']);
      git(tmp, ['config', 'user.email', 'xm-test@example.com']);
      git(tmp, ['config', 'user.name', 'xm test']);
      writeFileSync(join(tmp, '.baseline'), 'baseline\n');
      git(tmp, ['add', '.baseline']);
      git(tmp, ['commit', '-qm', 'baseline']);
      git(tmp, ['worktree', 'add', '-b', 'linked-init', linked, 'HEAD']);

      const initialized = run(linked, ['init', 'demo']);
      expect(initialized.code, initialized.stderr + initialized.stdout).toBe(0);
      const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: linked, encoding: 'utf8' }).stdout.trim();
      expect(readFileSync(join(resolve(common), 'info', 'exclude'), 'utf8')).toContain('.xm/cache/');
    } finally {
      spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: tmp });
      rmSync(linked, { recursive: true, force: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

function prepareRunnableTask(cwd) {
  const project = setup(cwd);
  run(cwd, ['phase', 'set', 'plan']);
  run(cwd, ['legacy-plan', 'Add a settings export command']);
  run(cwd, ['tasks', 'add', 'Implement export', '--done-criteria', 'works']);
  const planDir = join(project, 'phases', '02-plan');
  writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nExport settings\n');
  run(cwd, ['steps', 'compute']);
  run(cwd, ['plan-check']);
  run(cwd, ['gate', 'pass', 'approved']);
  expect(run(cwd, ['run', '--json']).code).toBe(0);
  return project;
}

function projectTasksPath(project) {
  return join(project, 'phases', '02-plan', 'tasks.json');
}

describe('plan entry and conditional interview', () => {
  test('plan and build accept --json as transport metadata without appending it to the goal', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      setup(tmp);
      const goal = 'Add a settings export command';
      const plan = JSON.parse(run(tmp, ['legacy-plan', '--project', 'demo', goal, '--json']).stdout);
      expect(plan.goal).toBe(goal);
      const build = JSON.parse(run(tmp, ['build', '--project', 'demo', goal, '--json']).stdout);
      expect(build.goal).toBe(goal);
      expect(build.goal).not.toContain('--json');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('steps compute ignores trailing --json instead of treating it as a project', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      const project = setup(tmp);
      run(tmp, ['tasks', 'add', 'Implement export', '--done-criteria', 'works']);
      const result = run(tmp, ['steps', 'compute', '--project', 'demo', '--json']);
      expect(result.code).toBe(0);
      expect(readFileSync(join(project, 'phases', '02-plan', 'steps.json'), 'utf8')).toContain('t1');
      expect(existsSync(join(tmp, '.xm', 'build', 'projects', '-json'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
  test('plan is plan-only, build continues after approval, interview asks at most three questions', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      setup(tmp);
      const plan = JSON.parse(run(tmp, ['legacy-plan', 'Add a settings export command']).stdout);
      expect(plan.requested_action).toBe('plan_only');
      expect(plan.stop_after).toBe('plan_bundle');
      expect(plan.intent_check.readiness).toBe('ready');

      const build = JSON.parse(run(tmp, ['build', '--project', 'demo', 'Add a settings export command']).stdout);
      expect(build.requested_action).toBe('build');
      expect(build.stop_after).toBe('execute_complete');

      const interview = JSON.parse(run(tmp, ['legacy-plan', '--project', 'demo', '--interview', 'Improve it']).stdout);
      expect(interview.intent_check.readiness).toBe('clarify');
      expect(interview.intent_check.questions.length).toBeLessThanOrEqual(3);
      expect(interview.executable).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a new explicit goal cannot silently overwrite an unrelated active plan', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      setup(tmp);
      run(tmp, ['legacy-plan', 'Add a settings export command']);
      const second = run(tmp, ['legacy-plan', 'Replace authentication system']);
      const out = JSON.parse(second.stdout);
      expect(second.code).toBe(2);
      expect(out.action).toBe('select-project');
      expect(out.reason).toBe('explicit_goal_does_not_match_active_project');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('content-bound approval and shared review groups', () => {
  test('task-check claims running evidence once and completion is atomic under contention', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-race-'));
    try {
      const project = prepareRunnableTask(tmp);
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({
        scripts: { test: 'node -e "setTimeout(() => {}, 350)"', lint: 'node -e "setTimeout(() => {}, 350)"' },
      }));

      const firstCheck = runAsync(tmp, ['task-check', 't1', '--json']);
      let running = false;
      for (let attempt = 0; attempt < 40 && !running; attempt++) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
        const tasks = JSON.parse(readFileSync(projectTasksPath(project))).tasks;
        running = tasks[0].task_check?.state === 'running';
      }
      expect(running).toBe(true);

      const duplicate = await runAsync(tmp, ['task-check', 't1', '--json']);
      expect(duplicate.code).toBe(2);
      expect(JSON.parse(duplicate.stdout).error).toBe('task_check_in_progress');
      expect((await firstCheck).code).toBe(0);

      const tasksPath = projectTasksPath(project);
      const taskData = JSON.parse(readFileSync(tasksPath));
      taskData.tasks.push({
        ...taskData.tasks[0], id: 't2', name: 'Second task', status: 'running',
        task_check: undefined, created_at: new Date().toISOString(),
      });
      writeFileSync(tasksPath, JSON.stringify(taskData, null, 2));
      const reusedCheck = await runAsync(tmp, ['task-check', 't2', '--json']);
      expect(reusedCheck.code).toBe(0);
      const reusedEvidence = JSON.parse(reusedCheck.stdout);
      expect(reusedEvidence.reused).toBe(true);
      expect(reusedEvidence.reused_from_task).toBe('t1');

      const [firstComplete, secondComplete] = await Promise.all([
        runAsync(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']),
        runAsync(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']),
      ]);
      expect(firstComplete.code).toBe(0);
      expect(secondComplete.code).toBe(0);
      expect([firstComplete.stdout, secondComplete.stdout].join('')).toContain('already completed');
      expect(JSON.parse(readFileSync(projectTasksPath(project))).tasks[0].status).toBe('completed');
      const metrics = readFileSync(join(tmp, '.xm', 'build', 'metrics', 'sessions.jsonl'), 'utf8')
        .trim().split('\n').map((line) => JSON.parse(line));
      expect(metrics.filter((event) => event.type === 'task_complete' && event.taskId === 't1')).toHaveLength(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  // cmdRun's status writes must go through the tasks.json lock. Before this
  // guard it wrote its full-file snapshot lockless, so a completion/task_check
  // a parallel agent committed under the lock between run's read and write was
  // silently reverted. A held (non-stale) lock therefore has to fail the run
  // loudly and leave task statuses untouched.
  test('run refuses to flip task statuses while another writer holds the tasks.json lock', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-lock-'));
    try {
      const project = setup(tmp);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Add a settings export command']);
      run(tmp, ['tasks', 'add', 'Implement export', '--done-criteria', 'works']);
      writeFileSync(join(project, 'phases', '02-plan', 'PRD.md'), '# PRD\n\n## 1. Goal\nExport settings\n');
      run(tmp, ['steps', 'compute']);
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);

      const tasksPath = projectTasksPath(project);
      writeFileSync(tasksPath + '.lock', String(process.pid)); // live writer: fresh mtime, not stale-reclaimable
      try {
        const r = run(tmp, ['run', '--json']);
        expect(r.code).not.toBe(0);
        expect(r.stderr).toContain('lock contention');
        const t1 = JSON.parse(readFileSync(tasksPath)).tasks[0];
        expect(t1.status).toBe('pending');
        expect(t1.started_at).toBeUndefined();
      } finally {
        rmSync(tasksPath + '.lock', { force: true });
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('completion reports missing, running, and stale task-check evidence separately', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-evidence-'));
    try {
      const project = prepareRunnableTask(tmp);
      const missing = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain('missing task-check evidence');

      const tasksPath = projectTasksPath(project);
      const data = JSON.parse(readFileSync(tasksPath));
      data.tasks[0].task_check = { state: 'running', cwd: tmp, started_at: new Date().toISOString() };
      writeFileSync(tasksPath, JSON.stringify(data, null, 2));
      const running = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(running.code).toBe(2);
      expect(running.stderr).toContain('task checks still running');

      expect(run(tmp, ['task-check', 't1', '--json']).code).toBe(2);
      data.tasks[0].task_check = {
        state: 'passed', passed: true, cwd: join(tmp, 'wrong-cwd'),
        contract_hash: 'wrong', worktree_fingerprint: 'wrong', checked_at: new Date().toISOString(),
      };
      writeFileSync(tasksPath, JSON.stringify(data, null, 2));
      const stale = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(stale.code).toBe(2);
      expect(stale.stderr).toContain('stale task-check evidence');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('running evidence lease covers every sequential task-check command', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-running-lease-'));
    try {
      const project = prepareRunnableTask(tmp);
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'echo test', lint: 'echo lint' } }));
      const tasksPath = projectTasksPath(project);
      const data = JSON.parse(readFileSync(tasksPath));
      data.tasks = [{ id: 't1', status: 'running', task_check: {
        state: 'running', cwd: tmp, started_at: new Date(Date.now() - 1500).toISOString(),
      } }];
      writeFileSync(tasksPath, JSON.stringify(data, null, 2));
      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({ build: {
        task_checks: ['test', 'lint'], check_timeout_ms: 1000,
      } }));

      const stillRunning = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(stillRunning.code).toBe(2);
      expect(stillRunning.stderr).toContain('task checks still running');

      const expired = JSON.parse(readFileSync(tasksPath));
      expired.tasks[0].task_check.started_at = new Date(Date.now() - 8000).toISOString();
      writeFileSync(tasksPath, JSON.stringify(expired, null, 2));
      const stale = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(stale.code).toBe(2);
      expect(stale.stderr).toContain('stale task-check evidence');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('untracked task-check fingerprint streams content through git and changes with the blob', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      setup(tmp);
      const large = join(tmp, 'large-untracked.bin');
      writeFileSync(large, Buffer.alloc(2 * 1024 * 1024, 0x61));
      const first = taskCheckFingerprint(tmp, { task_checks: [] });
      writeFileSync(large, Buffer.alloc(2 * 1024 * 1024, 0x62));
      const second = taskCheckFingerprint(tmp, { task_checks: [] });
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      expect(second).not.toBe(first);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('common task checks resolve in non-Node task working directories too', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      writeFileSync(join(tmp, 'Cargo.toml'), '[package]\nname="demo"\nversion="0.1.0"\n');
      expect(resolveTaskChecks(tmp, { task_checks: ['test', 'lint'] })).toEqual([
        { name: 'test', command: 'cargo test' },
        { name: 'lint', command: 'cargo clippy' },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('task-check suppresses live-provider credentials unless explicitly opted in', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-offline-'));
    try {
      setup(tmp);
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({
        scripts: { test: 'node -e "process.exit(process.env.GROQ_API_KEY ? 9 : 0)"' },
      }));
      run(tmp, ['tasks', 'add', 'Offline check']);

      const offline = run(tmp, ['task-check', 't1', '--json'], { GROQ_API_KEY: 'live-secret' });
      expect(offline.code).toBe(0);
      const evidence = JSON.parse(offline.stdout);
      expect(evidence.passed).toBe(true);
      expect(evidence.network_policy.allow_live_provider_checks).toBe(false);
      expect(evidence.network_policy.suppressed_env).toContain('GROQ_API_KEY');

      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({
        build: { allow_live_provider_checks: true },
      }, null, 2));
      const optedIn = run(tmp, ['task-check', 't1', '--json'], { GROQ_API_KEY: 'live-secret' });
      expect(optedIn.code).toBe(2);
      expect(JSON.parse(optedIn.stdout).network_policy.allow_live_provider_checks).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('changing tasks after approval invalidates the plan hash', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      const project = setup(tmp);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Add a settings export command']);
      for (const name of ['Create export model', 'Implement export command', 'Document export flow']) {
        run(tmp, ['tasks', 'add', name, '--done-criteria', `${name} works`]);
      }
      const dir = join(project, 'phases', '02-plan');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'PRD.md'), '# PRD\n\n## 1. Goal\nExport settings\n');
      run(tmp, ['steps', 'compute']);
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      run(tmp, ['tasks', 'update', 't1', '--desc', 'changed after approval']);
      const next = run(tmp, ['phase', 'next']);
      expect(next.code).toBe(2);
      expect(next.stdout).toContain('Plan changed after approval');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('phase set cannot bypass approval and plan-only resumes only through run', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      const project = setup(tmp);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Add a settings export command']);
      run(tmp, ['tasks', 'add', 'Implement export', '--done-criteria', 'works']);
      const planDir = join(project, 'phases', '02-plan');
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nExport settings\n');
      run(tmp, ['steps', 'compute']);
      run(tmp, ['plan-check']);

      const bypass = run(tmp, ['phase', 'set', 'execute']);
      expect(bypass.code).toBe(2);
      expect(bypass.stderr).toContain('plan_not_approved');
      const forcedBypass = run(tmp, ['phase', 'set', 'execute', '--force']);
      expect(forcedBypass.code).toBe(2);
      expect(forcedBypass.stderr).toContain('plan_not_approved');

      run(tmp, ['gate', 'pass', 'approved']);
      const stopped = run(tmp, ['phase', 'next']);
      expect(stopped.stdout).toContain('Plan-only mode stops before Execute');
      const manifest = JSON.parse(readFileSync(join(project, 'manifest.json')));
      expect(manifest.current_phase).toBe('02-plan');

      const resumed = run(tmp, ['run', '--json']);
      expect(resumed.code).toBe(0);
      expect(JSON.parse(resumed.stdout).tasks[0].task_id).toBe('t1');
      const advanced = JSON.parse(readFileSync(join(project, 'manifest.json')));
      expect(advanced.current_phase).toBe('03-execute');

      const unchecked = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(unchecked.code).toBe(2);
      expect(unchecked.stderr).toContain('no current passing task-check evidence');
      expect(JSON.parse(run(tmp, ['task-check', 't1', '--json']).stdout).passed).toBe(true);
      writeFileSync(join(tmp, '.baseline'), 'committed after checks\n');
      git(tmp, ['add', '.baseline']);
      git(tmp, ['commit', '-qm', 'move checked head']);
      const movedHead = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(movedHead.code).toBe(2);
      expect(movedHead.stderr).toContain('no current passing task-check evidence');
      expect(JSON.parse(run(tmp, ['task-check', 't1', '--json']).stdout).passed).toBe(true);
      writeFileSync(join(tmp, '.baseline'), 'dirty after checks\n');
      const staleCheck = run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      expect(staleCheck.code).toBe(2);
      expect(staleCheck.stderr).toContain('no current passing task-check evidence');
      writeFileSync(join(tmp, '.baseline'), 'committed after checks\n');
      expect(run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']).code).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('normal execution stops once at the completed group and exposes common task checks', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-'));
    try {
      const project = setup(tmp);
      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({ build: { review_mode: 'auto' } }, null, 2));
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok', lint: 'echo ok' } }));
      git(tmp, ['add', 'package.json']);
      git(tmp, ['commit', '-qm', 'add package']);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Implement feature']);
      run(tmp, ['tasks', 'add', 'Implement feature', '--done-criteria', 'works']);
      run(tmp, ['steps', 'compute']);
      const planDir = join(project, 'phases', '02-plan');
      mkdirSync(planDir, { recursive: true });
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nFeature\n');
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      const dispatched = JSON.parse(run(tmp, ['run', '--json']).stdout);
      expect(dispatched.review_group).toBe('build');
      expect(dispatched.tasks[0].task_checks.map((c) => c.name)).toEqual(['test', 'lint']);
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);

      const blocked = JSON.parse(run(tmp, ['run', '--json']).stdout);
      expect(blocked.status).toBe('review_required');
      expect(blocked.next_action).toBe('review-group build');
      const routed = JSON.parse(run(tmp, ['next', '--json']).stdout);
      expect(routed.action).toBe('review-group');
      expect(routed.args).toEqual(['build']);

      writeFileSync(join(tmp, 'untracked-feature.js'), 'export const value = 1;\n');
      const dirtyReview = JSON.parse(run(tmp, ['review-group', 'build', '--json']).stdout);
      expect(dirtyReview.ok).toBe(false);
      expect(dirtyReview.error).toContain('untracked_files_present');
      rmSync(join(tmp, 'untracked-feature.js'), { force: true });

      const reviewed = run(tmp, ['review-group', 'build', '--json']);
      expect(JSON.parse(reviewed.stdout).ok).toBe(true);
      const state = JSON.parse(readFileSync(join(project, 'phases', '03-execute', 'review-groups.json')));
      expect(state.groups.build.status).toBe('passed');

      run(tmp, ['tasks', 'reopen', 't1', '--reason', 'follow-up fix']);
      const reopened = JSON.parse(run(tmp, ['run', '--json']).stdout);
      expect(reopened.tasks[0].task_id).toBe('t1');
      expect(reopened.review_group).toBe('build');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('manual review mode exposes an optional review without blocking Execute completion', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-manual-'));
    try {
      const project = setup(tmp);
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok', lint: 'echo ok' } }));
      git(tmp, ['add', 'package.json']);
      git(tmp, ['commit', '-qm', 'add package']);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Implement feature']);
      run(tmp, ['tasks', 'add', 'Implement feature', '--done-criteria', 'works']);
      run(tmp, ['steps', 'compute']);
      const planDir = join(project, 'phases', '02-plan');
      mkdirSync(planDir, { recursive: true });
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nFeature\n');
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      const dispatched = JSON.parse(run(tmp, ['run', '--json']).stdout);
      expect(dispatched.tasks[0].task_id).toBe('t1');
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);

      const status = JSON.parse(run(tmp, ['run-status', '--json']).stdout);
      expect(status.review_required).toBe(false);
      expect(status.review_available).toBe(true);
      expect(status.review_command).toBe('review-group build');
      expect(status.next_action).toBe('group-check build');
      const preCheckRoute = JSON.parse(run(tmp, ['next', '--json']).stdout);
      expect(preCheckRoute.action).toBe('group-check');
      expect(preCheckRoute.args).toEqual(['build']);
      const preCheckPhase = run(tmp, ['phase', 'next']);
      expect(preCheckPhase.code).toBe(2);
      expect(preCheckPhase.stdout).toContain('x-build group-check build');
      const staleLock = join(project, 'phases', '03-execute', '.group-build.quality.lock');
      mkdirSync(staleLock, { recursive: true });
      const old = new Date(Date.now() - 10_000);
      utimesSync(staleLock, old, old);
      const checked = run(tmp, ['group-check', 'build', '--json']);
      expect(JSON.parse(checked.stdout).ok).toBe(true);
      expect(existsSync(staleLock)).toBe(false);
      const afterCheck = JSON.parse(run(tmp, ['run-status', '--json']).stdout);
      expect(afterCheck.next_action).toBe('phase next');
      const routed = JSON.parse(run(tmp, ['next', '--json']).stdout);
      expect(routed.action).toBe('phase');
      expect(routed.args).toEqual(['next']);
      expect(run(tmp, ['phase', 'next']).code).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('solo depth (default) issues a pending spec, voids it on git drift, then records the verdict', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-solo-'));
    try {
      const project = setup(tmp);
      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({ build: { review_mode: 'auto' } }, null, 2));
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok', lint: 'echo ok' } }));
      git(tmp, ['add', 'package.json']);
      git(tmp, ['commit', '-qm', 'add package']);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Implement feature']);
      run(tmp, ['tasks', 'add', 'Implement feature', '--done-criteria', 'works']);
      run(tmp, ['steps', 'compute']);
      const planDir = join(project, 'phases', '02-plan');
      mkdirSync(planDir, { recursive: true });
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nFeature\n');
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      run(tmp, ['run', '--json']);
      // real work AFTER the baseline bind → non-empty group patch
      writeFileSync(join(tmp, 'feature.js'), 'export const value = 1;\n');
      git(tmp, ['add', 'feature.js']);
      git(tmp, ['commit', '-qm', 'feature']);
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);

      const pending = JSON.parse(run(tmp, ['review-group', 'build', '--json']).stdout);
      expect(pending.pending).toBe('solo');
      expect(pending.solo.model).toBeTruthy();
      expect(readFileSync(pending.solo.patch, 'utf8')).toContain('feature.js');

      // git moved under the pending review → verdict is void, fail-closed
      writeFileSync(join(tmp, 'drift.js'), 'export const drift = 1;\n');
      git(tmp, ['add', 'drift.js']);
      git(tmp, ['commit', '-qm', 'drift']);
      const voided = JSON.parse(run(tmp, ['review-group', 'build', '--verdict', 'pass', '--json']).stdout);
      expect(voided.ok).toBe(false);
      expect(voided.error).toBe('git_target_changed_during_review');

      // re-issue against the new target, then record the verdict
      const again = JSON.parse(run(tmp, ['review-group', 'build', '--json']).stdout);
      expect(again.pending).toBe('solo');
      expect(run(tmp, ['task-check', 't1']).code).toBe(0);
      const verdict = JSON.parse(run(tmp, ['review-group', 'build', '--verdict', 'pass', '--notes', 'lgtm', '--json']).stdout);
      expect(verdict.ok).toBe(true);
      expect(verdict.checks.reused_task_checks).toBe(true);
      const state = JSON.parse(readFileSync(join(project, 'phases', '03-execute', 'review-groups.json')));
      expect(state.groups.build.status).toBe('passed');
      expect(state.groups.build.decision).toBe('solo-pass');
      expect(state.groups.build.reviewer_model).toBeTruthy();
      expect(state.groups.build.group_quality.reused_task_checks).toBe(true);

      // Reopening without changing the reviewed target keeps both the solo pass
      // and exact-snapshot checks valid. It must not create another review loop.
      run(tmp, ['tasks', 'reopen', 't1', '--reason', 'metadata-only follow-up']);
      run(tmp, ['run', '--json']);
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);
      const resumed = JSON.parse(run(tmp, ['run-status', '--json']).stdout);
      expect(resumed.review_required).toBe(false);
      expect(resumed.next_action).toBe('phase next');
      expect(run(tmp, ['phase', 'next']).code).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('checks-only depth passes the group on group checks without any LLM review', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-checks-'));
    try {
      const project = setup(tmp);
      const serialCommand = 'node -e "const fs=require(\'node:fs\');const p=\'.xm/group-quality-count\';const n=Number(fs.existsSync(p)?fs.readFileSync(p,\'utf8\'):0)+1;fs.writeFileSync(p,String(n))"';
      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({ build: {
        review_mode: 'auto', review_depth: 'checks-only',
        task_checks: ['git diff --check'], group_checks: [serialCommand],
        serial_quality_command: serialCommand,
      } }, null, 2));
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok', lint: 'echo ok' } }));
      git(tmp, ['add', 'package.json']);
      git(tmp, ['commit', '-qm', 'add package']);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Implement feature']);
      run(tmp, ['tasks', 'add', 'Implement feature', '--done-criteria', 'works']);
      run(tmp, ['steps', 'compute']);
      const planDir = join(project, 'phases', '02-plan');
      mkdirSync(planDir, { recursive: true });
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nFeature\n');
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      run(tmp, ['run', '--json']);
      writeFileSync(join(tmp, 'feature.js'), 'export const value = 1;\n');
      git(tmp, ['add', 'feature.js']);
      git(tmp, ['commit', '-qm', 'feature']);
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);

      const reviewed = JSON.parse(run(tmp, ['review-group', 'build', '--json']).stdout);
      expect(reviewed.ok).toBe(true);
      expect(reviewed.depth).toBe('checks-only');
      const state = JSON.parse(readFileSync(join(project, 'phases', '03-execute', 'review-groups.json')));
      expect(state.groups.build.status).toBe('passed');
      expect(state.groups.build.decision).toBe('checks-only-pass');
      expect(state.groups.build.group_quality?.passed).toBe(true);
      expect(state.groups.build.group_quality?.serial_quality?.reused_from).toBe('group:build');
      expect(readFileSync(join(tmp, '.xm', 'group-quality-count'), 'utf8')).toBe('1');
      expect(run(tmp, ['phase', 'next']).code).toBe(0);
      // A broken older Verify artifact must not shadow the newer exact group
      // evidence and force the same serial command to run again.
      writeFileSync(join(project, 'phases', '04-verify', 'quality-results.json'), '{not-json');
      expect(run(tmp, ['quality']).code).toBe(0);
      expect(readFileSync(join(tmp, '.xm', 'group-quality-count'), 'utf8')).toBe('1');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a reviewed group whose workspace moved afterwards cannot advance Execute', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-stale-quality-'));
    try {
      const project = setup(tmp);
      // Default review_mode is 'manual', so `review_required` is always false and
      // phase.mjs gates on all_passed ALONE. That makes group_quality freshness
      // the only thing standing between a reopened task and an unreviewed
      // Execute exit — the fail-open this test pins down.
      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({ build: {
        review_depth: 'checks-only', task_checks: ['git diff --check'], group_checks: ['git diff --check'],
      } }, null, 2));
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok', lint: 'echo ok' } }));
      git(tmp, ['add', 'package.json']);
      git(tmp, ['commit', '-qm', 'add package']);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Implement feature']);
      run(tmp, ['tasks', 'add', 'Implement feature', '--done-criteria', 'works']);
      run(tmp, ['steps', 'compute']);
      const planDir = join(project, 'phases', '02-plan');
      mkdirSync(planDir, { recursive: true });
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nFeature\n');
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      run(tmp, ['run', '--json']);
      writeFileSync(join(tmp, 'feature.js'), 'export const value = 1;\n');
      git(tmp, ['add', 'feature.js']);
      git(tmp, ['commit', '-qm', 'feature']);
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);

      const reviewed = JSON.parse(run(tmp, ['review-group', 'build', '--json']).stdout);
      expect(reviewed.ok).toBe(true);
      const passedState = JSON.parse(readFileSync(join(project, 'phases', '03-execute', 'review-groups.json')));
      expect(passedState.groups.build.status).toBe('passed');
      expect(passedState.groups.build.group_quality?.passed).toBe(true);
      const reviewedFingerprint = passedState.groups.build.group_quality.fingerprint;

      // Reopen, then ship a REAL change — the reviewed snapshot is now history.
      run(tmp, ['tasks', 'reopen', 't1', '--reason', 'follow-up fix']);
      run(tmp, ['run', '--json']);
      writeFileSync(join(tmp, 'feature.js'), 'export const value = 2; // unreviewed\n');
      git(tmp, ['add', 'feature.js']);
      git(tmp, ['commit', '-qm', 'unreviewed change']);
      run(tmp, ['task-check', 't1']);
      run(tmp, ['tasks', 'update', 't1', '--status', 'completed', '--no-commit']);

      // review-groups.json still carries the OLD passing evidence verbatim:
      // reopen never rewrites it. That is exactly what used to satisfy the gate.
      const afterState = JSON.parse(readFileSync(join(project, 'phases', '03-execute', 'review-groups.json')));
      expect(afterState.groups.build.group_quality.passed).toBe(true);
      expect(afterState.groups.build.group_quality.fingerprint).toBe(reviewedFingerprint);

      const status = JSON.parse(run(tmp, ['run-status', '--json']).stdout);
      expect(status.next_action).not.toBe('phase next');

      const blocked = run(tmp, ['phase', 'next']);
      expect(blocked.code).toBe(2);
      expect(blocked.stdout).toContain('Execute review is incomplete');
      // Blocking without naming the escape is a dead end — route the command.
      expect(blocked.stdout).toContain('x-build group-check build');
      const stale = JSON.parse(run(tmp, ['run-status', '--json']).stdout);
      expect(stale.review_groups?.find((g) => g.id === 'build')?.group_quality_stale).toBe(true);
      expect(stale.review_groups?.find((g) => g.id === 'build')?.group_quality_stale_reason).toBe('group_quality_workspace_changed');

      // Re-running the group checks against the current workspace clears it.
      expect(JSON.parse(run(tmp, ['group-check', 'build', '--json']).stdout).ok).toBe(true);
      const refreshed = JSON.parse(readFileSync(join(project, 'phases', '03-execute', 'review-groups.json')));
      expect(refreshed.groups.build.group_quality.fingerprint).not.toBe(reviewedFingerprint);
      expect(run(tmp, ['phase', 'next']).code).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('review group dispatch fails closed when git baseline is unavailable', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-lifecycle-no-git-'));
    try {
      const project = join(tmp, '.xm', 'build', 'projects', 'demo');
      run(tmp, ['init', 'demo']);
      run(tmp, ['phase', 'set', 'plan']);
      run(tmp, ['legacy-plan', 'Implement feature']);
      run(tmp, ['tasks', 'add', 'Implement feature', '--done-criteria', 'works']);
      run(tmp, ['steps', 'compute']);
      const planDir = join(project, 'phases', '02-plan');
      mkdirSync(planDir, { recursive: true });
      writeFileSync(join(planDir, 'PRD.md'), '# PRD\n\n## 1. Goal\nFeature\n');
      run(tmp, ['plan-check']);
      run(tmp, ['gate', 'pass', 'approved']);
      const dispatched = JSON.parse(run(tmp, ['run', '--json']).stdout);
      expect(dispatched.status).toBe('blocked');
      expect(dispatched.blocked_reason).toBe('git_baseline_unavailable');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('status multi-active warning', () => {
  function closeProject(cwd, name) {
    const path = join(cwd, '.xm', 'build', 'projects', name, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.current_phase = '05-close';
    writeFileSync(path, JSON.stringify(manifest, null, 2));
  }

  function multiActiveWarning(stderr) {
    return stderr.split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).find((entry) => entry?.warning === 'multi_active') || null;
  }

  test('closed projects do not count as active', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-status-active-'));
    try {
      for (const name of ['open-a', 'closed-b', 'closed-c']) run(tmp, ['init', name]);
      closeProject(tmp, 'closed-b');
      closeProject(tmp, 'closed-c');

      const status = run(tmp, ['status', '--json']);
      expect(status.code).toBe(0);
      expect(multiActiveWarning(status.stderr)).toBeNull();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('archived projects do not count as active and do not win default selection', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-status-active-'));
    try {
      for (const name of ['old-a', 'current-b']) run(tmp, ['init', name]);
      const archive = run(tmp, ['archive', 'old-a']);
      expect(archive.code).toBe(0);
      expect(archive.stdout).toContain('archived');

      const status = run(tmp, ['status', '--json']);
      expect(status.code).toBe(0);
      expect(multiActiveWarning(status.stderr)).toBeNull();
      expect(JSON.parse(status.stdout).name ?? JSON.parse(status.stdout).project).toBe('current-b');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('warning lists only non-closed projects', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-status-active-'));
    try {
      for (const name of ['open-a', 'closed-b', 'open-d']) run(tmp, ['init', name]);
      closeProject(tmp, 'closed-b');

      const status = run(tmp, ['status', '--json']);
      expect(status.code).toBe(0);
      const warning = multiActiveWarning(status.stderr);
      expect(warning).not.toBeNull();
      expect([...warning.active].sort()).toEqual(['open-a', 'open-d']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('status hint, stale running, metrics', () => {
  function executeWithTasks(tmp, { status, startedAt }) {
    const project = setup(tmp);
    run(tmp, ['phase', 'set', 'plan']);
    run(tmp, ['tasks', 'add', 'Implement export', '--done-criteria', 'works']);
    run(tmp, ['steps', 'compute']);
    // Jump straight to Execute: `phase set` honours the Plan exit gate, which is
    // not what these tests exercise.
    const manifestFile = join(project, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    manifest.current_phase = '03-execute';
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
    const path = projectTasksPath(project);
    const data = JSON.parse(readFileSync(path, 'utf8'));
    for (const t of data.tasks) {
      t.status = status;
      if (startedAt) t.started_at = startedAt;
      if (status === 'completed') t.completed_at = new Date().toISOString();
    }
    writeFileSync(path, JSON.stringify(data, null, 2));
    return project;
  }

  test('status 💡 Next and next agree when every Execute task is completed', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-next-'));
    try {
      executeWithTasks(tmp, { status: 'completed' });
      const status = run(tmp, ['status']);
      const next = run(tmp, ['next']);
      expect(status.code).toBe(0);
      expect(status.stdout).toContain('x-build phase next');
      expect(status.stdout).not.toMatch(/Next: .*x-build run\b/);
      expect(next.stdout).toContain('x-build phase next');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a RUNNING task with no live worktree past the stale window is flagged in run-status and status', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-stale-'));
    try {
      executeWithTasks(tmp, { status: 'running', startedAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
      const runStatus = run(tmp, ['run-status']);
      expect(runStatus.code).toBe(0);
      expect(runStatus.stdout).toContain('⚠ stale');
      expect(runStatus.stdout).toContain('run --reconcile');
      expect(run(tmp, ['status']).stdout).toContain('stale running (t1)');

      for (const value of ['abc', '', '-5']) {
        const bad = run(tmp, ['run-status', '--stale-min', value]);
        expect(bad.code).toBe(1);
        expect(bad.stderr).toContain('--stale-min requires a non-negative number of minutes');
      }
      expect(run(tmp, ['run-status', '--stale-min', '0']).code).toBe(0);

      const fresh = mkdtempSync(join(tmpdir(), 'xb-stale-'));
      try {
        executeWithTasks(fresh, { status: 'running', startedAt: new Date().toISOString() });
        expect(run(fresh, ['run-status']).stdout).not.toContain('stale');
      } finally {
        rmSync(fresh, { recursive: true, force: true });
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('metrics reads the rotated log, supports --json, and has an explicit empty state', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-metrics-'));
    try {
      setup(tmp);
      expect(run(tmp, ['metrics']).stdout).toContain('No metrics recorded yet');

      const dir = join(tmp, '.xm', 'build', 'metrics');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'sessions.jsonl.1'), JSON.stringify({
        schema_v: 2, type: 'task_complete', project: 'demo', taskId: 't1', model: 'sonnet',
        duration_ms: 60_000, cost_usd: 0.01, cost_source: 'estimate', timestamp: new Date().toISOString(),
      }) + '\n');
      // `not json` is unparsable; `null` parses but cannot be adapted — both count, neither aborts.
      writeFileSync(join(dir, 'sessions.jsonl'), JSON.stringify({ schema_v: 2, event: 'after-rotation' }) + '\nnot json\nnull\n');

      const text = run(tmp, ['metrics']);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain('1 tasks completed');
      expect(text.stdout).toContain('2 malformed row(s) skipped');

      const json = JSON.parse(run(tmp, ['metrics', '--json']).stdout);
      expect(json.tasks.count).toBe(1);
      expect(json.files).toHaveLength(2);
      expect(json.malformed_rows).toBe(2);
      expect(json.tasks.cost.total_usd).toBeCloseTo(0.01, 5);
      expect(json.tasks.cost).toMatchObject({ actual: 0, estimated: 1, missing: 0 });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('quality timeout', () => {
  test('a test command that exceeds build.quality_timeout_ms is reported as a timeout, not a plain failure', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-quality-'));
    try {
      setup(tmp);
      writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 't', scripts: { test: 'sleep 3' } }));
      writeFileSync(join(tmp, '.xm', 'config.json'), JSON.stringify({ build: { quality_timeout_ms: 1000 } }));
      const res = run(tmp, ['quality']);
      expect(res.stdout).toContain('❌ npm-test');
      expect(res.stdout).toContain('timed out after 1s (build.quality_timeout_ms — raise the limit or run `npm test` directly)');
      const saved = JSON.parse(readFileSync(join(tmp, '.xm', 'build', 'projects', 'demo', 'phases', '04-verify', 'quality-results.json'), 'utf8'));
      expect(saved.results.find((r) => r.check === 'npm-test')).toMatchObject({ passed: false, timeout: true, timeout_ms: 1000 });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('archive', () => {
  test('archive hides a project from list, keeps status <name> working, and --undo restores it', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-archive-'));
    try {
      for (const name of ['keep', 'retire']) run(tmp, ['init', name]);
      expect(run(tmp, ['list']).stdout).toContain('retire');

      const archived = run(tmp, ['archive', 'retire']);
      expect(archived.code).toBe(0);
      const manifestPath = join(tmp, '.xm', 'build', 'projects', 'retire', 'manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      expect(manifest.archived).toBe(true);
      expect(typeof manifest.archived_at).toBe('string');

      const list = run(tmp, ['list']);
      expect(list.stdout).toContain('keep');
      expect(list.stdout).not.toMatch(/^\s+retire\s/m);
      expect(list.stdout).toContain('1 archived project(s) hidden');
      expect(run(tmp, ['list', '--all']).stdout).toMatch(/retire.*\[archived/);

      const status = run(tmp, ['status', 'retire']);
      expect(status.code).toBe(0);
      expect(status.stdout).toContain('retire');

      expect(run(tmp, ['archive', 'retire']).stdout).toContain('already archived');
      const undo = run(tmp, ['archive', 'retire', '--undo']);
      expect(undo.code).toBe(0);
      expect(JSON.parse(readFileSync(manifestPath, 'utf8')).archived).toBeUndefined();
      expect(run(tmp, ['list']).stdout).toMatch(/^\s+retire\s/m);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('close records a build entry through the xm dispatcher (XM_BIN seam) and survives a missing binary', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-ledger-'));
    try {
      setup(tmp);
      const log = join(tmp, 'xm-calls.log');
      const fake = join(tmp, 'fake-xm');
      writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
      const res = run(tmp, ['close', '--summary', 'done'], { XM_BIN: fake });
      expect(res.code).toBe(0);
      expect(readFileSync(log, 'utf8')).toContain('trace record build --note close demo --status ok');

      const other = mkdtempSync(join(tmpdir(), 'xb-ledger-'));
      try {
        setup(other);
        expect(run(other, ['close', '--summary', 'done'], { XM_BIN: join(other, 'does-not-exist') }).code).toBe(0);
      } finally {
        rmSync(other, { recursive: true, force: true });
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('archive without a name or with an unknown project fails without touching the tree', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-archive-'));
    try {
      run(tmp, ['init', 'only']);
      expect(run(tmp, ['archive']).code).toBe(1);
      const unknown = run(tmp, ['archive', 'ghost']);
      expect(unknown.code).toBe(1);
      expect(existsSync(join(tmp, '.xm', 'build', 'projects', 'ghost'))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('handoff collector', () => {
  test('skips closed-project decisions and keeps exact uncommitted paths', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'xb-handoff-collect-'));
    try {
      git(tmp, ['init', '-q']);
      git(tmp, ['config', 'user.email', 'xm-test@example.com']);
      git(tmp, ['config', 'user.name', 'xm test']);
      writeFileSync(join(tmp, '.gitignore'), '.xm/\n');
      writeFileSync(join(tmp, 'Foo.mjs'), 'a\n');
      writeFileSync(join(tmp, 'Gone.mjs'), 'a\n');
      git(tmp, ['add', '.']);
      git(tmp, ['commit', '-qm', 'baseline']);

      for (const name of ['open-a', 'closed-b']) {
        run(tmp, ['init', name]);
        run(tmp, ['--project', name, 'decisions', 'add', `decision of ${name}`, '--rationale', 'why']);
      }
      const manifestFile = join(tmp, '.xm', 'build', 'projects', 'closed-b', 'manifest.json');
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
      manifest.current_phase = '05-close';
      writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

      writeFileSync(join(tmp, 'Foo.mjs'), 'b\n');
      rmSync(join(tmp, 'Gone.mjs'));
      writeFileSync(join(tmp, 'CHANGELOG.md'), 'staged\n');
      git(tmp, ['add', 'CHANGELOG.md']);
      writeFileSync(join(tmp, 'README.md'), 'untracked\n');

      expect(run(tmp, ['handoff', '--full']).code).toBe(0);
      const state = JSON.parse(readFileSync(join(tmp, '.xm', 'build', 'SESSION-STATE.json'), 'utf8'));
      expect(state.decisions.map((d) => d.project)).toEqual(['open-a']);
      expect([...state.what_remains.uncommitted].sort()).toEqual(['CHANGELOG.md', 'Foo.mjs', 'Gone.mjs', 'README.md']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
