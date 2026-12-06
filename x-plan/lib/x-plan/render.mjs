function list(values, empty = 'None') {
  return values.length ? values.map((value) => '- ' + value).join('\n') : '- ' + empty;
}

function assumptionLines(assumptions) {
  return list(assumptions.map((item) => '[' + item.id + '] ' + item.text + ' (' + item.confidence + ')' + (item.evidence ? ' — ' + item.evidence : '')));
}

export function renderPlan(plan, { artifactPath = null } = {}) {
  const confirmed = plan.assumptions.filter((item) => item.confidence === 'high');
  const unconfirmed = plan.assumptions.filter((item) => item.confidence !== 'high');
  const sections = [
    '# Plan: ' + plan.goal,
    'Status: ' + plan.status + ' · Executable: ' + (plan.executable ? 'yes' : 'no'),
  ];
  if (unconfirmed.length) sections.push('## Assumed without confirmation', assumptionLines(unconfirmed));
  sections.push('## Decision', plan.decision.selected || 'Not decided');

  if (plan.decision.alternatives.length) {
    sections.push('### Alternatives', list(plan.decision.alternatives.map((item) => item.name + ': ' + item.rejected_because)));
  }
  sections.push('## Requirements', list(plan.requirements.map((item) => '[' + item.id + '] (' + item.priority + ') ' + item.text)));
  if (plan.out_of_scope?.length) sections.push('## Out of scope', list(plan.out_of_scope));
  if (plan.execution) {
    sections.push('## Execution', list([
      ...(plan.execution.notes ? [plan.execution.notes] : []),
      ...(plan.execution.command_timeout_seconds ? ['Command timeout: ' + plan.execution.command_timeout_seconds + ' s'] : []),
      ...(plan.execution.lanes ? ['Lanes: on'] : []),
    ]));
  }
  if (confirmed.length) sections.push('## Assumptions', assumptionLines(confirmed));

  sections.push('## Implementation plan');
  for (let index = 0; index < plan.steps.length; index += 1) {
    sections.push('### Step ' + (index + 1));
    for (const id of plan.steps[index]) {
      const task = plan.tasks.find((item) => item.id === id);
      if (!task) continue;
      const details = ['- [' + task.id + '] ' + task.title];
      if (task.depends_on.length) details.push('  - Depends on: ' + task.depends_on.join(', '));
      if (task.contract_deps?.length) details.push('  - Contract only: ' + task.contract_deps.join(', '));
      if (task.expected_files.length) details.push('  - Files: ' + task.expected_files.join(', '));
      details.push('  - Done when: ' + task.done_criteria.join('; '));
      if (task.verify_commands?.length) details.push('  - Verify: ' + task.verify_commands.join('; '));
      sections.push(details.join('\n'));
    }
  }

  if (plan.failure_modes.length) {
    sections.push('## Failure modes', list(plan.failure_modes.map((item) => {
      const head = '[' + item.requirement_ref + '] ' + item.mode;
      const tail = [item.mitigation ? '처방: ' + item.mitigation : '', item.verification ? '검증: ' + item.verification : ''].filter(Boolean);
      return tail.length ? head + ' → ' + tail.join(' · ') : head;
    })));
  }
  sections.push('## Validation', list(plan.validation.commands, 'No commands recorded'));
  if (plan.disagreements.length) {
    sections.push('## Disagreements', list(plan.disagreements.map((item) => item.topic + ': ' + item.positions.join(' / ') + ' → ' + (item.resolution || 'unresolved'))));
  }
  if (plan.unresolved_questions.length) sections.push('## Open questions', list(plan.unresolved_questions));
  if (artifactPath) sections.push('Plan artifact: ' + artifactPath);
  return sections.join('\n\n') + '\n';
}

function warningLines(warnings) {
  return (warnings || []).map((entry) => '- [' + entry.code + '] ' + entry.path + ': ' + entry.message);
}

export function renderWarnings(warnings) {
  const lines = warningLines(warnings);
  return lines.length ? '\n## Warnings\n\n' + lines.join('\n') + '\n' : '';
}

export function renderValidation(result) {
  const lines = warningLines(result.warnings);
  const warnings = lines.length ? 'Warnings:\n' + lines.join('\n') + '\n' : '';
  if (result.valid) return 'PlanEnvelope is valid. Executable: ' + (result.value.executable ? 'yes' : 'no') + '\n' + warnings;
  return ['PlanEnvelope is invalid.', ...result.errors.map((entry) => '- [' + entry.code + '] ' + entry.path + ': ' + entry.message)].join('\n') + '\n' + warnings;
}
