/**
 * dispatch-trace.mjs — records the `dispatcher` activity from this process, so that
 * the xm dispatcher does not start a second node process for it. The dispatcher sets
 * XM_TRACE_HANDOFF to the trace plugin's lib directory and XM_TRACE_PID to its own pid
 * (the parent can be a wrapper around node). It records by itself unless it gets SIGUSR1,
 * which is sent only after the record is written.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function recordOnExit(note) {
  const lib = process.env.XM_TRACE_HANDOFF;
  const dispatcher = Number(process.env.XM_TRACE_PID);
  delete process.env.XM_TRACE_HANDOFF;
  delete process.env.XM_TRACE_PID;
  if (!lib || !(dispatcher > 1)) return;
  let store;
  let writer;
  try {
    [store, writer] = await Promise.all(['last-store.mjs', 'trace-writer.mjs'].map((file) => import(pathToFileURL(join(lib, 'x-trace', file)).href)));
  } catch { return; }
  if (!writer.gitHead) return;
  process.on('exit', (code) => {
    // The ledger is best-effort: its warnings never belong to the command's output.
    process.stderr.write = () => true;
    try {
      const head = writer.gitHead();
      store.lastWrite('dispatcher', { ref: head, head, current_head: head, status: code === 0 ? 'ok' : 'error', note });
      process.kill(dispatcher, 'SIGUSR1');
    } catch {}
  });
}
