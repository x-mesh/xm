/** Isolated repositories and a runner for the real `xm` dispatcher. HOME and the registry are temporary. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DATE = '2026-01-01T00:00:00Z';

export function envFor(home, lib, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(XM_|X_|XKIT|CLAUDE|CODEX|GIT_)/.test(key)));
  return { ...env, HOME: home, XM_LIB: lib, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE, GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

export function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=b', '-c', 'user.email=b@example.com', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE } });
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + result.stderr);
  return result.stdout.trim();
}

export function plan(overrides = {}) {
  const task = (id, depends_on, extra = {}) => ({ id, title: 'Task ' + id, depends_on, requirement_refs: ['R1'], expected_files: ['src/' + id + '.txt'], done_criteria: [id + ' exists'], ...extra });
  return {
    schema_version: 1, status: 'complete', executable: true, goal: 'Bench', requirements: [{ id: 'R1', text: 'x', priority: 'must' }], assumptions: [],
    decision: { selected: 'x', alternatives: [] },
    tasks: [task('A', []), task('B', ['A'], { verify_commands: ['test -f src/B.txt'] }), task('C', ['A'], { verify_commands: ['test -f src/C.txt'] }), task('D', ['B', 'C'])],
    steps: [['A'], ['B', 'C'], ['D']], validation: { commands: ['true'], requirement_refs: ['R1'] }, disagreements: [], unresolved_questions: [], provenance: {}, ...overrides,
  };
}

export function repo(path, envelope = plan(), id = 'run-1') {
  mkdirSync(join(path, 'src'), { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, '.gitignore'), '.xm/\n');
  git(path, 'add', '.gitignore');
  git(path, 'commit', '-qm', 'fixture');
  addPlan(path, envelope, id);
  return path;
}

export function addPlan(path, envelope, id) {
  mkdirSync(join(path, '.xm', 'plan', id), { recursive: true });
  writeFileSync(join(path, '.xm', 'plan', id, 'envelope.json'), typeof envelope === 'string' ? envelope : JSON.stringify(envelope));
}

export function xm(lib, cwd, env, args) {
  const result = spawnSync('bash', [join(lib, 'xm', 'scripts', 'xm'), ...args], { cwd, env, encoding: 'utf8', timeout: 60_000 });
  return { args, code: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr };
}

// Every file under a directory, so that a write that is missing or added shows up.
export function files(dir, skip = /(^|\/)\.git(\/|$)/) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name)).filter((path) => !skip.test(path.slice(dir.length))).sort()
    .map((path) => [path.slice(dir.length), readFileSync(path, 'utf8')]));
}
