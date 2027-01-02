/** Signals a child that was spawned with `detached: true`, together with every process it started. */
export function killProcessGroup(child, signal = 'SIGKILL') {
  if (child?.pid) try { process.kill(-child.pid, signal); } catch {}
}
