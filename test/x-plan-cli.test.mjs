import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const CLI = join(import.meta.dirname, '..', 'x-plan', 'lib', 'x-plan-cli.mjs');
const run = (args, stdin, env = {}, cwd = import.meta.dirname) => spawnSync('node', [CLI, ...args], { cwd, input: stdin, encoding: 'utf8', env: { ...process.env, ...env } });
const userQuestion = (id, fields = {}) => ({ id, text: 'Format?', kind: 'user_owned', status: 'open', answer: null, recommended_default: 'JSON', origin: 'design_choice', ...fields });

describe('x-plan CLI', () => {
  test('shows a readable plan and persists a parseable artifact by default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-'));
    try {
      const r = run(['- Add export\n- Add tests'], undefined, {}, dir);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('# Plan: Add export');
      expect(r.stdout).toContain('## Implementation plan');
      expect(r.stdout.trim().startsWith('{')).toBe(false);
      const names = readdirSync(join(dir, '.xm', 'plan'));
      expect(names).toHaveLength(1);
      const out = JSON.parse(readFileSync(join(dir, '.xm', 'plan', names[0]), 'utf8'));
      expect(out.requirements).toHaveLength(2);
      expect(out.executable).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('auto-selects Standard for quality while keeping Quick and Ultra explicit', () => {
    const quick = run(['--recommend', '--json', 'Update test/x-plan-cli.test.mjs to cover the local mode selector without changing public contracts']);
    expect(quick.status).toBe(0);
    expect(JSON.parse(quick.stdout)).toMatchObject({ action: 'select-mode', mode: 'standard', source: 'auto', confirmation_required: false });

    const risky = run(['--recommend', '--json', 'Migrate the public API schema and deploy the breaking change']);
    expect(risky.status).toBe(0);
    expect(JSON.parse(risky.stdout)).toMatchObject({ mode: 'standard', confidence: 'high', confirmation_required: false });

    const ambiguous = run(['--recommend', '--json', 'Improve it']);
    expect(JSON.parse(ambiguous.stdout)).toMatchObject({ mode: 'standard', confidence: 'low', confirmation_required: true });
  });

  test('explicit mode and exact models override recommendations', () => {
    const standard = run(['--recommend', '--json', '--mode', 'standard', 'Update docs/README.md locally']);
    expect(JSON.parse(standard.stdout)).toMatchObject({ mode: 'standard', source: 'explicit' });
    const ultra = run(['--recommend', '--json', '--models', 'model-a,model-b', 'Update docs/README.md locally']);
    expect(JSON.parse(ultra.stdout)).toMatchObject({ mode: 'ultra', source: 'explicit_models' });
  });

  test('recommend resumes a persisted session mode without another selection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-recommend-session-'));
    try {
      const session = join(dir, '.xm', 'plan', 'existing');
      mkdirSync(session, { recursive: true });
      writeFileSync(join(session, 'manifest.json'), JSON.stringify({ mode: 'standard' }));
      const resumed = run(['--recommend', '--session', 'existing', '--json', 'Improve it'], undefined, {}, dir);
      expect(resumed.status).toBe(0);
      expect(JSON.parse(resumed.stdout)).toMatchObject({ mode: 'standard', source: 'session', confirmation_required: false });
      const missing = run(['--recommend', '--session', '../escape', '--json', 'Improve it'], undefined, {}, dir);
      expect(missing.status).toBe(2);
      expect(JSON.parse(missing.stdout).errors[0].message).toContain('plan session must stay under .xm/plan');
      const explicit = run(['--recommend', '--mode', 'quick', '--session', '../escape', '--json', 'Improve it'], undefined, {}, dir);
      expect(explicit.status).toBe(0);
      expect(JSON.parse(explicit.stdout)).toMatchObject({ mode: 'quick', source: 'explicit' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('recommend rejects validate and persist machine-operation combinations', () => {
    for (const operation of ['--validate', '--persist']) {
      const result = run(['--recommend', operation, '--json', '{"schema_version":1}']);
      expect(result.status).toBe(2);
      expect(JSON.parse(result.stdout).errors[0].message).toContain('--recommend cannot be combined');
    }
  });

  test('accepts stdin and file inputs', () => {
    const stdin = run(['--json', '--no-save'], '- One\n- Two');
    expect(JSON.parse(stdin.stdout).provenance.source).toBe('stdin');
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-'));
    try { const file = join(dir, 'req.txt'); writeFileSync(file, '- File req'); const r = run(['--file', file, '--json', '--pretty', '--no-save']); expect(JSON.parse(r.stdout).provenance.source).toBe('file'); expect(r.stdout.split('\n').length).toBeGreaterThan(2); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('validate mode uses exit 2 for JSON parse and 1 for schema failure', () => {
    expect(run(['--validate'], '{').status).toBe(2);
    const r = run(['--validate'], '{}'); expect(r.status).toBe(1); expect(r.stdout).toContain('[plan.missing_field]');
  });
  test('--help and -h print the usage and exit 0', () => {
    for (const flag of ['--help', '-h']) {
      const r = run([flag]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Usage: xm plan');
      for (const option of ['--recommend', '--persist', '--session', '--mode', '--file', '--evidence', '--questions', '--critique', '--validate', '--no-save', '--json']) expect(r.stdout).toContain(option);
    }
  });
  test('requirements text given to --persist says that a PlanEnvelope JSON is expected', () => {
    const r = run(['--persist', '--mode', 'standard', '--no-save'], 'goal line one\n');
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('[plan.invalid_json]');
    expect(r.stdout).toContain('status "incomplete" and executable false');
  });
  test('an unknown status names the values a plan can use', () => {
    const envelope = { schema_version: 1, status: 'needs_clarification', executable: false, goal: 'g', requirements: [], assumptions: [], decision: {}, tasks: [], steps: [], validation: {}, disagreements: [], unresolved_questions: ['q'], provenance: {} };
    const r = run(['--validate'], JSON.stringify(envelope));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('invalid status "needs_clarification"; status must be complete or incomplete');
  });
  test('an incomplete envelope with requirements and no tasks yet persists, with the gap as a warning', () => {
    const envelope = { schema_version: 1, status: 'incomplete', executable: false, goal: 'g', requirements: [{ id: 'R1', text: 'r', priority: 'must' }], assumptions: [], decision: {}, tasks: [], steps: [], validation: { commands: [] }, disagreements: [], unresolved_questions: ['Which format?'], provenance: {} };
    const r = run(['--persist', '--mode', 'standard', '--no-save'], JSON.stringify(envelope));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('[requirement.uncovered]');
    const complete = run(['--validate'], JSON.stringify({ ...envelope, status: 'complete', unresolved_questions: [] }));
    expect(complete.status).toBe(1);
    expect(complete.stdout).toContain('[requirement.uncovered]');
  });
  test('an incomplete envelope persists with --persist --mode standard, as the skill describes', () => {
    const envelope = { schema_version: 1, status: 'incomplete', executable: false, goal: 'g', requirements: [{ id: 'R1', text: 'r', priority: 'must' }], assumptions: [], decision: {}, tasks: [{ id: 'T1', title: 't', requirement_refs: ['R1'], done_criteria: ['d'] }], steps: [['T1']], validation: { commands: [] }, disagreements: [], unresolved_questions: ['Which format?'], provenance: {} };
    const r = run(['--persist', '--mode', 'standard', '--no-save'], JSON.stringify(envelope));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Status: incomplete');
  });
  test('rejects conflicting output flags as JSON', () => {
    const r = run(['--pretty', '--compact', 'x']); expect(r.status).toBe(2); expect(r.stderr).toContain('--pretty and --compact conflict');
  });
  test('keeps machine-readable CLI errors behind --json', () => {
    const r = run(['--json', '--file']);
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout).errors[0].code).toBe('cli.usage');
  });
  test('ultra validates distinct slots before invoking providers', () => {
    const one = run(['--mode', 'ultra', '--models', 'one', 'x']); expect(one.status).toBe(2); expect(one.stderr).toContain('at least 2 distinct');
    const duplicate = run(['--mode', 'ultra', '--models', 'one,one', 'x']); expect(duplicate.status).toBe(2);
  });
  test('ultra runs offline candidates and emits synthesized provenance', () => {
    const stub = join(import.meta.dirname, 'fixtures', 'x-plan-panel-stub.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-ultra-'));
    const session = join(dir, '.xm', 'plan', 'interview');
    const evidence = join(dir, 'evidence.json');
    const questions = join(dir, 'questions.json');
    const seed = run(['--json', '--no-save', 'Build export']);
    writeFileSync(evidence, JSON.stringify({ schema_version: 1, items: [{ kind: 'path', value: 'src/export.mjs', verified: true }] }));
    writeFileSync(questions, JSON.stringify({ schema_version: 2, items: [] }));
    try {
      const initialized = run(['--persist', '--mode', 'standard', '--output', session, '--evidence', evidence, '--questions', questions], seed.stdout, {}, dir);
      expect(initialized.status).toBe(0);
      const r = run(['--mode', 'ultra', '--models', 'model-a,model-critic', '--session', 'interview', '--evidence', evidence, '--questions', questions, '--json', 'Build export'], undefined, { X_PLAN_PANEL_CMD: stub }, dir);
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.provenance.mode).toBe('ultra');
      expect(out.provenance.candidates).toHaveLength(2);
      expect(out.disagreements.some((d) => d.topic === 'decision.selected')).toBe(true);
      expect(readdirSync(join(session, 'candidates'))).toHaveLength(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('ultra rejects missing Standard interview context before providers run', () => {
    const r = run(['--mode', 'ultra', '--models', 'model-a,model-b', 'Build export'], undefined, { X_PLAN_PANEL_CMD: '/missing/provider' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Standard interview session');
  });
  test('persists an existing PlanEnvelope with --persist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-persist-'));
    const input = run(['--json', '--no-save', 'Build export']);
    try {
      const r = run(['--persist'], input.stdout, {}, dir);
      expect(r.status).toBe(0);
      expect(existsSync(join(dir, '.xm', 'plan'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('standard persists a resumable interview session', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-standard-'));
    const envelope = run(['--json', '--no-save', 'Build export']);
    const evidence = join(dir, 'evidence.json');
    const questions = join(dir, 'questions.json');
    const critique = join(dir, 'critique.json');
    writeFileSync(evidence, JSON.stringify({ schema_version: 1, items: [{ kind: 'path', value: 'src/export.mjs', verified: true }] }));
    writeFileSync(questions, JSON.stringify({ schema_version: 2, items: [userQuestion('Q1')] }));
    writeFileSync(critique, JSON.stringify({ schema_version: 1, status: 'not_recorded', findings: [] }));
    try {
      const r = run(['--persist', '--mode', 'standard', '--evidence', evidence, '--questions', questions, '--critique', critique], envelope.stdout, {}, dir);
      expect(r.status).toBe(0);
      const id = readdirSync(join(dir, '.xm', 'plan'))[0];
      const session = join(dir, '.xm', 'plan', id);
      expect(readdirSync(session).sort()).toEqual(['critique.json', 'envelope.json', 'evidence.json', 'manifest.json', 'plan.md', 'questions.json']);
      expect(JSON.parse(readFileSync(join(session, 'manifest.json'), 'utf8')).phase).toBe('clarify');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('standard generation cannot bypass the interview contract', () => {
    const r = run(['--mode', 'standard', 'Build export']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('requires an interviewed PlanEnvelope');
  });
  test('standard refuses executable plans without evidence and passing critique', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-ready-'));
    const plan = {
      schema_version: 1, status: 'complete', executable: true, goal: 'Export',
      requirements: [{ id: 'R1', text: 'Export', priority: 'must' }], assumptions: [],
      decision: { selected: 'Implement', alternatives: [] },
      tasks: [{ id: 'T1', title: 'Implement export', depends_on: [], requirement_refs: ['R1'], expected_files: ['src/export.mjs'], done_criteria: ['Works'] }],
      steps: [['T1']], validation: { commands: ['bun test'], requirement_refs: [] }, disagreements: [], unresolved_questions: [], provenance: {},
    };
    try {
      const r = run(['--persist', '--mode', 'standard'], JSON.stringify(plan), {}, dir);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('repository evidence is required');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('standard resumes the same session as questions are answered', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-resume-'));
    const input = run(['--json', '--no-save', 'Build export']);
    const evidence = join(dir, 'evidence.json');
    const questions = join(dir, 'questions.json');
    const critique = join(dir, 'critique.json');
    writeFileSync(evidence, JSON.stringify({ schema_version: 1, items: [{ kind: 'path', value: 'src/export.mjs', verified: true }] }));
    writeFileSync(questions, JSON.stringify({ schema_version: 2, items: [] }));
    writeFileSync(critique, JSON.stringify({ schema_version: 1, status: 'not_recorded', findings: [] }));
    try {
      const first = run(['--persist', '--mode', 'standard', '--evidence', evidence, '--questions', questions, '--critique', critique], input.stdout, {}, dir);
      expect(first.status).toBe(0);
      const id = readdirSync(join(dir, '.xm', 'plan'))[0];
      const second = run(['--persist', '--mode', 'standard', '--session', id, '--evidence', evidence, '--questions', questions, '--critique', critique], input.stdout, {}, dir);
      expect(second.status).toBe(0);
      expect(readdirSync(join(dir, '.xm', 'plan'))).toEqual([id]);
      expect(JSON.parse(readFileSync(join(dir, '.xm', 'plan', id, 'manifest.json'), 'utf8')).phase).toBe('clarify');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('standard saves every user question in one round', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-questions-'));
    const input = run(['--json', '--no-save', 'Build export']);
    const questions = join(dir, 'questions.json');
    writeFileSync(questions, JSON.stringify({ schema_version: 2, items: Array.from({ length: 5 }, (_, index) => userQuestion('Q' + (index + 1))) }));
    try {
      const r = run(['--persist', '--mode', 'standard', '--questions', questions], input.stdout, {}, dir);
      expect(r.status, r.stderr).toBe(0);
      const id = readdirSync(join(dir, '.xm', 'plan'))[0];
      expect(JSON.parse(readFileSync(join(dir, '.xm', 'plan', id, 'questions.json'), 'utf8')).items).toHaveLength(5);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('standard finalizes an executable plan only with evidence, answers, and passing critique', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-plan-final-'));
    const evidence = join(dir, 'evidence.json');
    const questions = join(dir, 'questions.json');
    const critique = join(dir, 'critique.json');
    const plan = {
      schema_version: 1, status: 'complete', executable: true, goal: 'Export',
      requirements: [{ id: 'R1', text: 'Export', priority: 'must' }], assumptions: [],
      decision: { selected: 'Implement', alternatives: [] },
      tasks: [{ id: 'T1', title: 'Implement export', depends_on: [], requirement_refs: ['R1'], expected_files: ['src/export.mjs'], done_criteria: ['Works'] }],
      steps: [['T1']], validation: { commands: ['bun test'], requirement_refs: [] }, disagreements: [], unresolved_questions: [], provenance: {},
    };
    writeFileSync(evidence, JSON.stringify({ schema_version: 1, items: [{ kind: 'path', value: 'src/export.mjs', verified: true }] }));
    writeFileSync(questions, JSON.stringify({ schema_version: 2, items: [userQuestion('Q1')] }));
    writeFileSync(critique, JSON.stringify({ schema_version: 1, status: 'passed', findings: [] }));
    try {
      const asked = run(['--persist', '--mode', 'standard', '--evidence', evidence, '--questions', questions, '--critique', critique], JSON.stringify({ ...plan, executable: false, status: 'incomplete' }), {}, dir);
      expect(asked.status, asked.stderr).toBe(0);
      const id = readdirSync(join(dir, '.xm', 'plan'))[0];
      writeFileSync(questions, JSON.stringify({ schema_version: 2, items: [userQuestion('Q1', { status: 'answered', answer: 'JSON', default_accepted: true })] }));
      const r = run(['--persist', '--mode', 'standard', '--session', id, '--evidence', evidence, '--questions', questions, '--critique', critique], JSON.stringify(plan), {}, dir);
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(dir, '.xm', 'plan', id, 'manifest.json'), 'utf8')).phase).toBe('finalize');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('x-plan questions schema_version 2', () => {
  const seed = run(['--json', '--no-save', 'Build export']).stdout;
  const sessionWith = (dir, items, version = 2) => {
    const questions = join(dir, 'questions.json');
    writeFileSync(questions, JSON.stringify({ schema_version: version, items }));
    return run(['--persist', '--mode', 'standard', '--questions', questions], seed, {}, dir);
  };
  const resume = (dir, id, items, version = 2) => {
    const questions = join(dir, 'questions.json');
    writeFileSync(questions, JSON.stringify({ schema_version: version, items }));
    return run(['--persist', '--mode', 'standard', '--session', id, '--questions', questions], seed, {}, dir);
  };
  const sessionIds = (dir) => readdirSync(join(dir, '.xm', 'plan'));
  const storedQuestions = (dir, id) => JSON.parse(readFileSync(join(dir, '.xm', 'plan', id, 'questions.json'), 'utf8'));
  const withDir = (fn) => { const dir = mkdtempSync(join(tmpdir(), 'x-plan-q2-')); try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); } };
  const expectRefusedWithoutWrite = (dir, r, ...parts) => {
    expect(r.status).toBe(1);
    for (const part of parts) expect(r.stderr).toContain(part);
    for (const id of sessionIds(dir)) expect(existsSync(join(dir, '.xm', 'plan', id, 'questions.json'))).toBe(false);
  };

  test.each([
    ['user_owned', 'recommended_default', { recommended_default: undefined }],
    ['user_owned', 'recommended_default', { recommended_default: '  ' }],
    ['blocking_unknown', 'recommended_default', { recommended_default: undefined }],
    ['user_owned', 'origin', { origin: undefined }],
    ['blocking_unknown', 'origin', { origin: 'guess' }],
  ])('refuses a %s question without a valid %s', (kind, field, fields) => withDir((dir) => {
    expectRefusedWithoutWrite(dir, sessionWith(dir, [userQuestion('Q7', { kind, ...fields })]), 'Q7', field);
  }));

  test('accepts "none — <reason>" as a recommended_default and every origin', () => withDir((dir) => {
    const origins = ['requirement_check', 'design_choice', 'assumption', 'draft'];
    const r = sessionWith(dir, origins.map((origin, index) => userQuestion('Q' + (index + 1), { origin, recommended_default: index ? 'JSON' : 'none — depends on the deploy target' })));
    expect(r.status, r.stderr).toBe(0);
    expect(storedQuestions(dir, sessionIds(dir)[0]).items).toHaveLength(4);
  }));

  test('does not require the new fields on safe_default and discoverable items', () => withDir((dir) => {
    const items = [
      { id: 'Q1', text: 'Indent?', kind: 'safe_default', status: 'answered', answer: 'two spaces' },
      { id: 'Q2', text: 'Entry?', kind: 'discoverable', status: 'open', answer: null },
    ];
    expect(sessionWith(dir, items).status).toBe(0);
  }));

  test('answered questions need boolean default_accepted unless the default is none', () => withDir((dir) => {
    expect(sessionWith(dir, [userQuestion('Q1'), userQuestion('Q2', { recommended_default: 'none — user preference' })]).status).toBe(0);
    const id = sessionIds(dir)[0];
    const missing = resume(dir, id, [userQuestion('Q1', { status: 'answered', answer: 'CSV' }), userQuestion('Q2', { recommended_default: 'none — user preference' })]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Q1');
    expect(missing.stderr).toContain('default_accepted');
    expect(storedQuestions(dir, id).items[0].status).toBe('open');
    const answered = resume(dir, id, [
      userQuestion('Q1', { status: 'answered', answer: 'CSV', default_accepted: false }),
      userQuestion('Q2', { recommended_default: 'none — user preference', status: 'answered', answer: 'YAML' }),
    ]);
    expect(answered.status, answered.stderr).toBe(0);
    expect(storedQuestions(dir, id).items.map((item) => item.status)).toEqual(['answered', 'answered']);
  }));

  test('refuses an answered question that was not saved before it was asked', () => withDir((dir) => {
    expectRefusedWithoutWrite(dir, sessionWith(dir, [userQuestion('Q1', { status: 'answered', answer: 'JSON', default_accepted: true })]), 'Q1', 'recommended_default');
    withDir((other) => {
      expect(sessionWith(other, [userQuestion('Q1')]).status).toBe(0);
      const id = sessionIds(other)[0];
      const r = resume(other, id, [userQuestion('Q1'), userQuestion('Q2', { status: 'answered', answer: 'JSON', default_accepted: true })]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('Q2');
      expect(storedQuestions(other, id).items).toHaveLength(1);
    });
  }));

  test('refuses an answered question whose recommended_default changed after it was saved', () => withDir((dir) => {
    expect(sessionWith(dir, [userQuestion('Q1')]).status).toBe(0);
    const id = sessionIds(dir)[0];
    const r = resume(dir, id, [userQuestion('Q1', { recommended_default: 'CSV', status: 'answered', answer: 'CSV', default_accepted: true })]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Q1');
    expect(r.stderr).toContain('recommended_default');
    expect(storedQuestions(dir, id).items[0]).toMatchObject({ status: 'open', recommended_default: 'JSON' });
  }));

  test('a new session given --questions must use schema_version 2', () => withDir((dir) => {
    expectRefusedWithoutWrite(dir, sessionWith(dir, [], 1), 'schema_version 2');
  }));

  test('refuses schema_version 1 questions for a session stored with schema_version 2', () => withDir((dir) => {
    expect(sessionWith(dir, [userQuestion('Q1')]).status).toBe(0);
    const id = sessionIds(dir)[0];
    const r = resume(dir, id, [], 1);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('schema_version');
    expect(storedQuestions(dir, id)).toMatchObject({ schema_version: 2, items: [{ id: 'Q1' }] });
  }));

  test('a schema_version 1 session refuses answered schema_version 2 questions but accepts open ones', () => withDir((dir) => {
    const plan = { ...JSON.parse(seed), status: 'incomplete', executable: false, unresolved_questions: ['Which format?'] };
    expect(run(['--persist', '--mode', 'standard'], JSON.stringify(plan), {}, dir).status).toBe(0);
    const id = sessionIds(dir)[0];
    const answered = resume(dir, id, [userQuestion('Q1', { status: 'answered', answer: 'JSON', default_accepted: true })]);
    expect(answered.status).toBe(1);
    expect(answered.stderr).toContain('Q1');
    expect(answered.stderr).toContain('schema_version 1');
    expect(storedQuestions(dir, id).schema_version).toBe(1);
    const open = resume(dir, id, [userQuestion('Q1')]);
    expect(open.status, open.stderr).toBe(0);
    expect(storedQuestions(dir, id)).toMatchObject({ schema_version: 2, items: [{ id: 'Q1', status: 'open' }] });
  }));

  test('a schema_version 1 session with an answered question refuses schema_version 2 even when every new item is open', () => withDir((dir) => {
    const plan = { ...JSON.parse(seed), status: 'incomplete', executable: false, unresolved_questions: ['Which format?', 'Which owner?'] };
    expect(run(['--persist', '--mode', 'standard'], JSON.stringify(plan), {}, dir).status).toBe(0);
    const id = sessionIds(dir)[0];
    const legacy = [{ id: 'Q1', text: 'Which format?', kind: 'user_owned', status: 'answered', answer: 'JSON' }, { id: 'Q2', text: 'Which owner?', kind: 'user_owned', status: 'open', answer: null }];
    expect(resume(dir, id, legacy, 1).status).toBe(0);
    const moved = resume(dir, id, [userQuestion('Q1'), userQuestion('Q2')]);
    expect(moved.status).toBe(1);
    expect(moved.stderr).toContain('keep schema_version 1');
    expect(storedQuestions(dir, id)).toEqual({ schema_version: 1, items: legacy });
  }));

  test('generates schema_version 1 questions from unresolved_questions and resumes that session with schema_version 1', () => withDir((dir) => {
    const plan = { ...JSON.parse(seed), status: 'incomplete', executable: false, unresolved_questions: ['Which format?', 'Which owner?'] };
    const created = run(['--persist', '--mode', 'standard'], JSON.stringify(plan), {}, dir);
    expect(created.status, created.stderr).toBe(0);
    const id = sessionIds(dir)[0];
    expect(storedQuestions(dir, id)).toMatchObject({ schema_version: 1, items: [{ id: 'Q1', kind: 'blocking_unknown' }, { id: 'Q2', kind: 'blocking_unknown' }] });
    const legacy = [{ id: 'Q1', text: 'Which format?', kind: 'user_owned', status: 'answered', answer: 'JSON' }];
    const r = resume(dir, id, legacy, 1);
    expect(r.status, r.stderr).toBe(0);
    expect(storedQuestions(dir, id)).toEqual({ schema_version: 1, items: legacy });
  }));
});
