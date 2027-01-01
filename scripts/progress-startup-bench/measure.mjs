#!/usr/bin/env node
/** The timed workload: 20 read calls of `xm build progress` through the real dispatcher. Run with --setup once first. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { envFor, repo, xm } from './fixture.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const DIR = join(ROOT, '.xm', 'bench', 'progress-startup');
const [home, project] = [join(DIR, 'home'), join(DIR, 'project')];
const CALLS = [['next', '--json'], ['show', '--json'], ['next'], ['show']];
const call = (args) => xm(ROOT, project, envFor(home, ROOT), ['build', 'progress', args[0], '--plan', 'run-1', ...args.slice(1)]);

if (process.argv.includes('--setup')) {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  repo(project);
  for (const args of CALLS) call(args);
  writeFileSync(join(DIR, 'expected.json'), JSON.stringify(CALLS.map(call)));
} else {
  if (!existsSync(join(DIR, 'expected.json'))) throw new Error('run with --setup first');
  const expected = JSON.parse(readFileSync(join(DIR, 'expected.json'), 'utf8'));
  for (let round = 0; round < 5; round++) for (const [index, args] of CALLS.entries()) {
    const result = call(args);
    if (result.code !== 0 || result.stdout !== expected[index].stdout || result.stderr !== expected[index].stderr) throw new Error('unexpected result of ' + args.join(' ') + ': ' + JSON.stringify(result));
  }
}
