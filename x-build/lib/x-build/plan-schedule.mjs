/** Which tasks of a plan can start now. Pure: it reads the plan and the progress records only. */
import { stateForPlan } from './plan-progress.mjs';

export function schedule(plan, records) {
  const taskById = new Map(plan.tasks.map((task) => [task.id, task]));
  const state = (id) => stateForPlan(records, taskById.get(id));
  const settled = (id) => ['verified', 'deferred'].includes(state(id));
  const running = plan.tasks.map((task) => task.id).filter((id) => state(id) && !settled(id));
  const step = plan.steps.find((ids) => !ids.every(settled)) || [];
  return { start: step.filter((id) => !state(id)), running, done: plan.tasks.every((task) => state(task.id) === 'verified') };
}
