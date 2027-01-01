import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const buildSkill = readFileSync(join(ROOT, 'x-build', 'skills', 'build', 'SKILL.md'), 'utf8');
const planSkill = readFileSync(join(ROOT, 'x-plan', 'skills', 'plan', 'SKILL.md'), 'utf8');
const taskSource = readFileSync(join(ROOT, 'x-build', 'lib', 'x-build', 'tasks.mjs'), 'utf8');

describe('x-build simple default workflow', () => {
  test('routes bare goals through adaptive native execution', () => {
    expect(buildSkill).toContain('# x-build — Evidence → Route → Native Execute');
    expect(buildSkill).toContain('bare goal / `build me ...`: Default Workflow');
    expect(buildSkill).toContain('host native agent');
    expect(buildSkill).toContain('direct route');
    expect(buildSkill).toContain('planned route');
    expect(buildSkill).toContain('결정적 quality gate');
    expect(buildSkill).toContain('clean state에서 planned route로 한 번만 escalation');
    expect(buildSkill).toContain('xm build route decide');
    expect(buildSkill).toContain('xm build route start');
    expect(buildSkill).toContain('xm build route verify');
    expect(buildSkill).toContain('xm build route finish');
    expect(buildSkill).toContain('route start --decision-id <id> --fallback');
    expect(buildSkill).toContain('xm build route status');
    expect(buildSkill).toContain('route abandon --decision-id <id>');
    expect(buildSkill).not.toContain('route prove');
    expect(buildSkill).toContain('model_routes.plan.model_by_vendor.claude');
    expect(buildSkill).toContain('model_routes.execute.model_by_vendor.claude');
    expect(buildSkill).toContain('executable=true');
    expect(buildSkill).toContain('plan artifact가 없거나');
    expect(buildSkill).toContain('`route decide` can return `planned` based on past results of this task class. Follow the returned `route` and `blockers`');
    expect(buildSkill).not.toContain('비용 20%');
    expect(buildSkill).not.toContain('p50 시간 15%');
    expect(buildSkill).toContain('Legacy experimental opt-in only');
    expect(buildSkill).toContain('`plan ...`: x-plan과 동일한 engine');
    expect(buildSkill).toContain('`legacy-plan ...`');
  });

  test('pins planned execution to configured planner and executor routes', () => {
    expect(buildSkill).toContain('planner agent 안에서 x-plan Standard');
    expect(buildSkill).toContain('`agent`이면 `model_routes.plan`으로 planner agent를 먼저 시작');
    expect(buildSkill).toContain('이때 현재 root session에서 plan을 대신 작성하지 않습니다');
    expect(buildSkill).toContain('`inline`이면 현재 세션에서 x-plan Standard 전체를 수행합니다');
    expect(buildSkill).toContain('xm build route confirm --decision-id <id> --host claude|codex');
    expect(buildSkill).toContain('`--source default`는 AskUserQuestion을 쓸 수 없을 때');
    expect(buildSkill).toContain('`model_routes.execute.execution`은 항상 `agent`');
    expect(buildSkill).toContain('plan 생성이 실패하면 execute로 진행하지 않습니다');
    expect(buildSkill).toContain('model_routes.plan.model_by_vendor.codex');
    expect(buildSkill).toContain('model_routes.execute.model_by_vendor.codex');
  });

  test('requires evidence for fallbacks and challenges the requested method', () => {
    for (const text of [buildSkill, planSkill, taskSource]) {
      expect(text).toMatch(/fallback/i);
      expect(text).toMatch(/concrete.*failure|구체적.*실패/is);
      expect(text).toMatch(/actual.*goal|underlying.*goal/i);
      expect(text).toMatch(/simplest|smallest/i);
    }
    expect(taskSource).toContain('never hide failure behind broad catches, empty results, or arbitrary defaults');
  });

  test('has at least five rationalization rows', () => {
    expect(buildSkill).toContain('## Common Rationalizations');
    const section = buildSkill.split('## Common Rationalizations')[1].split('\n## ')[0];
    expect(section.split('\n').filter((line) => line.startsWith('| "')).length).toBeGreaterThanOrEqual(5);
  });

  // The guard records only a start that fails past the decision, confirmation, and lease
  // checks. The skill must not read as if every failed start blocked.
  test('states which failed route start the lease guard blocks', () => {
    expect(buildSkill).toContain('fails after the decision, confirmation, and lease checks');
    expect(buildSkill).toContain('leaves no record, and the guard does not block');
  });

  test('uses existing validation instead of automatic meta-gates', () => {
    expect(buildSkill).toContain('test, lint, build, review를 고정 checklist로 모두 실행하지 않습니다');
    expect(buildSkill).toContain('순차 실행이 기본입니다');
    expect(buildSkill).toContain('lifecycle quality gate를 만들거나 호출하지 않습니다');
    expect(planSkill).toContain('Do not list test, lint, build, and review as a fixed checklist');
    expect(planSkill).toContain('Without lanes, plan sequential execution by default');
    expect(taskSource).toContain('Sequential execution is the default');
    expect(taskSource).toContain('Do not run test, lint, build, and review as a fixed checklist');
  });
});
