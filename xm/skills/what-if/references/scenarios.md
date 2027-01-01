# Break scenarios

Use this list to choose conditions for `break` claims. Read the target first, then keep only the rows whose "Look for" column matches code that you read. A row is a hypothesis about that code, not a finding. Prefer conditions that normal use can reach, and state that reach in the claim.

Each row needs a control: the same workload and assertions without the condition. Judge the promise that the target made, such as "it reported success, so the record exists". A clear error that leaves the old state intact is usually correct behavior.

## Timing

| Condition | Look for | Make it real | Typical symptom |
|---|---|---|---|
| Simultaneous writers | Read, change, write of one file or row | Start N processes on a shared start signal, each with its own key | A caller reported success and its key is missing |
| Switch between check and use | A state check, then an action on it | Pause the first process between the two and change the state from a second one | The action runs on a state that no longer holds |
| Late answer | A slow command that records its result at the end | Finish the work another way while the slow command still runs | The late result overwrites the newer state |
| Repeated request | Retries, queues, webhooks, double clicks | Send the same request again after a success whose answer was lost | The effect happens twice |
| Opposite order | Two locks, or events that can arrive in either order | Hold the first lock in each process, or deliver the events reversed | A deadlock, or a final state that depends on the order |

## Interruption and leftovers

| Condition | Look for | Make it real | Typical symptom |
|---|---|---|---|
| Death between two writes | Two files, or a side effect and its record | `kill -9` when the process reaches the pause between them, then a normal start | The next start fails, or trusts half of the change |
| Abandoned lock | Lock files, pid files | Leave the lock of a killed process | Every later run waits or refuses |
| Reused pid | A liveness test that uses only the pid | Write the pid of an unrelated live process, such as `sleep`, into the leftover lock | The lock looks held for as long as that process lives |
| Orphaned children | Commands that start other processes | Stop only the parent with SIGTERM, record the child's pid, and kill it at the end of every run | A child keeps the port, the lock, or the CPU |

## Peers

| Condition | Look for | Make it real | Typical symptom |
|---|---|---|---|
| Stalled peer | Network calls, subprocess calls | A local server that accepts and never answers, and another that sends one byte each second | The call outlives its deadline, because the timer covers only the connection or restarts on each byte |
| Cut answer | Parsing of a response or of command output | Send `Content-Length: 1000`, a few bytes, then close | The partial data is used or cached as complete |
| Wrong answer with a success code | Trust in HTTP 200 or exit 0 | Answer 200 with an HTML page or an empty body | The error page is saved as data |
| Old copy | Caches, CDN URLs, replicas | Serve the previous version for the first N reads after an update | The client reports that it is up to date |

## Resources

| Condition | Look for | Make it real | Typical symptom |
|---|---|---|---|
| Full disk or cut write | Writes in place, unchecked write results | `ulimit -f` in a subshell for a write that stops partway, `/dev/full` for `ENOSPC` on a configurable path | The good file is replaced by a truncated one |
| No file descriptors | Files or sockets opened in a loop | `ulimit -n 40` in a subshell | The failure is reported as "not found" or as an empty result |
| Large input, small memory | Whole files or lists held in memory | Inputs at 10x steps with `NODE_OPTIONS=--max-old-space-size=<MB>`, or a container limit | A crash, or time that grows with the square of the input |
| Busy machine | Short timeouts, polling, sleeps used for ordering | Pin the target and two or three busy loops to one core: `taskset -c 0 timeout 20 <command>` for each of them | A healthy peer is declared dead |

## Environment and data

| Condition | Look for | Make it real | Typical symptom |
|---|---|---|---|
| Damaged state file | Config, cache, or progress files read at startup | An empty file, a file cut in half, and valid JSON of the wrong type | The damage is treated as "no data", and the next save erases the rest |
| Other version's state | Schema versions, renamed keys, upgrades | A file written by the previous release, then one from a newer release with an unknown field | The unknown field is dropped on save |
| Hostile names | Paths in shell commands, globs, or line-based lists | Names with a space, a newline, a quote, a leading `-`, and Korean text in both NFC and NFD | The wrong file is used, or the item is skipped without an error |
| Moved clock | Expiry, ordering by time, durations from wall time | Shift the clock of the process back one hour, and run the same instant in two values of `TZ` | A lock never expires, or a date changes |
| Different caller | Home paths, prompts, color, output size | A new empty `HOME`, no terminal, a linked Git worktree, and a reader that closes early, such as `head -1` | A prompt hangs, or work stops and the exit code is still 0 |
| No write permission | Installs, caches, logs | A directory with mode 555, run as an unprivileged user | The error is hidden and later steps continue |

## Techniques

Pause at a chosen point without editing a Node.js target. Put this in an ignored file and load it with `node --require <file>`:

```js
const fs = require('fs');
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to).endsWith(process.env.PAUSE_AT)) {
    fs.writeFileSync(process.env.REACHED, '');
    const end = Date.now() + 10_000;
    while (!fs.existsSync(process.env.GO) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  return rename(from, to);
};
require('module').syncBuiltinESMExports();
```

Wait for the `REACHED` file before you act, and create `GO` to continue. Put both files in a new temporary directory for each run. A `GO` file left by an earlier run cancels the pause, and an old `REACHED` file reports a pause that did not happen. A fixed sleep only makes the overlap likely. Without `syncBuiltinESMExports()`, `import { renameSync } from 'node:fs'` still gets the original function. Shift the clock in the same way by replacing `Date.now`. That does not change `new Date()` or the times that the file system writes.

Check that the condition was present in every stress run. Otherwise a pass says nothing:

- `root` ignores file modes. Use `setpriv --reuid 65534 --clear-groups <command>` and make sure that user can reach the directory.
- `ulimit -f` sends SIGXFSZ. Some runtimes, such as Node.js, report `EFBIG` instead. Other programs die from the signal.
- A Node.js program that writes with `console.log` can exit with 0 after its reader closed the pipe. Judge the work that should have followed, not the exit code.
- A pause proves that the overlap is possible, not that it happens. After a claim is reproduced with a pause, try the same claim without one to learn whether normal use reaches it.

Keep these conditions inside one process tree and temporary directories. Do not fill a real disk, change the system clock, load every core, or exhaust memory for the whole machine. Stop every process that a run started, also when the run fails: a leftover one can hold a port or a core and spoil the next control run.
