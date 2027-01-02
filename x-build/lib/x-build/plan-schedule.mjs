/** Which tasks of a plan can start now, and which of them run in a lane. Pure: it reads the plan and the progress records only. */

// The state of the record for the task as the plan defines it now, or null.
function byState(plan, records, stateForPlan) {
  const taskById = new Map(plan.tasks.map((task) => [task.id, task]));
  return (id) => stateForPlan(records, taskById.get(id));
}

// For a lanes plan: the tasks that must be done before each task starts. These are its output
// dependencies, what its contract producers themselves wait for, and every earlier task
// that it conflicts with. Two tasks conflict when they list the same file, or when one of them
// has no verify_commands: that task is checked by the plan-wide commands in the root, so nothing
// can run beside it. `steps` only orders conflicts. A contract dependency lets the two overlap,
// but the consumer never starts before its producer can: the plan may name only the producer and
// leave what the producer builds on implicit.
function predecessors(plan) {
  const ordered = plan.steps.flat().map((id) => plan.tasks.find((task) => task.id === id)).filter(Boolean);
  const conflicts = (a, b) => !a.verify_commands || !b.verify_commands || a.expected_files.some((file) => b.expected_files.includes(file));
  const direct = new Map(ordered.map((task, index) => [task.id, new Set([
    ...task.depends_on.filter((id) => !task.contract_deps?.includes(id)),
    ...ordered.slice(0, index).filter((earlier) => conflicts(earlier, task)).map((earlier) => earlier.id),
  ])]));
  const contracts = new Map(ordered.map((task) => [task.id, task.contract_deps || []]));
  const known = new Map();
  const inherited = (id) => {
    if (!known.has(id)) known.set(id, new Set([...direct.get(id), ...contracts.get(id).flatMap((producer) => [...inherited(producer)])]));
    return known.get(id);
  };
  return new Map(ordered.map((task) => [task.id, inherited(task.id)]));
}

// Every task that must be done before the task starts, through the tasks in between.
function ancestors(before, id, seen = new Set()) {
  for (const earlier of before.get(id) || []) if (!seen.has(earlier)) { seen.add(earlier); ancestors(before, earlier, seen); }
  return seen;
}

export function startsAfter(plan, taskId) {
  return ancestors(predecessors(plan), taskId);
}

// True when the task can run beside another task, so it needs its own worktree. A task that
// always runs alone stays in the root: a worktree would only add cost.
export function runsInLane(plan, taskId) {
  if (plan.execution?.lanes !== true) return false;
  const before = predecessors(plan);
  if (!plan.tasks.find((task) => task.id === taskId).verify_commands) return false;
  const own = ancestors(before, taskId);
  return plan.tasks.some((other) => other.id !== taskId && !own.has(other.id) && !ancestors(before, other.id).has(taskId));
}

// Tasks that must be done before the task can start, and are not. A deferred task is done: its
// work is in the root and waits only for the plan-wide commands, which can need a later task.
export function unmet(plan, records, taskId, stateForPlan) {
  return unmetOf(predecessors(plan), byState(plan, records, stateForPlan), taskId);
}

function unmetOf(before, state, taskId) {
  return [...before.get(taskId)].filter((id) => !['verified', 'deferred'].includes(state(id)));
}

export function schedule(plan, records, stateForPlan) {
  const state = byState(plan, records, stateForPlan);
  const settled = (id) => ['verified', 'deferred'].includes(state(id));
  const ids = plan.steps.flat();
  const running = ids.filter((id) => state(id) && !settled(id));
  const done = ids.every((id) => state(id) === 'verified');
  if (plan.execution?.lanes === true) {
    const before = predecessors(plan);
    return { start: ids.filter((id) => !state(id) && !unmetOf(before, state, id).length), running, done };
  }
  // Without lanes every task edits the root, so a step waits for the whole step before it.
  const step = plan.steps.find((entry) => !entry.every(settled)) || [];
  return { start: step.filter((id) => !state(id)), running, done };
}
