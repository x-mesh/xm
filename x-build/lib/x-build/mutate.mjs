// Mutation testing on changed lines.
//
// The change set is always a git diff: `xm mutate --diff <base>` mutates the
// lines changed since the merge base, and `xm build mutate --task <id>` runs the
// same path inside a task's linked worktree and attributes survivors to the
// task. Mutants are generated and run by external tools (see mutate-adapters.mjs).
import { closeSync, constants as FS, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, posix, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendAttentionRows } from './attention-collect.mjs';
import { buildEscapeRow } from './escape-ledger.mjs';
import { resolveMainRepoRoot, validateIdSegment } from './worktree-shared.mjs';
import { getExplicitProject } from './core.mjs';
import { ADAPTERS, MUTANT_STATUSES } from './mutate-adapters.mjs';
import { killProcessGroup } from './process-group.mjs';

// Whole-run ceiling. Each tool sizes its per-mutant timeout from the baseline;
// this only stops a run that has stalled from holding the shell indefinitely.
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
// Node clamps a setTimeout delay above 2^31-1 to 1ms, so a value meant as "no
// limit" would kill every tool at once instead of never.
const MAX_TIMEOUT_MS = 2_147_483_647;
// Enough tool output to explain a failure without storing whole test logs.
const OUTPUT_TAIL_CHARS = 4000;

// Two entries, one job each: `xm mutate` takes a diff, `xm build mutate` takes a
// task. Neither accepts the other's flags, so a typo cannot silently run the
// wrong scope.
const DIFF_USAGE = 'Usage: xm mutate --diff <base> [--lang <names>] [--timeout-ms N] [--test-command CMD] [--max-mutants N] [--reuse-report FILE --reuse-sha256 HASH] [--json]';
const TASK_USAGE = [
  'Usage: xm build mutate [--list] [--json]',
  '       xm build mutate --project <name> --task <id> [--base <ref>] [--lang <names>] [--timeout-ms N] [--test-command CMD] [--max-mutants N] [--reuse-report FILE --reuse-sha256 HASH] [--json]',
].join('\n');

function fail(message) {
  const error = new Error(message);
  error.exitCode = 2;
  throw error;
}

function emptyCounts() {
  return Object.fromEntries(MUTANT_STATUSES.map(status => [status, 0]));
}

function gitOutput(cwd, args, action) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error || result.status !== 0) fail(`mutate could not ${action}: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}

function patchPath(value) {
  let path = String(value || '').trim();
  if (path.startsWith('"')) {
    try { path = JSON.parse(path); } catch { return null; }
  }
  path = path.split('\t')[0].replace(/\\/g, '/');
  return path === '/dev/null' ? null : path.replace(/^[ab]\//, '').replace(/^\.\//, '');
}

export function parseDiffChanges(diff) {
  const changes = new Map();
  let file = null, newLine = null, inHeader = false;
  for (const row of String(diff || '').split('\n')) {
    if (row.startsWith('diff --git ')) { file = null; newLine = null; inHeader = true; continue; }
    // Only a header `+++` names the file; an added line can also start with `++`.
    if (inHeader && row.startsWith('+++ ')) { file = patchPath(row.slice(4)); continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) { newLine = Number(hunk[1]); inHeader = false; continue; }
    if (inHeader || file == null || newLine == null || row.startsWith('\\')) continue;
    if (row.startsWith('+')) {
      if (!changes.has(file)) changes.set(file, []);
      changes.get(file).push(newLine);
      newLine += 1;
    } else if (!row.startsWith('-')) {
      newLine += 1;
    }
  }
  return changes;
}

function resolveChangeSet(cwd, base) {
  if (typeof base !== 'string' || !base.trim() || base.startsWith('-')) fail('mutate requires a base that names a git ref');
  const top = realpathSync(gitOutput(cwd, ['rev-parse', '--show-toplevel'], 'find the repository root').trim());
  const mergeBase = gitOutput(top, ['merge-base', base, 'HEAD'], `find the merge base of ${base} and HEAD`).trim();
  const head = gitOutput(top, ['rev-parse', 'HEAD'], 'resolve HEAD').trim();
  // Diff against the working tree so uncommitted edits are mutated too. The
  // tools read files on disk, and cargo-mutants rejects a diff that disagrees with them.
  // The prefixes are pinned because patchPath strips only `a/` and `b/`; with
  // diff.mnemonicPrefix set, git writes `w/` and every path would miss its root.
  const diff = gitOutput(top, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=0', '--diff-filter=d', mergeBase], 'read the diff');
  // A diff cannot see an untracked file, so a brand-new source file would drop
  // out of the run without a word. The caller names the ones a tool would claim.
  const untracked = gitOutput(top, ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'], 'list untracked files')
    .split('\n').map(line => line.trim()).filter(Boolean);
  // Bytes that differ from HEAD are in no commit, so a ledger row keyed on HEAD
  // would point at code the commit does not contain.
  const uncommitted = gitOutput(top, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=d', 'HEAD'], 'list uncommitted changes')
    .split('\n').map(line => line.trim()).filter(Boolean);
  const affected = gitOutput(top, ['diff', '--name-only', '-z', '--no-ext-diff', mergeBase], 'list affected files').split('\0').filter(Boolean);
  return { top, mergeBase, head, changed: parseDiffChanges(diff), affected, untracked, uncommitted };
}

const evidenceHash = value => createHash('sha256').update(value).digest('hex');
const privateInput = file => file.split('/').some(part => ['.git', '.xm', 'node_modules', 'credentials', 'secrets', 'muter_logs'].includes(part) || /^\.env(?:\.|$)/.test(part)) || /\.(?:pem|key|p12|pfx)$/.test(file);

function captureInputs(changeSet) {
  const tracked = gitOutput(changeSet.top, ['ls-files', '-z'], 'bind repository inputs').split('\0').filter(Boolean);
  const untracked = gitOutput(changeSet.top, ['ls-files', '--others', '--exclude-standard', '-z'], 'bind untracked inputs').split('\0').filter(Boolean);
  const inputs = [];
  for (const file of [...new Set([...tracked, ...untracked])].sort()) {
    if (privateInput(file)) continue;
    const path = join(changeSet.top, file);
    if (!existsSync(path)) { inputs.push({ file, sha256: null }); continue; }
    let cursor = changeSet.top;
    for (const part of file.split('/')) {
      cursor = join(cursor, part);
      if (lstatSync(cursor).isSymbolicLink()) fail(`mutate evidence cannot bind a symlink: ${file}`);
    }
    if (!lstatSync(path).isFile()) fail(`mutate evidence requires a regular file: ${file}`);
    inputs.push({ file, sha256: evidenceHash(readFileSync(path)), mode: lstatSync(path).mode & 0o777 });
  }
  return inputs;
}

function measurementFor(changeSet, adapters, languages, results, mutants, stable, inputs) {
  const excluded = [], targeted = [];
  const absent = new Set(inputs.filter(input => input.sha256 === null).map(input => input.file));
  for (const file of [...new Set([...changeSet.affected, ...changeSet.untracked])].sort()) {
    const adapter = adapters.find(item => item.claims(file));
    let reason = absent.has(file) ? 'absent_input' : !adapter ? 'unsupported' : languages && !languages.has(adapter.language) ? 'language_filter' : null;
    if (!reason && privateInput(file)) reason = 'private_input';
    if (!reason && changeSet.untracked.includes(file)) reason = 'untracked';
    if (!reason && !changeSet.changed.has(file)) reason = 'deletion_only';
    if (reason) { excluded.push({ file, reason }); continue; }
    targeted.push(file);
    const group = results.find(item => item.files.includes(file));
    if (group?.status !== 'ran') excluded.push({ file, reason: group?.status || 'not_run' });
    else if (!mutants.some(item => item.file === file)) excluded.push({ file, reason: 'no_mutants' });
  }
  for (const file of absent) if (!excluded.some(item => item.file === file)) excluded.push({ file, reason: 'absent_input' });
  const gaps = excluded.some(item => !['unsupported', 'language_filter'].includes(item.reason));
  const unresolved = mutants.some(item => !['killed', 'survived'].includes(item.status));
  const failed = !stable || (results.length > 0 && results.every(item => item.status !== 'ran'));
  const status = failed ? 'failed' : gaps || unresolved ? 'incomplete' : !targeted.length ? 'no_targets' : 'complete';
  return { status, targeted, observed: [...new Set(mutants.map(item => item.file))].sort(), excluded };
}

function manifestRoot(top, file, manifests) {
  let dir = posix.dirname(file);
  for (;;) {
    if (manifests.some(name => existsSync(join(top, dir, name)))) return dir;
    if (dir === '.') return null;
    dir = posix.dirname(dir);
  }
}

function groupChanges({ top, changed }, adapters, languages) {
  const groups = new Map(), widened = new Map();
  for (const [file, lines] of [...changed].sort(([a], [b]) => a.localeCompare(b))) {
    if (privateInput(file)) continue;
    const adapter = adapters.find(candidate => candidate.claims(file));
    if (!adapter || (languages && !languages.has(adapter.language))) continue;
    // An adapter may widen the manifest root: cargo-mutants must run from the
    // workspace root, not from the member crate that owns the changed file.
    // Widening can spawn a process, so each crate directory is resolved once.
    const nearest = manifestRoot(top, file, adapter.manifests);
    const cacheKey = `${adapter.language}\0${nearest}`;
    if (nearest != null && adapter.root && !widened.has(cacheKey)) widened.set(cacheKey, adapter.root(top, nearest));
    const root = nearest != null && adapter.root ? widened.get(cacheKey) : nearest;
    const key = `${adapter.language}\0${root ?? '\0unrooted'}`;
    if (!groups.has(key)) groups.set(key, { adapter, root, files: [], changed: new Map() });
    const group = groups.get(key);
    group.files.push(file);
    group.changed.set(root == null || root === '.' ? file : posix.relative(root, file), lines);
  }
  return [...groups.values()];
}

function runTool(argv, { cwd, timeoutMs, signal, env }) {
  return new Promise(resolveRun => {
    let child = null, output = '', timedOut = false, aborted = false, settled = false;
    // Tools spawn build and test processes of their own; the whole group goes.
    const killGroup = () => killProcessGroup(child);
    const onAbort = () => { aborted = true; killGroup(); };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, Math.max(1, timeoutMs));
    const finish = fields => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      killGroup();
      resolveRun({ exitCode: null, timedOut, aborted, output, ...fields });
    };
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      finish({ spawnError: error.message });
      return;
    }
    const keep = chunk => { output = (output + chunk).slice(-OUTPUT_TAIL_CHARS); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    if (signal?.aborted) onAbort(); else signal?.addEventListener?.('abort', onAbort, { once: true });
    child.once('error', error => finish({ spawnError: error.message }));
    child.once('close', code => finish({ exitCode: code }));
  });
}

async function runGroup(group, changeSet, { deadline, signal, testCommand, maxMutants, reuse, env }) {
  const { adapter } = group;
  const result = { language: adapter.language, tool: adapter.tool, tool_version: null, root: group.root, files: group.files, status: 'ran', reason: null, exit_code: null, duration_ms: 0, counts: emptyCounts() };
  const stopped = (status, reason, extra = {}) => ({ result: { ...result, ...extra, status, reason }, mutants: [] });
  // The caller keeps iterating groups after Ctrl+C; probing more tools spends
  // seconds on work the user already cancelled.
  if (signal?.aborted) return stopped('skipped', 'interrupted');
  if (group.root == null) return stopped('unavailable', `no ${adapter.manifests.join(' or ')} found above ${group.files[0]}`);
  const root = join(changeSet.top, group.root);
  if (testCommand && adapter.language !== 'javascript') return stopped('unavailable', '--test-command is supported only by the JavaScript command runner');
  if (maxMutants != null && !adapter.bounded) return stopped('unavailable', `${adapter.tool} adapter cannot enforce --max-mutants before execution`);
  const detected = adapter.detect({ root, repoTop: changeSet.top });
  if (detected.unavailable) return stopped('unavailable', detected.unavailable, { install: adapter.install });
  result.tool_version = detected.version;
  if (Date.now() >= deadline) return stopped('skipped', 'the --timeout-ms budget ran out before this language started');
  const outDir = mkdtempSync(join(tmpdir(), 'xm-mutate-')), started = Date.now();
  try {
    const diff = gitOutput(root, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--relative', '--diff-filter=d', changeSet.mergeBase, '--', ...group.changed.keys()], 'read the package diff');
    const ctx = { root, repoTop: changeSet.top, mergeBase: changeSet.mergeBase, changed: group.changed, diff, outDir, testCommand, maxMutants };
    const plan = adapter.plan(ctx, detected);
    if (plan.unavailable) return stopped('unavailable', plan.unavailable);
    const normalized = JSON.stringify({ argv: plan.argv, files: plan.files || {} }).split(outDir).join('<output>');
    result.execution = { argv: plan.argv, plan_sha256: evidenceHash(normalized), config_sha256: evidenceHash(JSON.stringify(plan.files || {}).split(outDir).join('<output>')) };
    const cached = reuse?.languages?.find(item => item.language === result.language && item.root === result.root);
    if (cached?.status === 'ran' && cached.tool_version === result.tool_version && cached.execution?.plan_sha256 === result.execution.plan_sha256) {
      return { result: { ...result, counts: cached.counts, reused_from: reuse.run_id }, mutants: reuse.mutants.filter(item => item.language === result.language && result.files.includes(item.file)) };
    }
    if (reuse) fail('mutate reuse tool version or execution plan differs; run again without reuse');
    for (const [path, content] of Object.entries(plan.files || {})) writeFileSync(path, content);
    const run = await runTool(plan.argv, { cwd: root, timeoutMs: deadline - Date.now(), signal, env });
    const extra = { exit_code: run.exitCode, duration_ms: Date.now() - started, ...(adapter.note ? { note: adapter.note } : {}) };
    const tail = run.output ? { output_tail: run.output } : {};
    if (run.spawnError) return stopped('error', run.spawnError, { ...extra, ...tail });
    if (run.aborted) return stopped('skipped', 'interrupted', extra);
    if (run.timedOut) return stopped('timeout', 'stopped by the --timeout-ms budget', { ...extra, ...tail });
    let parsed;
    try {
      parsed = adapter.parse(ctx, run);
    } catch (error) {
      return stopped('error', error.message, { ...extra, ...tail });
    }
    if (parsed.baseline_failed) return stopped('baseline_failed', 'tests fail before any mutation; fix the suite first', { ...extra, ...tail });
    const ran = { ...result, ...extra }, mutants = [];
    for (const row of parsed.mutants) {
      // Every tool is re-scoped here: Muter mutates whole files, and no tool's
      // own diff handling may widen the report past the requested change set.
      if (!group.changed.get(row.file)?.some(line => line >= row.line && line <= row.end_line)) continue;
      mutants.push({ language: adapter.language, tool: adapter.tool, ...row, file: group.root === '.' ? row.file : posix.join(group.root, row.file) });
      ran.counts[row.status] += 1;
    }
    return { result: ran, mutants };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

export async function runDiffMutate({ cwd = process.cwd(), base, languages = null, timeoutMs = DEFAULT_TIMEOUT_MS, signal = null, adapters = ADAPTERS, testCommand = null, maxMutants = null, reuseReport = null } = {}) {
  const changeSet = resolveChangeSet(cwd, base);
  const inputs = captureInputs(changeSet), inputHash = evidenceHash(JSON.stringify(inputs));
  const selection = { changed: [...changeSet.changed], languages: languages ? [...languages].sort() : null, timeout_ms: timeoutMs, test_command: testCommand, max_mutants: maxMutants };
  const selectionHash = evidenceHash(JSON.stringify(selection));
  const env = { ...process.env };
  const runtimeHash = evidenceHash(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, env: Object.entries(env).sort(([a], [b]) => a.localeCompare(b)) }));
  const reuse = reuseReport?.schema_v === 3 && reuseReport.measurement?.status === 'complete' && reuseReport.evidence?.stable === true
    && reuseReport.evidence.input_sha256 === inputHash && reuseReport.evidence.selection_sha256 === selectionHash && reuseReport.evidence.runtime_sha256 === runtimeHash
    && reuseReport.head === changeSet.head && reuseReport.merge_base === changeSet.mergeBase ? reuseReport : null;
  if (reuseReport && !reuse) fail('mutate reuse evidence does not match the inputs, selection, runtime, or completed measurement');
  const started = Date.now(), deadline = started + timeoutMs, results = [], mutants = [];
  for (const group of groupChanges(changeSet, adapters, languages)) {
    const outcome = await runGroup(group, changeSet, { deadline, signal, testCommand, maxMutants, reuse, env });
    results.push(outcome.result);
    mutants.push(...outcome.mutants);
  }
  const counts = emptyCounts();
  for (const row of mutants) counts[row.status] += 1;
  const untracked_files = (changeSet.untracked || []).filter(file => {
    const adapter = adapters.find(candidate => candidate.claims(file));
    return Boolean(adapter) && (!languages || languages.has(adapter.language));
  });
  const uncommitted_files = (changeSet.uncommitted || []).filter(file => changeSet.changed.has(file));
  let stable = false;
  try { stable = evidenceHash(JSON.stringify(captureInputs(changeSet))) === inputHash; } catch { stable = false; }
  const measurement = measurementFor(changeSet, adapters, languages, results, mutants, stable, inputs);
  return { schema_v: 3, run_id: randomUUID(), mode: 'diff', base, merge_base: changeSet.mergeBase, head: changeSet.head,
    evidence: { inputs, input_sha256: inputHash, selection, selection_sha256: selectionHash, runtime_sha256: runtimeHash, stable }, measurement,
    languages: results, mutants, counts, untracked_files, uncommitted_files, duration_ms: Date.now() - started, ts: new Date().toISOString() };
}

function loadTaskArtifact(root, task, projectName = null) {
  const projects = join(root, '.xm', 'build', 'projects');
  if (!existsSync(projects)) return null;
  const matches = [];
  for (const project of readdirSync(projects)) {
    if (projectName && project !== projectName) continue;
    const dir = join(projects, project, 'worktrees', task);
    for (const file of ['run.json', 'task.json', 'mutate.json']) {
      const path = join(dir, file);
      if (!existsSync(path)) continue;
      try {
        const data = JSON.parse(readFileSync(path, 'utf8'));
        const tasksPath = join(projects, project, 'phases', '02-plan', 'tasks.json');
        if (existsSync(tasksPath)) {
          try {
            const row = JSON.parse(readFileSync(tasksPath, 'utf8')).tasks?.find(candidate => candidate.id === task);
            if (row) data.task = row;
          } catch {}
        }
        matches.push({ dir, data, project, artifact_file: file });
        break;
      } catch {}
    }
  }
  if (matches.length > 1) fail('mutate task id is ambiguous; pass --project <name>');
  return matches[0] || null;
}

function repositoryRoot(path) {
  const result = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: path, encoding: 'utf8' });
  if (result.status !== 0) fail('mutate task worktree is not a git repository');
  return realpathSync(resolve(path, result.stdout.trim(), '..'));
}

function worktreeRecords(root) {
  const result = spawnSync('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) fail('mutate could not enumerate registered worktrees');
  return String(result.stdout || '').split('\0\0').filter(Boolean).map(block => {
    const record = { path: null, branch: null, detached: false, bare: false, prunable: false };
    for (const token of block.split('\0').filter(Boolean)) {
      const space = token.indexOf(' '), key = space < 0 ? token : token.slice(0, space), value = space < 0 ? '' : token.slice(space + 1);
      if (key === 'worktree') record.path = value;
      else if (key === 'branch') record.branch = value;
      else if (key === 'detached') record.detached = true;
      else if (key === 'bare') record.bare = true;
      else if (key === 'prunable') record.prunable = true;
    }
    return record;
  });
}

function workspaceClaims(stateRoot, workspace) {
  const projects = join(stateRoot, '.xm', 'build', 'projects'), claims = [];
  if (!existsSync(projects)) return claims;
  for (const projectEntry of readdirSync(projects, { withFileTypes: true })) {
    if (!projectEntry.isDirectory() || projectEntry.isSymbolicLink()) continue;
    const worktrees = join(projects, projectEntry.name, 'worktrees');
    if (!existsSync(worktrees)) continue;
    for (const taskEntry of readdirSync(worktrees, { withFileTypes: true })) {
      if (!taskEntry.isDirectory() || taskEntry.isSymbolicLink()) continue;
      const run = join(worktrees, taskEntry.name, 'run.json');
      if (!existsSync(run)) continue;
      try {
        const data = JSON.parse(readFileSync(run, 'utf8'));
        const candidate = typeof data.worktree === 'string' && data.worktree.trim() ? (isAbsolute(data.worktree) ? resolve(data.worktree) : resolve(stateRoot, data.worktree)) : null;
        if (candidate && existsSync(candidate) && realpathSync(candidate) === workspace) claims.push({ project: projectEntry.name, task: taskEntry.name });
      } catch {}
    }
  }
  return claims;
}

function mutationWorkspace(artifact, stateRoot, task) {
  const data = artifact?.data;
  if (artifact?.artifact_file !== 'run.json') fail('mutate task requires an authoritative run.json artifact');
  if (data?.task_id !== task) fail('mutate task artifact identity does not match the selected task');
  if (typeof data?.branch !== 'string' || !data.branch.trim()) fail('mutate task artifact is missing its branch');
  if (typeof data?.worktree !== 'string' || !data.worktree.trim()) fail('mutate task artifact is missing its worktree path');
  const path = isAbsolute(data.worktree) ? resolve(data.worktree) : resolve(stateRoot, data.worktree);
  if (!existsSync(path)) fail('mutate task worktree is missing');
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('mutate task worktree must be a regular directory');
  const workspace = realpathSync(path), stateRepo = repositoryRoot(resolve(stateRoot)), worktreeRepo = repositoryRoot(workspace);
  if (stateRepo !== worktreeRepo) fail('mutate task worktree belongs to a different repository');
  if (workspace === stateRepo) fail('mutate refuses the primary checkout; task requires its linked worktree');
  const matches = worktreeRecords(stateRepo).filter(record => {
    if (!record.path || !existsSync(record.path)) return false;
    try { return realpathSync(record.path) === workspace; } catch { return false; }
  });
  if (matches.length !== 1) fail('mutate task worktree is not uniquely registered');
  const record = matches[0], expectedBranch = `refs/heads/${data.branch}`;
  if (record.detached || record.bare || record.prunable || record.branch !== expectedBranch) fail('mutate task worktree registration does not match its recorded branch');
  const claims = workspaceClaims(stateRoot, workspace);
  if (claims.length !== 1 || claims[0].project !== artifact.project || claims[0].task !== task) fail('mutate task worktree is claimed by another task');
  return workspace;
}

function canonicalStateRoot(cwd) {
  if (process.env.X_BUILD_ROOT) return resolve(process.env.X_BUILD_ROOT, '..', '..');
  if (process.env.XM_ROOT) return resolve(process.env.XM_ROOT, '..');
  return resolveMainRepoRoot(cwd) || resolve(cwd);
}

function reportArtifact(project, task) {
  return `.xm/review/mutate/${project}/${task}.json`;
}

function diffReportArtifact(name) {
  return `.xm/review/mutate-diff/${name}.json`;
}

function ensureReportDirectory(dir) {
  try { mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error?.code !== 'EEXIST') throw error; }
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === 'function' && stat.uid !== process.getuid()) || (stat.mode & 0o022) !== 0) fail('mutate report directory is unsafe');
}

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    let written;
    try {
      written = writeSync(fd, buffer, offset, buffer.length - offset, null);
    } catch (error) {
      if (error?.code === 'EINTR') continue;
      throw error;
    }
    if (written <= 0) {
      const error = new Error('mutate report write made no progress');
      error.code = 'EIO';
      throw error;
    }
    offset += written;
  }
}

function sameFileIdentity(path, identity) {
  try {
    const stat = lstatSync(path, { bigint: true });
    return !stat.isSymbolicLink() && stat.dev === identity.dev && stat.ino === identity.ino;
  } catch {
    return false;
  }
}

function syncDirectory(path) {
  const fd = openSync(path, FS.O_RDONLY);
  try { fsyncSync(fd); } catch (error) { if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(error?.code)) throw error; } finally { closeSync(fd); }
}

function persistReport(state, segments, name, report, immutable = false) {
  const dirs = [join(state, '.xm'), join(state, '.xm', 'review')];
  for (const segment of segments) dirs.push(join(dirs.at(-1), segment));
  for (const dir of dirs) ensureReportDirectory(dir);
  const directory = dirs.at(-1), reportPath = join(directory, `${name}.json`);
  if (existsSync(reportPath)) {
    const stat = lstatSync(reportPath);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('mutate report path is unsafe');
  }
  const payload = Buffer.from(`${JSON.stringify(report)}\n`), noFollow = Number.isInteger(FS.O_NOFOLLOW) ? FS.O_NOFOLLOW : 0, flags = FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | noFollow;
  let fd = null, tmp = null, identity = null, published = false;
  try {
    for (let attempt = 0; attempt < 16; attempt += 1) {
      tmp = join(directory, `.${name}.${randomBytes(16).toString('hex')}.tmp`);
      try { fd = openSync(tmp, flags, 0o600); break; } catch (error) { if (error?.code !== 'EEXIST') throw error; }
    }
    if (fd == null) fail('mutate could not allocate a unique report temporary file');
    const stat = fstatSync(fd, { bigint: true });
    identity = { dev: stat.dev, ino: stat.ino };
    if (!stat.isFile()) fail('mutate report temporary path is unsafe');
    writeAll(fd, payload);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    ensureReportDirectory(directory);
    if (!sameFileIdentity(tmp, identity)) fail('mutate report temporary path changed before publication');
    if (immutable) { linkSync(tmp, reportPath); unlinkSync(tmp); }
    else renameSync(tmp, reportPath);
    syncDirectory(directory);
    published = true;
    return reportPath;
  } finally {
    if (fd != null) try { closeSync(fd); } catch {}
    if (!published && tmp && identity && sameFileIdentity(tmp, identity)) try { unlinkSync(tmp); } catch {}
  }
}

export function listMutationTasks(stateRoot, { adapters = ADAPTERS } = {}) {
  const state = resolve(stateRoot), projects = join(state, '.xm', 'build', 'projects'), rows = [];
  if (!existsSync(projects)) return rows;
  for (const entry of readdirSync(projects, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const project = entry.name, tasksPath = join(projects, project, 'phases', '02-plan', 'tasks.json');
    let tasks = [];
    if (existsSync(tasksPath)) try { tasks = JSON.parse(readFileSync(tasksPath, 'utf8')).tasks || []; } catch {}
    const ids = new Set(tasks.map(task => task.id).filter(Boolean)), worktrees = join(projects, project, 'worktrees');
    if (existsSync(worktrees)) for (const dirent of readdirSync(worktrees, { withFileTypes: true })) if (dirent.isDirectory() && dirent.name !== '__integration__') ids.add(dirent.name);
    for (const id of [...ids].sort()) {
      const artifact = loadTaskArtifact(state, id, project), task = tasks.find(candidate => candidate.id === id) || artifact?.data?.task || {};
      let reason = null, files = [];
      if (!artifact) reason = 'missing worktree artifact';
      else {
        try {
          const workspace = mutationWorkspace(artifact, state, id), base = artifact.data.base;
          if (typeof base !== 'string' || !base.trim()) reason = 'run.json has no base; pass --base <ref>';
          else {
            files = [...resolveChangeSet(workspace, base).changed.keys()].filter(file => adapters.some(adapter => adapter.claims(file)));
            if (!files.length) reason = 'no changed files in a supported language';
          }
        } catch (error) {
          reason = error.message;
        }
      }
      rows.push({ project, id, name: task.name || id, status: task.status || null, files, runnable: reason === null, reason });
    }
  }
  return rows.sort((a, b) => Number(b.runnable) - Number(a.runnable) || String(a.project).localeCompare(String(b.project)) || String(a.id).localeCompare(String(b.id)));
}

export async function runTaskMutate(stateRoot, task, { project = null, base = null, languages = null, timeoutMs = DEFAULT_TIMEOUT_MS, signal = null, adapters = ADAPTERS, testCommand = null, maxMutants = null, reuseReport = null } = {}) {
  const taskError = validateIdSegment(task, '--task');
  if (taskError) fail(taskError);
  if (project != null) {
    const projectError = validateIdSegment(project, '--project');
    if (projectError) fail(projectError);
  }
  const state = resolve(stateRoot), artifact = loadTaskArtifact(state, task, project);
  if (!artifact) fail('mutate task artifact not found');
  const workspace = mutationWorkspace(artifact, state, task), ref = base ?? artifact.data.base;
  if (typeof ref !== 'string' || !ref.trim()) fail('mutate task run.json has no base; pass --base <ref>');
  const report = { ...(await runDiffMutate({ cwd: workspace, base: ref, languages, timeoutMs, signal, adapters, testCommand, maxMutants, reuseReport })), mode: 'task', project: artifact.project, task_id: task };
  persistReport(state, ['mutate', artifact.project], `${task}-${report.run_id}`, report, true);
  persistReport(state, ['mutate', artifact.project], task, report);
  const artifactPath = reportArtifact(artifact.project, `${task}-${report.run_id}`);
  const surviving = report.mutants
    .filter(row => row.status === 'survived' && report.evidence.stable)
    .map(row => buildEscapeRow({ mutant: true, ts: report.ts, task_id: task, file: row.file, artifact: artifactPath, source: 'mutate', operator: mutantOperator(row), line: row.line }));
  if (surviving.length) appendAttentionRows(state, surviving);
  return report;
}

// Untracked files are the one way a supported file can be absent from a run that
// otherwise looks complete, so they are named on both paths.
function printUntracked(report) {
  const files = report.untracked_files || [];
  if (!files.length) return;
  console.log(`Not mutated — ${files.length} untracked file${files.length > 1 ? 's' : ''} (a diff cannot see them; \`git add\` them first):`);
  for (const file of files.slice(0, 10)) console.log(`  ${file}`);
  if (files.length > 10) console.log(`  … and ${files.length - 10} more`);
}

function printReport(report, artifactPath) {
  console.log(`Measurement: ${report.measurement.status} (${report.run_id})`);
  for (const item of report.measurement.excluded) console.log(`  Not measured: ${item.file} (${item.reason})`);
  const label = report.mode === 'task' ? `${report.project}/${report.task_id}` : `diff ${report.base} (merge-base ${report.merge_base.slice(0, 12)})`;
  if (!report.languages.length) {
    console.log(`Mutate ${label}: no changed files in a supported language (${ADAPTERS.map(adapter => adapter.language).join(', ')}).`);
    printUntracked(report);
    console.log(`Report: ${artifactPath}`);
    return;
  }
  const counts = report.counts;
  // An unknown or renamed tool status maps to `error`; leaving that count out of
  // the summary hides the version drift the mapping exists to expose.
  const unresolved = [counts.error ? `${counts.error} error` : null, counts.skipped ? `${counts.skipped} skipped` : null].filter(Boolean);
  console.log(`Mutate ${label}: ${counts.survived} survived, ${counts.killed} killed, ${counts.timeout} timeout, ${counts.unviable} unviable, ${counts.no_coverage} no coverage${unresolved.length ? `, ${unresolved.join(', ')}` : ''} (${report.mutants.length} mutants)`);
  for (const row of report.languages) {
    const where = row.root && row.root !== '.' ? ` in ${row.root}` : '';
    const extra = [row.counts.error ? `${row.counts.error} error` : null, row.counts.skipped ? `${row.counts.skipped} skipped` : null].filter(Boolean);
    if (row.status === 'ran') console.log(`  ${row.language}${where}: ${row.tool} ${row.tool_version} — ${row.counts.survived} survived, ${row.counts.killed} killed${extra.length ? `, ${extra.join(', ')}` : ''}`);
    else console.log(`  ${row.language}${where}: ${row.status} — ${row.reason}${row.install ? `. Install: ${row.install}` : ''}`);
    if (row.note) console.log(`    note: ${row.note}`);
  }
  printUntracked(report);
  const survivors = report.mutants.filter(row => row.status === 'survived');
  if (survivors.length) {
    console.log('Survived (candidates for a missing test, not proof of one):');
    for (const row of survivors) console.log(`  ${row.file}:${row.line}  ${row.description}`);
  }
  console.log(`Report: ${artifactPath}`);
}

function printTaskList(tasks) {
  const runnable = tasks.filter(row => row.runnable);
  if (runnable.length) {
    console.log('Mutation testing candidates (existing tests are checked; no tests are generated):');
    for (const row of runnable) console.log(`  ✓ ${row.project}/${row.id} — ${row.name}${row.status ? ` [${row.status}]` : ''} — ${row.files.join(', ')}`);
    console.log('Choose one with /xm:mutate or run: xm build mutate --project <project> --task <id>');
    return;
  }
  if (!tasks.length) console.log('No x-build tasks found.');
  else {
    const reasons = new Map();
    for (const row of tasks) reasons.set(row.reason, (reasons.get(row.reason) || 0) + 1);
    console.log('No tasks are ready for mutation testing.');
    console.log(`Why: ${[...reasons].map(([reason, count]) => `${count} ${reason}`).join('; ')}`);
  }
  console.log('Without a task, run: xm mutate --diff <base>');
}

function parseMutateOptions(args) {
  const options = { task: null, project: getExplicitProject(), base: null, diff: null, languageArg: null, languages: null, timeoutMs: DEFAULT_TIMEOUT_MS, testCommand: null, maxMutants: null, reusePath: null, reuseHash: null, json: false, list: false, seen: new Set() };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i], value = args[i + 1];
    options.seen.add(arg.startsWith('--project=') ? '--project' : arg);
    if (arg === '--list') options.list = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--diff' && value) { options.diff = value; i += 1; }
    else if (arg === '--task' && value) { options.task = value; i += 1; }
    else if ((arg === '--project' || arg === '-p') && value) { options.project = value; i += 1; }
    else if (arg.startsWith('--project=')) options.project = arg.slice('--project='.length);
    else if (arg === '--base' && value) { options.base = value; i += 1; }
    else if (arg === '--lang' && value) { options.languageArg = value; i += 1; }
    else if (arg === '--timeout-ms' && value) { options.timeoutMs = Number(value); i += 1; }
    else if (arg === '--max-mutants' && value) { options.maxMutants = Number(value); i += 1; }
    else if (arg === '--test-command' && value) { options.testCommand = value; i += 1; }
    else if (arg === '--reuse-report' && value) { options.reusePath = value; i += 1; }
    else if (arg === '--reuse-sha256' && value) { options.reuseHash = value; i += 1; }
    else return { error: `mutate: unknown or incomplete argument '${arg}'` };
  }
  return { options };
}

function sharedOptionError(options) {
  if (options.maxMutants != null && (!Number.isSafeInteger(options.maxMutants) || options.maxMutants < 1)) return 'mutate: --max-mutants must be a positive integer';
  if (options.testCommand != null && (!options.testCommand.trim() || options.testCommand.includes('\0'))) return 'mutate: --test-command must be nonempty and contain no NUL';
  if (Boolean(options.reusePath) !== Boolean(options.reuseHash) || (options.reuseHash && !/^[a-f0-9]{64}$/.test(options.reuseHash))) return 'mutate: --reuse-report requires --reuse-sha256 with its trusted SHA-256';
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > MAX_TIMEOUT_MS) return `mutate: --timeout-ms must be an integer between 1 and ${MAX_TIMEOUT_MS}`;
  if (options.languageArg != null) {
    const known = ADAPTERS.map(adapter => adapter.language), names = options.languageArg.split(',').map(name => name.trim()).filter(Boolean);
    if (!names.length || names.some(name => !known.includes(name))) return `mutate: --lang accepts ${known.join(', ')}`;
    options.languages = new Set(names);
  }
  return null;
}

function reuseOptions(options) {
  let reuseReport = null;
  if (options.reusePath) {
    if (privateInput(options.reusePath) && !options.reusePath.includes('/review/mutate')) fail('mutate cannot read a private input as reuse evidence');
    if (!lstatSync(options.reusePath).isFile() || lstatSync(options.reusePath).isSymbolicLink()) fail('mutate reuse report must be a regular file');
    const bytes = readFileSync(options.reusePath);
    if (evidenceHash(bytes) !== options.reuseHash) fail('mutate reuse report hash mismatch');
    reuseReport = JSON.parse(bytes);
  }
  return { testCommand: options.testCommand, maxMutants: options.maxMutants, reuseReport };
}

async function runMutateCommand(run, json) {
  const controller = new AbortController();
  let interrupted = null;
  const stop = signalName => () => { interrupted = signalName; controller.abort(); };
  const onInt = stop('SIGINT'), onTerm = stop('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  try {
    const { report, artifactPath } = await run(controller.signal);
    if (json) console.log(JSON.stringify(report));
    else printReport(report, artifactPath);
    // Survivors are observational; only a language that could not run fails the command.
    process.exitCode = interrupted ? 130 : ['complete', 'no_targets'].includes(report.measurement.status) ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = interrupted ? 130 : (error.exitCode || 2);
  } finally {
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
  }
}

// Different replacements can share the operator and source position.
function mutantOperator(row) {
  const fingerprint = createHash('sha256').update(JSON.stringify([
    row.tool || '', row.mutator || '', row.description || '', row.column ?? null, row.end_line ?? row.line, row.end_column ?? null,
  ])).digest('hex').slice(0, 16);
  const mutator = String(row.mutator || 'unknown').replace(/[^a-z0-9._-]/gi, '-').slice(0, 80);
  const position = Number.isInteger(row.column) ? `-${row.column}` : '';
  return `${mutator}${position}-${fingerprint}`;
}

// A diff-mode row is attributed to HEAD, so it is only written when every
// mutated byte is in that commit. With uncommitted edits in the change set the
// row would name a commit that does not contain the code it describes, so the
// run says it recorded nothing instead. Re-running on the same HEAD is safe:
// the row id carries the commit, and appendAttentionRows drops duplicate keys.
export function recordDiffSurvivors(state, report, artifactPath, json = false) {
  if (report.evidence?.stable === false) return 0;
  const survivors = report.mutants.filter(row => row.status === 'survived');
  if (!survivors.length) return 0;
  const uncommitted = report.uncommitted_files || [];
  if (uncommitted.length) {
    if (!json) console.log(`Not recorded in the attention queue — ${uncommitted.length} changed file${uncommitted.length > 1 ? 's are' : ' is'} not committed, so the survivors cannot be attributed to ${report.head.slice(0, 12)}.`);
    return 0;
  }
  const rows = survivors.map(row => buildEscapeRow({ mutant: true, ts: report.ts, commit: report.head, file: row.file, artifact: artifactPath, source: 'mutate', operator: mutantOperator(row), line: row.line }));
  const written = appendAttentionRows(state, rows);
  if (!json && written) console.log(`Attention queue: ${written} survivor${written > 1 ? 's' : ''} recorded against ${report.head.slice(0, 12)}.`);
  return written;
}

// `xm mutate`: the diff entry. Task selection lives on `xm build mutate`.
export async function cmdMutateDiff(args) {
  const usage = message => { console.error(message); console.error(DIFF_USAGE); process.exitCode = 2; };
  const { error, options } = parseMutateOptions(args);
  if (error) return usage(error);
  for (const flag of ['--task', '--list', '--base', '--project', '-p']) {
    if (options.seen.has(flag)) return usage(`mutate: ${flag} belongs to \`xm build mutate\``);
  }
  if (options.diff == null) return usage('mutate: --diff <base> is required; `xm build mutate --list` shows the x-build task candidates');
  const optionError = sharedOptionError(options);
  if (optionError) return usage(optionError);
  const workspace = resolve(process.cwd()), state = canonicalStateRoot(workspace);
  await runMutateCommand(async signal => {
    const report = await runDiffMutate({ cwd: workspace, base: options.diff, languages: options.languages, timeoutMs: options.timeoutMs, signal, ...reuseOptions(options) });
    const name = `${report.head.slice(0, 12)}-${report.merge_base.slice(0, 12)}-${report.run_id}`;
    persistReport(state, ['mutate-diff'], name, report, true);
    persistReport(state, ['mutate-diff'], `${report.head.slice(0, 12)}-${report.merge_base.slice(0, 12)}`, report);
    recordDiffSurvivors(state, report, diffReportArtifact(name), options.json);
    return { report, artifactPath: diffReportArtifact(name) };
  }, options.json);
}

// `xm build mutate`: the task entry. It lists candidates and runs one task's
// linked worktree through the same diff path.
export async function cmdMutate(args) {
  const usage = message => { console.error(message); console.error(TASK_USAGE); process.exitCode = 2; };
  const { error, options } = parseMutateOptions(args);
  if (error) return usage(error);
  if (options.seen.has('--diff')) return usage('mutate: --diff belongs to `xm mutate --diff <base>`');
  const list = options.list || args.length === 0;
  if (list && options.task != null) return usage('mutate: --list cannot be combined with --task');
  if (!list && options.task == null) return usage('mutate: --task <id> is required; --list shows the candidates');
  if (options.base != null && options.task == null) return usage('mutate: --base applies to --task');
  const optionError = sharedOptionError(options);
  if (optionError) return usage(optionError);
  const workspace = resolve(process.cwd()), state = canonicalStateRoot(workspace);
  if (list) {
    const tasks = listMutationTasks(state);
    if (options.json) console.log(JSON.stringify({ schema_v: 2, tasks, runnable_count: tasks.filter(row => row.runnable).length }));
    else printTaskList(tasks);
    return;
  }
  await runMutateCommand(async signal => {
    const report = await runTaskMutate(state, options.task, { project: options.project, base: options.base, languages: options.languages, timeoutMs: options.timeoutMs, signal, ...reuseOptions(options) });
    return { report, artifactPath: reportArtifact(report.project, `${options.task}-${report.run_id}`) };
  }, options.json);
}
