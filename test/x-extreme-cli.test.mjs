import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { judge, parseGoal, parseReduction, summarize } from '../xm/lib/x-extreme-cli.mjs';
import { tokensIn } from '../xm/lib/x-extreme/count.mjs';
import { newId } from '../xm/lib/x-extreme/core.mjs';
import { judgeBreak, parseReport, recheckRuns } from '../xm/lib/x-extreme/evidence.mjs';

const CLI = join(import.meta.dir, '..', 'xm', 'lib', 'x-extreme-cli.mjs');
const roots = [];
let repo;

const git = (...args) => {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
const xme = (...args) => {
  const result = spawnSync('node', [CLI, ...args, '--json'], { cwd: repo, encoding: 'utf8' });
  return { code: result.status, stderr: result.stderr, json: result.stdout ? JSON.parse(result.stdout) : null };
};
const commit = (files, message = 'attempt') => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  git('add', '-A');
  git('commit', '-qm', message);
};
const work = (ms, value = 'right') => `setTimeout(() => require('fs').writeFileSync('.xm/out', '${value}'), ${ms});\n`;
const init = (...extra) => xme('init', '--target', 'work', '--goal', '2x', '--measure', 'mkdir -p .xm && node work.js', '--check', 'node check.js', '--protect', 'check.js', ...extra);

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'xm-extreme-'));
  roots.push(repo);
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  commit({ '.gitignore': '.xm/\n', 'work.js': work(0), 'check.js': "process.exit(require('fs').readFileSync('.xm/out', 'utf8') === 'right' ? 0 : 1);\n" }, 'base');
});
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

describe('judge', () => {
  test('keeps a candidate whose every run beats the best', () => {
    expect(judge([100, 104, 110], [50, 52, 60]).keep).toBe(true);
  });
  test('rejects overlapping runs even when the median improves', () => {
    expect(judge([100, 104, 110], [80, 82, 101]).keep).toBe(false);
  });
  test('needs a larger gain when there is only one run', () => {
    expect(judge([100], [80]).keep).toBe(false);
    expect(judge([100], [60]).keep).toBe(true);
  });
});

test('parseGoal accepts only a multiplier above 1', () => {
  expect(parseGoal('100x')).toBe(100);
  for (const bad of ['100', '1x', '0x', 'fast', `${'9'.repeat(400)}x`, undefined]) expect(() => parseGoal(bad)).toThrow('--goal');
});

test('three rejected attempts in a row end the loop with an audit', () => {
  const best = { commit: 'a', times: [100] };
  const run = { goal: 100, baseline: best, best, attempts: [{ verdict: 'revert' }, { verdict: 'revert' }] };
  expect(summarize(run).next).toBe('continue');
  run.attempts.push({ verdict: 'revert' });
  expect(summarize(run).next).toBe('audit');
  run.audit = { commit: 'a', ok: true };
  expect(summarize(run).next).toBe('stop');
});

describe('xm extreme', () => {
  test('separate runs receive distinct ids even in one tick', () => {
    expect(new Set(Array.from({ length: 100 }, () => newId())).size).toBe(100);
  });

  test('deleting a protected file records a rejection with a recovery command', () => {
    expect(init('--runs', '1').code).toBe(0);
    git('rm', 'check.js');
    git('commit', '-qm', 'deleted check');
    const result = xme('measure', '--note', 'deleted check');
    expect(result.json?.attempt?.verdict).toBe('revert');
    expect(result.json.revert_command).toBeTruthy();
  });
  test('keeps a faster commit, then audits it', () => {
    commit({ 'work.js': work(4000) }, 'slow base');
    expect(init('--runs', '1').code).toBe(0);
    commit({ 'work.js': work(0) });
    const measured = xme('measure', '--note', 'no wait');
    expect(measured.code).toBe(0);
    expect(measured.json).toMatchObject({ goal_met: true, next: 'audit', best_commit: git('rev-parse', 'HEAD') });
    expect(xme('audit', '--cmd', 'exit 1')).toMatchObject({ code: 3, json: { audit: 'failed' } });
    expect(xme('audit', '--cmd', 'true')).toMatchObject({ code: 0, json: { audit: 'passed', next: 'stop' } });
  }, 20_000);

  test('rejects a faster commit with a wrong result, and audit accepts the reverted tree', () => {
    init('--runs', '1');
    commit({ 'work.js': work(0, 'wrong') });
    const measured = xme('measure', '--note', 'wrong result');
    expect(measured.code).toBe(3);
    expect(measured.json.attempt.reason).toContain('check after run 1 failed');
    expect(xme('audit', '--cmd', 'true').stderr).toContain('revert the rejected attempts first');
    expect(spawnSync(measured.json.revert_command, { cwd: repo, shell: true }).status).toBe(0);
    expect(xme('audit', '--cmd', 'true').code).toBe(0);
  }, 20_000);

  test('rejects a commit that edits a protected path without timing it', () => {
    init('--runs', '1');
    commit({ 'work.js': work(0, 'wrong'), 'check.js': 'process.exit(0);\n' });
    const measured = xme('measure', '--note', 'edited the check');
    expect(measured.code).toBe(3);
    expect(measured.json.attempt).toMatchObject({ times: [], reason: 'a protected path changed: check.js' });
  }, 20_000);

  test('rejects a run whose command edits a tracked file', () => {
    init('--runs', '1');
    commit({ 'work.js': `${work(0)}require('fs').appendFileSync('check.js', '// edited');\n` });
    const measured = xme('measure', '--note', 'edits the check while running');
    expect(measured.code).toBe(3);
    expect(measured.json.attempt.reason).toContain('the command changed the working tree');
  }, 20_000);

  test('the revert command restores the best tree after a merge commit and keeps uncommitted work', () => {
    init('--runs', '1');
    const best = git('rev-parse', 'HEAD^{tree}');
    const main = git('branch', '--show-current');
    git('checkout', '-qb', 'side');
    commit({ 'added.js': '' });
    git('checkout', '-q', main);
    commit({ 'work.js': work(0, 'wrong') });
    git('merge', '-q', '--no-edit', 'side');
    const measured = xme('measure', '--note', 'merged attempt');
    expect(measured.code).toBe(3);
    const revert = () => spawnSync(measured.json.revert_command, { cwd: repo, shell: true }).status;
    writeFileSync(join(repo, 'work.js'), 'unsaved work');
    expect(revert()).toBe(1);
    expect(readFileSync(join(repo, 'work.js'), 'utf8')).toBe('unsaved work');
    git('checkout', '--', 'work.js');
    expect(revert()).toBe(0);
    expect(git('rev-parse', 'HEAD^{tree}')).toBe(best);
    expect(xme('audit', '--cmd', 'true').code).toBe(0);
  }, 20_000);

  test('the revert command stops when a restored file would replace an untracked or ignored one', () => {
    mkdirSync(join(repo, 'dir.tmp'));
    commit({ 'gone.js': 'old', 'gone.tmp': 'old', 'dir.tmp/inner.js': 'old' });
    init('--runs', '1');
    rmSync(join(repo, 'gone.js'));
    rmSync(join(repo, 'gone.tmp'));
    rmSync(join(repo, 'dir.tmp'), { recursive: true });
    commit({ 'work.js': work(0, 'wrong'), '.gitignore': '.xm/\n*.tmp\n' });
    const { revert_command: command } = xme('measure', '--note', 'deleted files').json;
    const revert = () => spawnSync(command, { cwd: repo, shell: true }).status;
    for (const name of ['gone.js', 'gone.tmp']) {
      writeFileSync(join(repo, name), 'draft');
      expect(revert()).not.toBe(0);
      expect(readFileSync(join(repo, name), 'utf8')).toBe('draft');
      rmSync(join(repo, name));
    }
    mkdirSync(join(repo, 'gone.js'));
    writeFileSync(join(repo, 'gone.js', 'draft.tmp'), 'draft');
    expect(revert()).not.toBe(0);
    expect(readFileSync(join(repo, 'gone.js', 'draft.tmp'), 'utf8')).toBe('draft');
    rmSync(join(repo, 'gone.js'), { recursive: true });
    writeFileSync(join(repo, 'dir.tmp'), 'draft');
    expect(revert()).not.toBe(0);
    expect(readFileSync(join(repo, 'dir.tmp'), 'utf8')).toBe('draft');
    rmSync(join(repo, 'dir.tmp'));
    expect(revert()).toBe(0);
    expect(readFileSync(join(repo, 'gone.tmp'), 'utf8')).toBe('old');
  }, 20_000);

  test('audit refuses the commands that the attempts were scored with', () => {
    init('--runs', '1');
    expect(xme('audit', '--cmd', ' node check.js ')).toMatchObject({ code: 2 });
    expect(xme('status').json.audit).toBe('missing');
  }, 20_000);

  test('refuses uncommitted work, an unchanged HEAD, and an invalid baseline', () => {
    init('--runs', '1');
    expect(xme('measure', '--note', 'same').stderr).toContain('current best commit');
    writeFileSync(join(repo, 'work.js'), work(1));
    expect(xme('measure', '--note', 'dirty').stderr).toContain('uncommitted changes');
    commit({ 'work.js': work(0, 'wrong') });
    expect(init().stderr).toContain('the baseline is not valid');
  }, 20_000);

  test('refuses a repository that tracks .xm', () => {
    commit({ '.gitignore': '' });
    expect(init().stderr).toContain('add .xm/ to .gitignore');
    commit({ '.gitignore': '.xm/extreme/run.json\n' });
    expect(init().stderr).toContain('add .xm/ to .gitignore');
  });

  test('reports usage errors with exit code 2', () => {
    expect(xme('init', '--target', 'x').code).toBe(2);
    expect(xme('measure', '--nope').code).toBe(2);
    expect(xme('launch').code).toBe(2);
  });
});

describe('audit --broken', () => {
  const broken = (text) => {
    writeFileSync(join(repo, 'work.js'), text);
    const patch = git('diff') + '\n';
    git('checkout', '--', 'work.js');
    writeFileSync(join(repo, '.xm', 'broken.patch'), patch);
    return '.xm/broken.patch';
  };
  const audit = (cmd, ...patches) => xme('audit', '--cmd', cmd, ...patches.flatMap((patch) => ['--broken', patch]));

  test('passes only when the audit fails on the broken version', () => {
    init('--runs', '1');
    const patch = broken(work(0, 'wrong'));
    const blind = audit('mkdir -p .xm && node work.js && test -f .xm/out', patch);
    expect(blind).toMatchObject({ code: 3, json: { audit: 'failed' } });
    expect(blind.json.audit_result.error).toContain('passes on the broken version .xm/broken.patch');
    const sees = audit('mkdir -p .xm && node work.js && grep -q right .xm/out', patch);
    expect(sees).toMatchObject({ code: 0, json: { audit: 'passed', audit_result: { broken: [patch] } } });
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
  }, 20_000);

  test('every broken version has to fail the audit', () => {
    init('--runs', '1');
    const seen = broken(work(0, 'wrong'));
    const missed = '.xm/missed.patch';
    const text = readFileSync(join(repo, seen), 'utf8');
    writeFileSync(join(repo, missed), text.replace("'wrong'", "'right!'"));
    const result = audit('mkdir -p .xm && node work.js && ! grep -q wrong .xm/out', seen, missed);
    expect(result.code).toBe(3);
    expect(result.json.audit_result.error).toContain(`passes on the broken version ${missed}`);
  }, 20_000);

  for (const [name, protect] of [['a relative path', () => 'guard'], ['an absolute path', () => join(repo, ' sub', 'guard')]]) {
    test(`refuses a patch that adds a file under a protected directory, named by ${name} from a subdirectory`, () => {
      const sub = join(repo, ' sub');
      mkdirSync(join(sub, 'guard'), { recursive: true });
      commit({ ' sub/guard/a.txt': 'a\n' });
      const inSub = (...args) => spawnSync('node', [CLI, ...args, '--json'], { cwd: sub, encoding: 'utf8' });
      const patchOf = (file) => {
        writeFileSync(join(repo, file), 'x\n');
        git('add', '-N', file);
        writeFileSync(join(repo, '.xm', 'broken.patch'), git('diff') + '\n');
        git('rm', '-qf', '--cached', file);
        rmSync(join(repo, file));
        return join(repo, '.xm', 'broken.patch');
      };
      const started = inSub('init', '--target', 'w', '--goal', '2x', '--measure', 'true', '--check', 'true ', '--protect', protect(), '--runs', '1');
      expect(started.status, started.stderr).toBe(0);
      const refused = inSub('audit', '--cmd', 'exit 0', '--broken', patchOf(' sub/guard/stop'));
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('edits the checker  sub/guard/stop');
      const allowed = inSub('audit', '--cmd', 'test ! -e " sub/other"', '--broken', patchOf(' sub/other'));
      expect(allowed.status, allowed.stderr + allowed.stdout).toBe(0);
    }, 20_000);
  }

  test('an audit that cannot run in a clean checkout does not count as one that saw the defect', () => {
    init('--runs', '1');
    writeFileSync(join(repo, '.xm', 'audit.js'), '');
    const result = audit('node .xm/audit.js', broken(work(0, 'wrong')));
    expect(result.code).toBe(3);
    expect(result.json.audit_result.error).toContain('fails in a clean checkout');
  }, 20_000);

  test('refuses a patch that breaks a protected path instead of the implementation', () => {
    init('--runs', '1');
    writeFileSync(join(repo, 'check.js'), 'process.exit(1);\n');
    writeFileSync(join(repo, '.xm', 'broken.patch'), git('diff') + '\n');
    git('checkout', '--', 'check.js');
    const result = audit('true', '.xm/broken.patch');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('edits the checker check.js');
  }, 20_000);
});

describe('smaller', () => {
  const start = () => xme('init', '--mode', 'smaller', '--target', 'app', '--goal', '50%', '--scope', 'app.js', '--check', 'node check.js', '--protect', 'check.js');
  const long = 'const a = 1;\nconst b = 2;\nconst c = a + b;\nmodule.exports = c;\n';
  beforeEach(() => commit({ 'app.js': long, 'check.js': "process.exit(require('./app.js') === 3 ? 0 : 1);\n" }));

  test('the count ignores names, spacing, comments, and punctuation style, but not text inside strings', () => {
    expect(tokensIn('const total = 1; // note\n/* more */')).toBe(tokensIn('const t=1;'));
    expect(tokensIn('if (a === b) { f([1, 2,]); }')).toBe(tokensIn('if(a===b)f([1,2])'));
    expect(tokensIn('x = -y')).toBe(tokensIn('x=-y'));
    expect(tokensIn('x("http://a")')).toBeGreaterThan(tokensIn('x("a")'));
    expect(tokensIn('run a # note', '.sh')).toBe(2);
    expect(tokensIn('echo $#', '.sh')).toBe(3);
  });
  test('parseReduction accepts only a percentage between 0 and 100', () => {
    expect(parseReduction('50%')).toBe(0.5);
    for (const bad of ['50', '0%', '100%', '2x', undefined]) expect(() => parseReduction(bad)).toThrow('--goal');
  });
  test('keeps fewer tokens and rejects a wrong result', () => {
    expect(start().code).toBe(0);
    commit({ 'app.js': 'module.exports = 3;\n' });
    expect(xme('measure', '--note', 'constant')).toMatchObject({ code: 0, json: { goal_met: true, next: 'audit' } });
    commit({ 'app.js': '' });
    expect(xme('measure', '--note', 'empty').json.attempt.reason).toContain('check failed');
  }, 20_000);
  test('code moved out of the scope still counts', () => {
    start();
    commit({ 'app.js': "module.exports = require('./moved.js');\n", 'moved.js': long });
    const measured = xme('measure', '--note', 'moved');
    expect(measured.code).toBe(3);
    expect(measured.json.attempt.reason).toContain('did not go down');
  }, 20_000);
  test('code removed outside the scope neither counts nor hides code moved there', () => {
    commit({ 'other.js': long, 'third.js': long });
    start();
    commit({ 'other.js': '' });
    expect(xme('measure', '--note', 'unrelated')).toMatchObject({ code: 3, json: { reduction: 0, goal_met: false } });
    commit({ 'app.js': "module.exports = require('./third.js');\n", 'third.js': `${long}${long.replace(/\b([abc])\b/g, '$12')}` });
    expect(xme('measure', '--note', 'moved behind a removal').code).toBe(3);
  }, 20_000);
  test('a renamed file counts only when it leaves the scope', () => {
    commit({ 'other.js': `${long}// other` });
    start();
    git('mv', 'other.js', 'renamed.js');
    commit({ 'app.js': 'module.exports = 3;\n' });
    expect(xme('measure', '--note', 'renamed outside').code).toBe(0);
    git('mv', 'app.js', 'left.js');
    commit({ 'check.js': "process.exit(0);\n" });
    const run = xme('init', '--mode', 'smaller', '--target', 'left', '--goal', '50%', '--scope', 'left.js', '--check', 'true', '--protect', 'check.js');
    git('mv', 'left.js', 'gone.js');
    commit({});
    expect(xme('measure', '--note', 'renamed out')).toMatchObject({ code: 3, json: { attempt: { times: [run.json.baseline_tokens] } } });
  }, 20_000);
  test('a reduction equal to the goal meets it', () => {
    for (let n = 1; n < 100; n++) {
      const run = (left) => summarize({ mode: 'smaller', goal: parseReduction(`${n}%`), baseline: { times: [100] }, best: { commit: 'b', times: [left] }, attempts: [] });
      expect(run(100 - n).goal_met).toBe(true);
      expect(run(101 - n).goal_met).toBe(false);
    }
  });
});

describe('break', () => {
  test('needs three hits and a clean control', () => {
    expect(judgeBreak({ hits: 3, controlFailures: 0 }).verdict).toBe('reproduced');
    expect(judgeBreak({ hits: 2, controlFailures: 0 }).verdict).toBe('unconfirmed');
    expect(judgeBreak({ hits: 10, controlFailures: 1 }).verdict).toBe('unconfirmed');
  });
  test('records the verdict of each claim', () => {
    xme('open', '--mode', 'break', '--target', 'app');
    const claim = (stress, control) => xme('try', '--claim', 'c', '--stress', stress, '--control', control, '--expect', 'LOST', '--runs', '3');
    expect(claim('echo LOST; exit 1', 'true')).toMatchObject({ code: 0, json: { claim: { verdict: 'reproduced' } } });
    expect(claim('echo LOST; exit 1', 'exit 1')).toMatchObject({ code: 3, json: { claim: { verdict: 'unconfirmed' } } });
    expect(claim('echo other; exit 1', 'true').json.claim.evidence).toMatchObject({ hits: 0, other_failures: 3 });
    expect(xme('status').json.verdicts).toEqual({ reproduced: 1, unconfirmed: 2 });
    expect(xme('measure', '--note', 'x')).toMatchObject({ code: 2 });
  }, 20_000);
  test('claims that finish together are all recorded', async () => {
    const { id } = xme('open', '--mode', 'break', '--target', 'app').json;
    const args = ['try', '--id', id, '--stress', 'echo LOST; exit 1', '--control', 'sleep 0.2', '--expect', 'LOST', '--runs', '3'];
    const codes = await Promise.all(['a', 'b', 'c', 'd'].map((claim) => new Promise((done) => spawn('node', [CLI, ...args, '--claim', claim], { cwd: repo, stdio: 'ignore' }).on('exit', done))));
    expect(codes).toEqual([0, 0, 0, 0]);
    expect(xme('status', '--id', id).json.history.map((entry) => entry.claim).sort()).toEqual(['a', 'b', 'c', 'd']);
  }, 20_000);
  test('a timeout is not the symptom, and it stops every process of the command', async () => {
    xme('open', '--mode', 'break', '--target', 'app');
    const stress = 'echo LOST; (sleep 2; echo late >> .xm/late) & wait';
    const tried = xme('try', '--claim', 'c', '--stress', stress, '--control', 'true', '--expect', 'LOST', '--runs', '3', '--timeout-ms', '300');
    expect(tried.json.claim).toMatchObject({ verdict: 'unconfirmed', evidence: { hits: 0, other_failures: 3 } });
    await Bun.sleep(2500);
    expect(existsSync(join(repo, '.xm', 'late'))).toBe(false);
  }, 20_000);
  test('a process left behind by a finished command does not reach the next run', async () => {
    xme('open', '--mode', 'break', '--target', 'app');
    const control = '(sleep 1; echo late >> .xm/late) >/dev/null 2>&1 &';
    expect(xme('try', '--claim', 'c', '--stress', 'true', '--control', control, '--expect', 'LOST', '--runs', '3').json.claim.evidence.control_failures).toBe(0);
    await Bun.sleep(1300);
    expect(existsSync(join(repo, '.xm', 'late'))).toBe(false);
  }, 20_000);
  test('text that a crash report quotes from the script is not the symptom', () => {
    xme('open', '--mode', 'break', '--target', 'app');
    writeFileSync(join(repo, '.xm', 'stress.js'), "if (missing() === 1) throw new Error('LOST');\n");
    const claim = (stress) => xme('try', '--claim', 'c', '--stress', stress, '--control', 'true', '--expect', 'LOST', '--runs', '3').json.claim.verdict;
    expect(claim('node .xm/stress.js')).toBe('unconfirmed');
    writeFileSync(join(repo, '.xm', 'stress'), "if (missing() === 1) throw new Error('LOST');\n");
    expect(claim('node .xm/stress')).toBe('unconfirmed');
    expect(claim('cd .xm && node stress')).toBe('unconfirmed');
    writeFileSync(join(repo, '.xm', 'stress.js'), "throw new Error('LOST');\n");
    expect(claim('node .xm/stress.js')).toBe('reproduced');
  }, 20_000);
});

describe('recheck', () => {
  const attempt = (claim, stress, control = 'true') => xme('try', '--claim', claim, '--stress', stress, '--control', control, '--expect', 'LOST', '--runs', '3');
  const setup = () => {
    commit({ 'a.txt': 'LOST\n', 'b.txt': 'LOST\n' });
    return xme('open', '--mode', 'break', '--target', 'app').json.id;
  };

  test('tells a fixed claim from one that still fails, and leaves the other claims alone', () => {
    setup();
    // A line that a named file holds does not count as the symptom, so this prints another one.
    const shows = (file) => `grep -q LOST ${file} && { echo saw LO''ST; exit 1; }; true`;
    expect(attempt('a', shows('a.txt')).code).toBe(0);
    expect(attempt('b', shows('b.txt')).code).toBe(0);
    expect(attempt('never', 'true').code).toBe(3);
    commit({ 'a.txt': 'kept\n' }, 'fix a');
    const first = xme('recheck');
    expect(first.code).toBe(3);
    expect(first.json.rechecked.map(({ claim, verdict }) => [claim, verdict])).toEqual([['a', 'fixed'], ['b', 'still_failing']]);
    expect(first.json).toMatchObject({ claims: 3, verdicts: { reproduced: 2, unconfirmed: 1 }, rechecks: { fixed: 1, still_failing: 1 } });
    commit({ 'b.txt': 'kept\n' }, 'fix b');
    expect(xme('recheck', '--claim', 'b')).toMatchObject({ code: 0, json: { rechecks: { fixed: 1, outdated: 1 } } });
    expect(spawnSync('node', [CLI, 'status'], { cwd: repo, encoding: 'utf8' }).stdout).toContain('2 reproduced, 1 unconfirmed; rechecked: 1 outdated, 1 fixed');
    const history = xme('status').json.history;
    expect(history[1].recheck).toMatchObject({ verdict: 'fixed', commit: git('rev-parse', 'HEAD'), runs: 6, hits: 0 });
    expect(history[1].verdict).toBe('reproduced');
  }, 20_000);

  test('a rare symptom gets more runs than it was recorded with', () => {
    expect(recheckRuns({ runs: 100, hits: 3 })).toBe(174);
    expect(recheckRuns({ runs: 10, hits: 3 })).toBe(18);
    expect(recheckRuns({ runs: 10, hits: 10 })).toBe(10);
  });

  test('claims with the same text and other commands are all run again, and early stops report the real count', () => {
    setup();
    const shows = (file) => `grep -q LOST ${file} && { echo saw LO''ST; exit 1; }; true`;
    attempt('same', shows('a.txt'));
    attempt('same', shows('b.txt'));
    attempt('same', shows('b.txt'));
    commit({ 'b.txt': 'kept\n' }, 'fix b only');
    const result = xme('recheck');
    expect(result.code).toBe(3);
    expect(result.json.rechecked.map(({ verdict, runs }) => [verdict, runs])).toEqual([['still_failing', 1], ['fixed', 6]]);
  }, 20_000);

  test('a verdict from another commit is not counted as the current state', () => {
    setup();
    const shows = (file) => `grep -q LOST ${file} && { echo saw LO''ST; exit 1; }; true`;
    attempt('a', shows('a.txt'));
    attempt('b', shows('b.txt'));
    commit({ 'a.txt': 'kept\n' }, 'fix a');
    expect(xme('recheck', '--claim', 'a').json.rechecks).toEqual({ fixed: 1 });
    commit({ 'a.txt': 'LOST\n', 'b.txt': 'kept\n' }, 'fix b, break a');
    expect(xme('recheck', '--claim', 'b').json.rechecks).toEqual({ fixed: 1, outdated: 1 });
  }, 20_000);

  test('another failure or a failed control is not a fix', () => {
    setup();
    const shows = (file) => `grep -q LOST ${file} && { echo saw LO''ST; exit 1; }; grep -q kept ${file}`;
    attempt('other', shows('a.txt'));
    attempt('control', shows('b.txt'), '! grep -q gone b.txt');
    commit({ 'a.txt': 'crash\n', 'b.txt': 'gone\n' }, 'bad fix');
    const result = xme('recheck');
    expect(result.code).toBe(3);
    expect(result.json.rechecked.map(({ verdict }) => verdict)).toEqual(['inconclusive', 'inconclusive']);
  }, 20_000);

  test('needs a new commit and a reproduced claim', () => {
    setup();
    expect(xme('recheck').stderr).toContain('no reproduced claim');
    attempt('a', "echo LO''ST; exit 1");
    expect(xme('recheck').stderr).toContain('commit the fix first');
    expect(xme('recheck', '--claim', 'z').stderr).toContain('no reproduced claim');
  }, 20_000);
});

describe('bugs', () => {
  const property = (body) => `const abs = require('./abs.js');\n${body}\n`;
  const attempt = (fix) => xme('try', '--case', fix, '--tests', 'prop.js', '--cmd', 'node prop.js', '--expect', 'PROPERTY');
  test('accepts only a test that fails on the bug for the stated reason', () => {
    commit({ 'abs.js': 'module.exports = (n) => n;\n' }, 'feature');
    commit({ 'abs.js': 'module.exports = (n) => (n < 0 ? -n : n);\n' }, 'fix abs');
    const fix = git('rev-parse', 'HEAD');
    expect(xme('open', '--mode', 'bugs', '--target', 'abs', '--case', fix).json.open_cases).toEqual([fix]);
    commit({ 'prop.js': property('') });
    expect(attempt(fix).json.claim.reason).toContain('passes on the code before the fix');
    commit({ 'prop.js': property("if (abs(-1) !== 1) throw new Error('load');") });
    expect(attempt(fix).json.claim.reason).toContain('without the expected text');
    commit({ 'prop.js': property("for (let n = -9; n < 9; n++) if (abs(n) < 0) { console.log('PROPERTY', n); process.exit(1); }") });
    expect(attempt(fix)).toMatchObject({ code: 0, json: { claim: { verdict: 'caught' }, caught: 1, open_cases: [] } });
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
  }, 20_000);
  test.each(['node prop.js', 'bun prop.js'])('the assertion quoted in a crash of %s is not a caught bug', (cmd) => {
    commit({ 'abs.js': 'module.exports = {};\n' }, 'feature');
    commit({ 'abs.js': 'module.exports = { abs: Math.abs };\n' }, 'fix');
    const fix = git('rev-parse', 'HEAD');
    xme('open', '--mode', 'bugs', '--target', 'abs', '--case', fix);
    commit({ 'prop.js': "const lib = require('./abs.js');\nif (lib.abs(-1) !== 1) throw new Error('PROPERTY');\n" });
    const tried = xme('try', '--case', fix, '--tests', 'prop.js', '--cmd', cmd, '--expect', 'PROPERTY');
    expect(tried.json.claim).toMatchObject({ verdict: 'missed', reason: expect.stringContaining('without the expected text') });
  }, 20_000);
  test.each(['SIGTERM', 'SIGINT'])('%s stops the command and removes the temporary checkout', async (signal) => {
    commit({ 'abs.js': '1' }, 'fix');
    const fix = git('rev-parse', 'HEAD');
    xme('open', '--mode', 'bugs', '--target', 'abs', '--case', fix);
    const cmd = `echo up > ${join(repo, '.xm', 'up')}; sleep 2; echo late > ${join(repo, '.xm', 'late')}`;
    const child = spawn('node', [CLI, 'try', '--case', fix, '--tests', 'abs.js', '--cmd', cmd, '--expect', 'X'], { cwd: repo, stdio: 'ignore' });
    const exited = new Promise((done) => child.on('exit', (code) => done(code)));
    while (!existsSync(join(repo, '.xm', 'up'))) await Bun.sleep(20);
    child.kill(signal);
    expect(await exited).toBe(signal === 'SIGINT' ? 130 : 143);
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
    await Bun.sleep(2300);
    expect(existsSync(join(repo, '.xm', 'late'))).toBe(false);
    expect(xme('status').json.claims).toBe(0);
  }, 20_000);
});

describe('prove', () => {
  const checker = `const f = require('./clamp.js');
let counterexample = null;
for (let n = -5; n < 5 && counterexample === null; n++) { console.log(JSON.stringify({ case: n })); if (f(n) < 0) counterexample = n; }
console.log(JSON.stringify({ counterexample }));
process.exit(counterexample === null ? 0 : 1);
`;
  const claim = (domain, patch = '.xm/broken.patch') => xme('try', '--claim', 'never negative', '--domain', domain, '--cmd', 'node verify.js', '--checker', 'verify.js', '--broken', patch);
  const breakWith = (file, text) => {
    writeFileSync(join(repo, file), text);
    writeFileSync(join(repo, '.xm', 'broken.patch'), `${git('diff')}\n`);
    git('checkout', '--', file);
  };
  beforeEach(() => {
    commit({ 'clamp.js': 'module.exports = (n) => Math.max(0, n);\n', 'verify.js': checker });
    xme('open', '--mode', 'prove', '--target', 'clamp');
  });

  test('proves a full domain only when the checker catches a broken version', () => {
    breakWith('clamp.js', 'module.exports = (n) => n;\n');
    expect(claim('10')).toMatchObject({ code: 0, json: { claim: { verdict: 'proved' } } });
    expect(claim('11').json.claim).toMatchObject({ verdict: 'unproven', reason: 'the checker covered 10 different cases, and the domain has 11' });
    breakWith('clamp.js', 'module.exports = (n) => Math.max(1, n);\n');
    expect(claim('10').json.claim.reason).toContain('its pass proves nothing');
    breakWith('verify.js', '');
    expect(claim('10').stderr).toContain('edits the checker');
  }, 20_000);
  test('a repeated input does not fill the domain', () => {
    commit({ 'verify.js': checker.replace('{ case: n }', '{ case: Math.abs(n) }') });
    breakWith('clamp.js', 'module.exports = (n) => n;\n');
    expect(claim('10').json.claim).toMatchObject({ verdict: 'unproven', reason: 'the checker covered 6 different cases, and the domain has 10' });
  }, 20_000);
  test('reports a repeatable counterexample', () => {
    breakWith('clamp.js', 'module.exports = (n) => n;\n');
    commit({ 'clamp.js': 'module.exports = (n) => n;\n' });
    expect(claim('10')).toMatchObject({ code: 0, json: { claim: { verdict: 'counterexample', evidence: { counterexample: -5 } } } });
  }, 20_000);
  test('parseReport counts different cases and takes the last result', () => {
    expect(parseReport('log\n{"case":1}\n{"case":1}\n{"case":[2]}\n{"case":{"a":0,"b":{"c":1,"d":2}}}\n{"case":{"b":{"d":2,"c":1},"a":0}}\n{"counterexample":null}\nnull\ndone')).toEqual({ checked: 3, counterexample: null });
    expect(parseReport('{"case":1}')).toBeNull();
    expect(parseReport('{"checked":1,"counterexample":null}')).toEqual({ checked: 0, counterexample: null });
  });
});
