#!/usr/bin/env node
/**
 * Replays plans through the real `xm build progress` CLI and git-kit with fake executors that
 * sleep and write files. `xm build progress next` alone decides what starts, so the measured
 * time follows the product's schedule. The plans replay at the same time, so the run takes as
 * long as the slowest plan. Below about 600 ms per planned minute, the cost of the CLI and
 * git-kit outweighs the schedule: it is under a second per task, and a real task takes minutes.
 *
 * Usage: node scripts/build-dispatch-bench/run.mjs [--plans FILE] [--minute-ms 600]   replay, write the result
 *        node scripts/build-dispatch-bench/run.mjs --check [--plans FILE]             judge the last result
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const CLI = join(ROOT, 'x-build', 'lib', 'x-build-cli.mjs');
const RESULT = join(ROOT, '.xm', 'bench', 'build-dispatch.json');
const VERIFY_SHARE = 0.1;
const RUN = 'bench';

const { values: options } = parseArgs({ options: {
  check: { type: 'boolean', default: false },
  plans: { type: 'string', default: join(HERE, 'plans.json') },
  'minute-ms': { type: 'string', default: '600' },
} });
const MINUTE_MS = Number(options['minute-ms']);
const plans = JSON.parse(readFileSync(options.plans, 'utf8'));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Fails unless the tree holds the lines of the task and of every task it depends on, so a
// check that runs before the producer's work is present is caught.
const VERIFY = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const [log, id, ms, wanted] = process.argv.slice(2);
await new Promise((done) => setTimeout(done, Number(ms)));
const missing = JSON.parse(wanted).filter(([file, line]) => !existsSync(file) || !readFileSync(file, 'utf8').split('\\n').includes(line));
appendFileSync(log, JSON.stringify({ event: 'verify', id, cwd: process.cwd(), ok: !missing.length }) + '\\n');
if (missing.length) { console.error('missing', JSON.stringify(missing)); process.exit(1); }
`;

function sh(cwd, command, args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ': ' + result.stderr + result.stdout);
  return result.stdout;
}

function progress(cwd, sub, id) {
  return new Promise((done, reject) => {
    const child = spawn('node', [CLI, 'progress', sub, '--plan', RUN, ...(id ? ['--task', id] : []), '--json'], {
      cwd, env: { ...process.env, XM_ROOT: join(cwd, '.xm'), X_BUILD_ROOT: undefined, XKIT_SERVER: undefined, SHELL: '/bin/sh' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? done(JSON.parse(stdout)) : reject(new Error('progress ' + sub + ' ' + (id || '') + ' exited ' + code + ': ' + stderr + stdout))));
  });
}

async function replay(plan) {
  const aux = realpathSync(mkdtempSync(join(tmpdir(), 'xb-dispatch-')));
  // git-kit names the lane directories after the repository, so each replay needs its own name.
  const repo = join(aux, 'xb-dispatch-' + plan.name + '-' + process.pid);
  const log = join(aux, 'log.jsonl');
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const events = [];
  let laneRoot = null;
  const mark = (event, id) => events.push({ event, id, at: Date.now() });
  try {
    mkdirSync(join(repo, '.xm', 'plan', RUN), { recursive: true });
    sh(repo, 'git', ['init', '-q', '-b', 'work']);
    sh(repo, 'git', ['config', 'user.email', 'bench@example.com']);
    sh(repo, 'git', ['config', 'user.name', 'bench']);
    writeFileSync(join(repo, '.gitignore'), '.xm/\n');
    sh(repo, 'git', ['add', '.gitignore']);
    sh(repo, 'git', ['commit', '-qm', 'chore: fixture']);
    writeFileSync(join(aux, 'verify.mjs'), VERIFY);
    writeFileSync(log, '');
    const wanted = (task) => [task.id, ...task.depends_on].flatMap((id) => byId.get(id).files.map((file) => [file, id]));
    writeFileSync(join(repo, '.xm', 'plan', RUN, 'envelope.json'), JSON.stringify({
      schema_version: 1, status: 'complete', executable: true, goal: plan.name,
      requirements: [{ id: 'R1', text: 'r', priority: 'must' }], assumptions: [], decision: { selected: 'd', alternatives: [] },
      tasks: plan.tasks.map((task) => ({
        id: task.id, title: task.id, depends_on: task.depends_on, contract_deps: task.contract_deps, requirement_refs: ['R1'],
        expected_files: task.files, done_criteria: ['d'],
        verify_commands: ["node '" + join(aux, 'verify.mjs') + "' '" + log + "' " + task.id + ' ' + Math.round(task.minutes * MINUTE_MS * VERIFY_SHARE) + " '" + JSON.stringify(wanted(task)) + "'"],
      })),
      steps: plan.steps, validation: { commands: ['true'], requirement_refs: ['R1'] }, execution: { lanes: true },
      disagreements: [], unresolved_questions: [], provenance: {},
    }));

    // The root session runs one command that changes the root at a time.
    let rootQueue = Promise.resolve();
    const inRoot = (work) => { const turn = rootQueue.then(work); rootQueue = turn.catch(() => {}); return turn; };

    const execute = async (task, cwd) => {
      mark('exec-start', task.id);
      for (const dep of task.depends_on.filter((id) => !task.contract_deps.includes(id))) {
        for (const file of byId.get(dep).files) {
          if (!existsSync(join(cwd, file)) || !readFileSync(join(cwd, file), 'utf8').split('\n').includes(dep)) throw new Error(task.id + ' started without the output of ' + dep + ' in ' + file);
        }
      }
      await sleep(task.minutes * MINUTE_MS);
      for (const file of task.files) {
        mkdirSync(dirname(join(cwd, file)), { recursive: true });
        appendFileSync(join(cwd, file), task.id + '\n');
      }
      mark('exec-end', task.id);
    };

    const verified = new Set();
    const returned = new Map();
    const pending = new Set();
    const track = (work) => { const job = work.finally(() => pending.delete(job)); pending.add(job); };
    const finish = async (task, lane) => {
      if (lane) {
        await progress(repo, 'verify', task.id);
        await inRoot(() => progress(repo, 'merge', task.id));
      } else {
        await inRoot(async () => {
          await progress(repo, 'verify', task.id);
          sh(repo, 'git', ['add', '--', ...task.files]);
          sh(repo, 'git', ['commit', '-qm', 'feat: ' + task.id]);
        });
      }
      mark('verified', task.id);
      verified.add(task.id);
    };
    const dispatch = () => inRoot(async () => {
      for (const id of (await progress(repo, 'next')).start) {
        const lane = (await progress(repo, 'start', id)).lane_path;
        if (lane) laneRoot = lane.slice(0, lane.indexOf(basename(repo)) + basename(repo).length);
        const task = byId.get(id);
        track(execute(task, lane || repo).then(() => { returned.set(id, lane); }));
      }
    });

    const began = Date.now();
    await dispatch();
    while (pending.size) {
      await Promise.race(pending);
      for (const [id, lane] of returned) {
        const task = byId.get(id);
        // A dependency is verified before its consumer.
        if (!task.depends_on.every((dep) => verified.has(dep))) continue;
        returned.delete(id);
        track(finish(task, lane).then(dispatch));
      }
    }
    const elapsed = Date.now() - began;
    const files = [...new Set(plan.tasks.flatMap((task) => task.files))].sort();
    return {
      name: plan.name, elapsed_ms: elapsed, events, done: (await progress(repo, 'next')).done,
      verify_runs: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
      contents: Object.fromEntries(files.map((file) => [file, existsSync(join(repo, file)) ? readFileSync(join(repo, file), 'utf8') : null])),
      dirty: sh(repo, 'git', ['status', '--porcelain']), worktrees: sh(repo, 'git', ['worktree', 'list']).trim().split('\n').length,
      lane_branches: sh(repo, 'git', ['branch', '--list', 'xm-lane/*']).trim(),
    };
  } finally {
    if (laneRoot) rmSync(laneRoot, { recursive: true, force: true });
    rmSync(aux, { recursive: true, force: true });
  }
}

// The expected tree comes from the plan alone: each file holds the ids of its tasks in step order.
function judge(plan, result) {
  const problems = [];
  const order = plan.steps.flat();
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  if (!result) return ['no result'];
  if (!result.done) problems.push('not every task is verified');
  for (const file of new Set(plan.tasks.flatMap((task) => task.files))) {
    const expected = order.filter((id) => byId.get(id).files.includes(file)).map((id) => id + '\n').join('');
    if (result.contents[file] !== expected) problems.push(file + ' holds ' + JSON.stringify(result.contents[file]) + ', expected ' + JSON.stringify(expected));
  }
  const at = (event, id) => result.events.find((item) => item.event === event && item.id === id)?.at;
  for (const task of plan.tasks) {
    const runs = result.verify_runs.filter((run) => run.id === task.id);
    if (!runs.length) problems.push('the check of ' + task.id + ' never ran');
    if (runs.some((run) => !run.ok)) problems.push('the check of ' + task.id + ' failed');
    if (at('exec-end', task.id) - at('exec-start', task.id) < task.minutes * result.minute_ms * 0.98) problems.push(task.id + ' ran shorter than its duration');
    for (const dep of task.depends_on) {
      if (!task.contract_deps.includes(dep) && !(at('exec-start', task.id) >= at('verified', dep))) problems.push(task.id + ' started before ' + dep + ' was verified');
      if (!(at('verified', task.id) >= at('verified', dep))) problems.push(task.id + ' was verified before ' + dep);
    }
    for (const other of plan.tasks) {
      if (other.id <= task.id || !other.files.some((file) => task.files.includes(file))) continue;
      if (at('exec-start', other.id) < at('verified', task.id) && at('exec-start', task.id) < at('verified', other.id)) problems.push(task.id + ' and ' + other.id + ' share a file and overlapped');
    }
  }
  if (result.dirty) problems.push('the root is dirty: ' + result.dirty);
  if (result.worktrees !== 1 || result.lane_branches) problems.push('a lane was left behind');
  return problems;
}

if (options.check) {
  const results = JSON.parse(readFileSync(RESULT, 'utf8'));
  const problems = plans.flatMap((plan) => judge(plan, results.find((item) => item.name === plan.name)).map((text) => plan.name + ': ' + text));
  for (const problem of problems) console.error(problem);
  console.log(problems.length ? 'FAIL' : 'ok: ' + plans.length + ' plans');
  process.exit(problems.length ? 1 : 0);
}
mkdirSync(dirname(RESULT), { recursive: true });
rmSync(RESULT, { force: true });
const results = await Promise.all(plans.map(async (plan) => {
  const result = { ...(await replay(plan)), minute_ms: MINUTE_MS };
  console.log(plan.name + ' ' + (result.elapsed_ms / 1000).toFixed(1) + ' s');
  return result;
}));
writeFileSync(RESULT, JSON.stringify(results));
