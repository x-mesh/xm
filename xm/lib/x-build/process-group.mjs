/** Tells whether a process of the child's group still runs, also when the child itself has ended. */
export function processGroupRuns(child) {
  try { process.kill(-child.pid, 0); return true; } catch { return false; }
}

/** Signals a child that was spawned with `detached: true`, together with every process it started. */
export function killProcessGroup(child, signal = 'SIGKILL') {
  if (child?.pid) try { process.kill(-child.pid, signal); } catch {}
}
