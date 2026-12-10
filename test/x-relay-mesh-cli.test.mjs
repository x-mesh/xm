import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../xm/lib/x-relay-cli.mjs', import.meta.url));
const ID = '44DCECC3-DB10-43B1-AEF4-3145D61C293D';
const ADDRESS = 'ssh:user@peer/finder';
const MESSAGE = '--literal; no shell';
const ARGS = ['send', '--to', `mesh:${ADDRESS}`, '--request-id', ID, `--message=${MESSAGE}`];

function fixture() {
  const root = mkdtempSync('/tmp/xmr-mesh-');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  return { root, bin, env: { HOME: root, TMPDIR: root, PATH: bin } };
}

test('mesh dispatch preserves exact argv and receipt status without another attempt', () => {
  const { root, bin, env } = fixture();
  const log = join(root, 'args.jsonl');
  try {
    writeFileSync(join(bin, 'tm-agent'), `#!${process.execPath}
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const state = process.env.FIXTURE_STATE;
if (state === 'interrupted') process.kill(process.pid, 'SIGTERM');
const request_id = state === 'mismatch' ? 'different' : args[2];
const ok = state !== 'failed';
console.log(JSON.stringify({ok, state: state === 'mismatch' ? 'submitted' : state, request_id, reason:'mesh_send_unsupported'}));
process.exitCode = ok ? 0 : 1;
`, { mode: 0o700 });
    for (const [index, [fixtureState, state, reason]] of [
      ['submitted', 'submitted'], ['delivered', 'delivered'],
      ['failed', 'failed', 'mesh_send_unsupported'],
      ['mismatch', 'failed', 'invalid_mesh_receipt'],
      ['interrupted', 'failed', 'mesh_outcome_unconfirmed'],
    ].entries()) {
      const run = spawnSync(process.execPath, [CLI, ...ARGS], {
        env: { ...env, FIXTURE_STATE: fixtureState }, encoding: 'utf8', timeout: 5000,
      });
      expect(run.status).toBe(state === 'failed' ? 1 : 0);
      const result = JSON.parse(run.stdout);
      expect(result).toMatchObject({ state, request_id: ID, results: [
        { provider: 'mesh', address: ADDRESS, state, delivered: state === 'delivered', request_id: ID },
      ] });
      if (reason) expect(result.results[0].reason).toBe(reason);
      const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(calls).toHaveLength(index + 1);
      expect(calls[index]).toEqual(['send', '--request-id', ID, '--', ADDRESS, MESSAGE]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mesh requires a single qualified message recipient', () => {
  const { root, env } = fixture();
  try {
    for (const args of [
      ['--to', 'mesh:finder'],
      ['--to', 'mesh:peer/'],
      ['--to', 'mesh:/finder'],
      ['--to', 'mesh:peer/finder', '--to', 'codex:11111111-1111-4111-8111-111111111111'],
      ['--to', 'mesh:peer/finder', '--kind', 'command'],
      ['--to', 'mesh:peer/finder', '--expect-reply'],
    ]) {
      const run = spawnSync(process.execPath, [CLI, 'send', ...args, '--message', 'hello'], {
        env, encoding: 'utf8', timeout: 5000,
      });
      expect(run.status).toBe(1);
      expect(run.stdout).toBe('');
      expect(JSON.parse(run.stderr).error).toMatch(/mesh/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.XM_RELAY_TEST_TM_AGENT)('relay and real tm-agent preserve one mesh request at the app boundary', async () => {
  const { root, bin, env } = fixture();
  const socket = join(root, 'term-mesh.sock');
  const calls = [];
  const server = createServer(connection => {
    let input = '';
    connection.on('error', () => {});
    connection.on('data', chunk => {
      input += chunk;
      if (!input.includes('\n')) return;
      const req = JSON.parse(input);
      calls.push(req);
      const result = req.method === 'team.recipients' ? { recipients: [{
        host: 'peer', host_key: 'ssh:user@peer', agent_id: 'finder-instance', agent_name: 'finder',
        team_name: 'team', can_receive: false, unavailable_reason: 'query_owning_host',
      }] } : { state: 'submitted', request_id: req.params.request_id, agent_id: req.params.agent_id };
      connection.end(JSON.stringify({ id: req.id, ok: true, result }) + '\n');
    });
  });
  try {
    symlinkSync(resolve(process.env.XM_RELAY_TEST_TM_AGENT), join(bin, 'tm-agent'));
    await new Promise(resolve => server.listen(socket, resolve));
    const output = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...ARGS], {
        env: { ...env, TERMMESH_SOCKET_PATH: socket, TERMMESH_DAEMON_SOCKET: socket,
          TERMMESH_TEAM: 'team' }, timeout: 5000,
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', reject);
      child.once('close', code => resolve({ code, stdout, stderr }));
    });
    expect(output.code).toBe(0);
    expect(JSON.parse(output.stdout)).toMatchObject({ state: 'submitted', request_id: ID });
    expect(calls.map(call => call.method)).toEqual(['team.recipients', 'team.mesh.send']);
    expect(calls[1].params).toEqual({ team_name: 'team', agent_id: 'finder-instance',
      host_key: 'ssh:user@peer', text: MESSAGE, request_id: ID });
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
