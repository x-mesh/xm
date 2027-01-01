#!/usr/bin/env node
/** Runs the same scenarios on the original source and on this tree, and compares every output and every written file. */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addPlan, envFor, files, git, plan, repo, xm } from './fixture.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const BASE = '04d8e896ab7b7f30d09a2b594e51639ab857e904';
const original = join(ROOT, '.xm', 'bench', 'original-' + BASE.slice(0, 8));

export function originalTree() {
  if (!existsSync(join(original, 'done'))) {
    rmSync(original, { recursive: true, force: true });
    mkdirSync(original, { recursive: true });
    execFileSync('bash', ['-c', 'git archive "$1" | tar -x -C "$2"', 'bash', BASE, original], { cwd: ROOT });
    writeFileSync(join(original, 'done'), '');
  }
  return original;
}

export function normalize(value, replacements) {
  let text = JSON.stringify(value, null, 1);
  for (const [from, to] of replacements) text = text.replaceAll(from, to);
  return text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
}

function scenario(lib) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'xm-progress-check-')));
  const home = join(top, 'home');
  mkdirSync(home);
  const project = repo(join(top, 'project'));
  const log = [];
  const run = (args, cwd = project, extra = {}) => log.push(xm(lib, cwd, envFor(home, lib, extra), ['build', ...args]));
  const progress = (sub, ...args) => run(['progress', sub, '--plan', 'run-1', ...args]);
  try {
    run(['progress']); run(['progress', '--help']); run(['progress', 'bogus']);
    run(['progress', 'next']); run(['progress', 'next', '--plan', '../x']); run(['progress', 'show', '--plan', 'absent']);
    addPlan(project, '{broken', 'bad'); run(['progress', 'next', '--plan', 'bad']);
    addPlan(project, plan({ executable: false, status: 'needs_clarification' }), 'draft'); run(['progress', 'next', '--plan', 'draft']); run(['progress', 'show', '--plan', 'draft']);
    progress('next'); progress('next', '--json'); progress('show'); progress('show', '--json');
    progress('start', '--task', 'Z'); progress('start'); progress('verify', '--task', 'A');
    progress('start', '--task', 'A', '--json'); progress('verify', '--task', 'A');
    writeFileSync(join(project, 'src', 'A.txt'), 'a\n');
    progress('verify', '--task', 'A', '--json'); progress('next', '--json');
    progress('start', '--task', 'B'); writeFileSync(join(project, 'src', 'B.txt'), 'b\n'); progress('verify', '--task', 'B');
    writeFileSync(join(project, 'src', 'A.txt'), 'changed\n'); progress('show', '--json');
    run(['--project', 'demo', 'progress', 'next', '--plan', 'run-1']); run(['progress', 'next', '--project=demo', '--plan', 'run-1']); run(['progress', 'next', '-p', 'demo', '--plan', 'run-1', '--global']);
    run(['progress', 'next', '--plan', 'run-1'], join(project, 'src'));
    git(project, 'worktree', 'add', '-q', join(top, 'tree')); run(['progress', 'next', '--plan', 'run-1'], join(top, 'tree'));
    mkdirSync(join(top, 'plain')); run(['progress', 'next', '--plan', 'run-1'], join(top, 'plain'));
    const second = repo(join(top, 'second')); run(['progress', 'show', '--plan', 'run-1'], second); run(['progress', 'next', '--plan', 'run-1'], second);
    run(['bogus']); run(['help']); run(['list']); run(['progress', 'next', '--plan', 'run-1'], project, { XKIT_SERVER: '1' });
    return normalize({ log, files: files(top) }, [[lib, '<lib>'], [top, '<top>']]);
  } finally { rmSync(top, { recursive: true, force: true }); }
}

// The script runs itself once per source tree, both at the same time.
export async function compare(name, script, run) {
  if (process.argv[2] === '--run') { process.stdout.write(run(process.argv[3])); return; }
  const outputs = [originalTree(), ROOT].map((lib) => new Promise((done, failed) => {
    execFile('node', [script, '--run', lib], { maxBuffer: 1 << 26 }, (error, stdout, stderr) => (error ? failed(new Error(stderr)) : done(stdout.split('\n'))));
  }));
  const [before, after] = await Promise.all(outputs);
  const at = Array.from({ length: Math.max(before.length, after.length) }, (_, index) => index).find((index) => before[index] !== after[index]);
  if (at === undefined) { console.log(name + ': identical, ' + before.length + ' lines'); return; }
  console.error(name + ' differs at line ' + at + '\n--- original\n' + before.slice(at - 6, at + 4).join('\n') + '\n--- this tree\n' + after.slice(at - 6, at + 4).join('\n'));
  process.exitCode = 1;
}

if (process.argv[1] === import.meta.filename) await compare('progress scenarios', import.meta.filename, scenario);
