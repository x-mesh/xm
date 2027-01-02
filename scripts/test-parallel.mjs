#!/usr/bin/env node
/**
 * Runs the whole bun test suite with one `bun test` process per file, and
 * several processes for the files that take longest.
 * Most tests wait for CLI child processes, so a single bun process leaves the
 * cores idle. The summary keeps the format of `bun test`.
 *
 * Usage: node scripts/test-parallel.mjs [--jobs N] [--timeout MS] [--reporter=junit --reporter-outfile=FILE]
 * Any other argument, such as a test file or --watch, hands the whole command line to `bun test`.
 *
 * Tests get a TMPDIR of their own, which is removed when they end: many tests leave directories
 * behind, and about 33,000 files from each run once used up the inodes of /tmp.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_FILE = /[._](test|spec)\.[cm]?[jt]sx?$/;
// Same exclusion as pathIgnorePatterns in bunfig.toml.
const IGNORED = 'xm/hooks/relay-chat/';
// These files bind the same fixed ports, so they share one process.
const SERIAL_DIR = 'x-dashboard/test/';
// bun's 5 s default is a wall-clock limit for an idle machine; parallel load stretches it.
const DEFAULT_TIMEOUT_MS = 30_000;
// Files that would outlast the rest of the suite, with the number of processes that share each one.
const SHARDS = {
  'test/x-panel-cli.test.mjs': 10,
  'test/x-build-batch.test.mjs': 8,
  'test/solver.test.mjs': 6,
  'test/core.test.mjs': 5,
  'test/phase-verify.test.mjs': 5,
  'test/build-lifecycle.test.mjs': 4,
  'test/x-eval-cli.test.mjs': 3,
  'test/handoff-memmesh-mirror.test.mjs': 3,
  'test/x-review-budget.test.mjs': 3,
  'test/x-relay-codex-cli.test.mjs': 3,
  'test/xm-install-script.test.mjs': 3,
  'test/plan-progress.test.mjs': 2,
  'test/plan.test.mjs': 2,
};
// Tests in these describe blocks read results of earlier tests in the block, so a block stays in one process.
const TOGETHER = {
  'test/x-panel-cli.test.mjs': ['review (stubbed models)', 'cross-vendor engine wiring'],
};
// Tests that assert elapsed time or use short socket timeouts. They run one at a time after the
// parallel phase, because a saturated machine breaks those limits without a defect.
const QUIET = {
  'test/build-guards.test.mjs': [''],
  'test/tm-events.test.mjs': ['createTmEventsPublisher e2e: a stubbed review run'],
  'test/trace-session-hook.test.mjs': ['trace-session hook — stale sessions, dead claims, and dispatch detection a live owner without session evidence'],
  'test/x-review-lifecycle.test.mjs': ['xm review executable lifecycle executes one planner wave concurrently', 'xm review executable lifecycle runs bounded waves sequentially'],
};

const OPTIONS = { jobs: { type: 'string' }, timeout: { type: 'string', default: String(DEFAULT_TIMEOUT_MS) }, reporter: { type: 'string' }, 'reporter-outfile': { type: 'string' } };
const { values: options, positionals } = parseArgs({ options: OPTIONS, strict: false, allowPositionals: true });
const isFullRun = !positionals.length && Object.keys(options).every((name) => name in OPTIONS)
  && (!options.reporter || (options.reporter === 'junit' && options['reporter-outfile']));

// The name is short because tests put Unix sockets, whose paths are limited to about 100 bytes, below it.
const temp = mkdtempSync(join(tmpdir(), 'xm-t-'));
const SHARED_TEMP_MODE = 0o1777; // like /tmp, because some tests run a child as another user
chmodSync(temp, SHARED_TEMP_MODE);
const children = new Set();
let stopping = false;

function removeTemp(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    // A process that outlives its test can still write here; that must not change the test result.
    process.stderr.write(`⚠ could not remove ${path}: ${error.message}\n`);
  }
}

process.on('exit', () => removeTemp(temp));
for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, async () => {
    stopping = true;
    const alive = [...children].filter((child) => child.pid && child.exitCode === null && child.signalCode === null);
    // 'exit' and not 'close': a process that a test started can hold the output pipe open.
    const exited = alive.map((child) => new Promise((done) => child.on('exit', done)));
    for (const child of alive) {
      try {
        process.kill(isFullRun ? -child.pid : child.pid, 'SIGKILL');
      } catch (error) {
        // The child ended before its 'exit' event. macOS reports EPERM for a group that has only such a process.
        if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
      }
    }
    await Promise.all(exited);
    process.exit(code);
  });
}

if (!isFullRun) {
  const child = spawn('bun', ['test', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, TMPDIR: temp } });
  children.add(child);
  const code = await new Promise((done, fail) => child.on('error', fail).on('close', (status, signal) => {
    if (!stopping) done(status ?? 128 + constants.signals[signal]);
  }));
  process.exit(code);
}
const jobs = options.jobs === undefined ? availableParallelism() : Number(options.jobs);
if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs must be a positive integer');

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits a file into runs whose name patterns are disjoint and cover every name, also a new one.
 * `named` runs must select a test; a length shard can be empty.
 */
function splitFile(file) {
  const quiet = QUIET[file] ?? [];
  if (quiet.includes('')) return [{ files: [file], quiet: true }];
  const total = SHARDS[file] ?? 1;
  const together = TOGETHER[file] ?? [];
  if (total === 1 && !quiet.length && !together.length) return [{ files: [file] }];
  const named = [...quiet, ...together];
  const rest = named.map((name) => `(?!${escapeRegExp(name)})`).join('');
  return [
    ...named.map((name) => ({ files: [file], pattern: `^${escapeRegExp(name)}`, named: true, quiet: quiet.includes(name) })),
    ...Array.from({ length: total }, (_, shard) => ({ files: [file], pattern: `^${rest}(?:[\\s\\S]{${total}})*[\\s\\S]{${shard}}$` })),
  ];
}

function discover() {
  const listed = spawnSync('git', ['ls-files', '-zco', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  // The index still lists a file that was deleted or renamed but not staged.
  const files = listed.stdout.split('\0').filter((file) => TEST_FILE.test(file) && !file.startsWith(IGNORED) && existsSync(join(ROOT, file)));
  const serial = files.filter((file) => file.startsWith(SERIAL_DIR));
  const missing = Object.keys({ ...SHARDS, ...TOGETHER, ...QUIET }).filter((file) => !files.includes(file));
  if (missing.length) process.stderr.write(`⚠ scripts/test-parallel.mjs names test files that do not exist: ${missing.join(', ')}\n`);
  const groups = files.filter((file) => !file.startsWith(SERIAL_DIR)).flatMap(splitFile);
  if (serial.length) groups.push({ files: serial });
  // Longest first: the known slow files, then by size as an estimate.
  const weight = ({ files: members, pattern }) => (pattern && SHARDS[members[0]] ? 1e9 : 0) + members.reduce((sum, file) => sum + statSync(join(ROOT, file)).size, 0);
  groups.sort((a, b) => weight(b) - weight(a));
  return { files, parallel: groups.filter((group) => !group.quiet), quiet: groups.filter((group) => group.quiet) };
}

function runGroup(group, id) {
  const junitPath = join(temp, `${id}.xml`);
  const groupTemp = join(temp, String(id));
  mkdirSync(groupTemp);
  chmodSync(groupTemp, SHARED_TEMP_MODE);
  return new Promise((resolve) => {
    const args = ['test', '--timeout', options.timeout, '--reporter=junit', `--reporter-outfile=${junitPath}`, ...(group.pattern ? ['--test-name-pattern', group.pattern] : []), ...group.files.map((file) => `./${file}`)];
    const child = spawn('bun', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, TMPDIR: groupTemp } });
    children.add(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => resolve({ group, code: 1, output: `${output}${error.message}\n`, junit: '' }));
    child.on('close', (code) => {
      children.delete(child);
      removeTemp(groupTemp);
      let junit = '';
      try { junit = readFileSync(junitPath, 'utf8'); } catch (error) { output += `no junit report: ${error.message}\n`; }
      // bun fails a filtered run that selects nothing; for a shard that only means no name has this length.
      const empty = Boolean(group.pattern) && !group.named && /matched 0 tests/.test(output);
      resolve({ group, code: empty ? 0 : junit ? code : 1, output, junit });
    });
  });
}

const isSkipped = (testcase) => testcase.includes('<skipped');
const isFailed = (testcase) => /<(failure|error)\b/.test(testcase);

/** Test cases of one file. Each shard reports the tests of the other shards as skipped, so those are dropped. */
function mergeShards(reports) {
  const shards = reports.map((junit) => junit.match(/<testcase [^>]*?(?:\/>|>[\s\S]*?<\/testcase>)/g) ?? []);
  if (shards.length === 1) return shards[0];
  const key = (testcase) => ['classname', 'name', 'line'].map((name) => new RegExp(` ${name}="([^"]*)"`).exec(testcase)?.[1]).join('\0');
  const ran = shards.flat().filter((testcase) => !isSkipped(testcase));
  const ranKeys = new Set(ran.map(key));
  return [...ran, ...shards[0].filter((testcase) => isSkipped(testcase) && !ranKeys.has(key(testcase)))];
}

const started = performance.now();
const { files, parallel, quiet } = discover();
const results = [];
let reportId = 0;

async function runAll(groups, limit) {
  const queue = [...groups];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length && !stopping) {
      const group = queue.shift();
      const result = await runGroup(group, reportId++);
      results.push(result);
      if (result.code !== 0) process.stdout.write(`\n${group.files.join(' ')} (exit ${result.code})\n${result.output}`);
    }
  }));
}

await runAll(parallel, jobs);
await runAll(quiet, 1);

const reports = Map.groupBy(results, ({ group }) => group.files.join(' '));
const suites = [...reports].map(([name, shards]) => ({ name, cases: mergeShards(shards.map(({ junit }) => junit)) }));
const cases = suites.flatMap((suite) => suite.cases);
const total = { tests: cases.length, failures: cases.filter(isFailed).length, skipped: cases.filter(isSkipped).length };
if (options['reporter-outfile']) {
  const body = suites.map(({ name, cases: members }) => `<testsuite name="${name}" tests="${members.length}">\n${members.join('\n')}\n</testsuite>\n`).join('');
  mkdirSync(dirname(options['reporter-outfile']), { recursive: true });
  writeFileSync(options['reporter-outfile'], `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test" tests="${total.tests}" failures="${total.failures}" skipped="${total.skipped}">\n${body}</testsuites>\n`);
}
const broken = results.filter(({ code }) => code !== 0);
// A file that fails to load reports no failed test, so it needs its own line as in bun.
const errors = broken.filter(({ junit }) => !isFailed(junit)).length;
process.stdout.write(`\n ${total.tests - total.failures - total.skipped} pass\n`);
if (total.skipped) process.stdout.write(` ${total.skipped} skip\n`);
process.stdout.write(` ${total.failures} fail\n`);
if (errors) process.stdout.write(` ${errors} error${errors > 1 ? 's' : ''}\n`);
process.stdout.write(`Ran ${total.tests} tests across ${files.length} files. [${((performance.now() - started) / 1000).toFixed(2)}s]\n`);
process.exitCode = broken.length ? 1 : 0;
