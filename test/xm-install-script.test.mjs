import { describe, test, expect } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const REPO = join(import.meta.dirname, '..');
const SCRIPT = join(REPO, 'xm', 'scripts', 'install.sh');
const VERSION = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;

// install.sh plans over the repo marketplace as well as the clone, so a registry that
// lacks one of these names turns that plugin into an install and the run changes something.
const MARKET = Object.fromEntries(
  JSON.parse(readFileSync(join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins.map((p) => [p.name, p.version]),
);
// xm is left out: its registry version decides whether the run is an update at all.
const SUB_PLUGINS = Object.keys(MARKET).filter((name) => name !== 'xm');

// `xm/scripts/xm` resolves its lib from XM_LIB before every other candidate, so a
// developer shell exporting it (pointing at this checkout) overrides the fixture
// HOME these tests build: `xm which` reports the repo instead of the fixture's
// Codex bundle, and the resolve-order spec fails for everyone with the variable
// set while passing in CI. Same leak already fixed for xm-update (81b9aa0).
// CLAUDE_CONFIG_DIR is the same class of leak, newly reachable: install.sh now
// prefers it over $HOME/.claude for the registry, marketplace clone and plugin
// cache, so a developer shell exporting it points these fixtures at the real
// config. Strip it here and pin it to the fixture below, which also makes the
// new CLAUDE_CONFIG_DIR support the thing under test rather than a silent
// redirect around it.
const { XM_LIB: _ignoredXmLib, CLAUDE_CONFIG_DIR: _ignoredClaudeConfigDir, ...BASE_ENV } = process.env;

function executable(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

// Drop every PATH entry that holds a real `claude`, keeping the rest so node
// and curl stay reachable.
function pathWithoutClaude() {
  return (process.env.PATH || '')
    .split(':')
    .filter((dir) => dir && !existsSync(join(dir, 'claude')))
    .join(':');
}

// Write a marketplace clone and a registry so install.sh can build its
// version-comparison plan: `market` and `registry` are {name: version} maps.
function seedPluginState(home, { market, registry }) {
  const marketDir = join(home, '.claude', 'plugins', 'marketplaces', 'xm', '.claude-plugin');
  mkdirSync(marketDir, { recursive: true });
  writeFileSync(join(marketDir, 'marketplace.json'), JSON.stringify({
    name: 'xm',
    plugins: Object.entries(market).map(([name, version]) => ({ name, source: `./x-${name}`, version })),
  }));
  const plugins = {};
  for (const [name, version] of Object.entries(registry)) {
    const installPath = join(home, '.claude', 'plugins', 'cache', 'xm', name, version);
    mkdirSync(installPath, { recursive: true });
    plugins[`${name}@xm`] = [{ scope: 'user', installPath, version }];
  }
  const regDir = join(home, '.claude', 'plugins');
  mkdirSync(regDir, { recursive: true });
  writeFileSync(join(regDir, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
}

// A manifest or a registry record can carry no version. The registry record keeps its
// installPath: without the files on disk the plan installs the plugin instead.
function dropVersion(home, { market = [], registry = [] }) {
  const marketPath = join(home, '.claude', 'plugins', 'marketplaces', 'xm', '.claude-plugin', 'marketplace.json');
  const clone = JSON.parse(readFileSync(marketPath, 'utf8'));
  for (const plugin of clone.plugins) if (market.includes(plugin.name)) delete plugin.version;
  writeFileSync(marketPath, JSON.stringify(clone));
  const regPath = join(home, '.claude', 'plugins', 'installed_plugins.json');
  const reg = JSON.parse(readFileSync(regPath, 'utf8'));
  for (const name of registry) delete reg.plugins[`${name}@xm`][0].version;
  writeFileSync(regPath, JSON.stringify(reg));
}

// install.sh now checks the registry after `claude plugin update/install`, so the
// stub has to do what claude does: record the version the marketplace clone
// offers (the repo's marketplace when the clone lacks it). XM_TEST_CLAUDE_NOOP=1
// makes it exit 0 and change nothing, which is the failure being guarded.
const CLAUDE_REGISTRY_STUB = `
const fs = require('fs');
const path = require('path');
if (process.env.XM_TEST_CLAUDE_NOOP === '1') process.exit(0);
const plugins = path.join(process.env.CLAUDE_CONFIG_DIR, 'plugins');
const regPath = path.join(plugins, 'installed_plugins.json');
const name = String(process.argv[2] || '').split('@')[0];
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const versionIn = (m) => ((m && m.plugins) || []).find((p) => p.name === name)?.version;
const version = versionIn(read(path.join(plugins, 'marketplaces', 'xm', '.claude-plugin', 'marketplace.json')))
  || versionIn(read(process.env.XM_TEST_REPO_MARKET));
if (!version) process.exit(0);
// A corrupt registry is rewritten, as claude rewrites the whole file on install.
const reg = read(regPath) || { version: 2, plugins: {} };
const installPath = path.join(plugins, 'cache', 'xm', name, version);
fs.mkdirSync(installPath, { recursive: true });
reg.plugins = reg.plugins || {};
reg.plugins[name + '@xm'] = [{ scope: 'user', installPath, version }];
fs.mkdirSync(plugins, { recursive: true });
fs.writeFileSync(regPath, JSON.stringify(reg));
`;

function fixture({ installedVersion, withClaude = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'xm-install-script-'));
  const bin = join(home, 'bin');
  const calls = join(home, 'calls.log');
  mkdirSync(bin, { recursive: true });
  executable(join(bin, 'codex'), 'echo "codex $*" >> "$XM_TEST_CALLS"');
  if (withClaude) {
    writeFileSync(join(home, 'claude-registry-stub.js'), CLAUDE_REGISTRY_STUB);
    executable(join(bin, 'claude'), [
      'echo "claude $*" >> "$XM_TEST_CALLS"',
      'case "$1 $2" in',
      `  "plugin update"|"plugin install") node "${join(home, 'claude-registry-stub.js')}" "$3" ;;`,
      'esac',
    ].join('\n'));
  }
  if (installedVersion) {
    mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
    // installPath must exist: install.sh skips a plugin only when the registry
    // version matches the marketplace version AND its files are still on disk.
    const xmPath = join(home, '.claude', 'plugins', 'cache', 'xm', 'xm', installedVersion);
    mkdirSync(xmPath, { recursive: true });
    writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: { 'xm@xm': [{ scope: 'user', installPath: xmPath, version: installedVersion }] },
    }));
  }
  // The inherited PATH keeps node/curl reachable but must not leak a real
  // `claude`: these fixtures decide Claude availability via the stub above, and
  // a developer's own claude would send install.sh down the Claude branch and
  // pull the *published* xm into `home`. resolve_lib prefers that marketplace
  // cache over the Codex bundle, so `xm version` would then report the released
  // version instead of the one under test — green only while the source and
  // remote versions coincide, and red on every release bump.
  const env = {
    ...BASE_ENV,
    HOME: home,
    // Pinned, not merely stripped: install.sh reads the registry, clone and
    // cache through this, so the fixture must be what it resolves to.
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XM_BIN_DIR: join(home, '.local', 'bin'),
    XM_TEST_CALLS: calls,
    XM_TEST_REPO_MARKET: join(REPO, '.claude-plugin', 'marketplace.json'),
    PATH: `${bin}:${dirname(process.execPath)}:${pathWithoutClaude()}`,
  };
  return { home, calls, env };
}

describe('xm install.sh', () => {
  test('installs Codex globally on a Linux Codex-only host', () => {
    const { home, calls, env } = fixture();
    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    expect(existsSync(join(home, '.codex', 'xm', 'manifest.json'))).toBe(true);
    expect(existsSync(join(home, '.agents', 'skills', 'xm-build', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(home, 'plugins', 'xm', '.codex-plugin', 'plugin.json'))).toBe(true);
    expect(readFileSync(calls, 'utf8')).toContain('codex plugin add xm@personal');
    expect(result.stdout).toContain('Codex integration installed');
    const cli = spawnSync(join(home, '.local', 'bin', 'xm'), ['version'], { cwd: home, env, encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain(`xm ${VERSION}`);
  }, 30_000);

  test('activates the Codex plugin under the name of an existing marketplace', () => {
    const { home, calls, env } = fixture();
    const marketplacePath = join(home, '.agents', 'plugins', 'marketplace.json');
    mkdirSync(dirname(marketplacePath), { recursive: true });
    writeFileSync(marketplacePath, JSON.stringify({
      name: 'local',
      plugins: [{ name: 'other', source: { source: 'local', path: './plugins/other' } }],
    }));
    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('codex plugin add xm@local');
    expect(log).not.toContain('xm@personal');
    const marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8'));
    expect(marketplace.plugins.map((p) => p.name)).toEqual(['other', 'xm']);
  }, 30_000);

  test('installed dispatcher prefers the explicit Codex bundle over a stale Claude cache', () => {
    const { home, env } = fixture();
    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    expect(result.status).toBe(0);

    mkdirSync(join(home, '.claude', 'plugins', 'cache', 'xm', 'xm', '0.0.1', 'lib'), { recursive: true });
    const which = spawnSync(join(home, '.local', 'bin', 'xm'), ['which'], { cwd: home, env, encoding: 'utf8' });

    expect(which.status).toBe(0);
    expect(which.stdout).toContain(`lib: ${join(home, '.codex', 'xm')}`);
    expect(which.stdout).not.toContain(join(home, '.claude', 'plugins', 'cache', 'xm'));
  }, 30_000);

  test('--no declines an available update before changing files', () => {
    const { home, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    const result = spawnSync('bash', [SCRIPT, '--no'], { cwd: home, env, encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Kept xm 0.1.0. No files were changed.');
    expect(existsSync(join(home, '.local', 'bin', 'xm'))).toBe(false);
    expect(existsSync(join(home, '.codex', 'xm', 'manifest.json'))).toBe(false);
  });

  test('--yes updates existing Claude plugins and repairs missing Codex install', () => {
    const { home, calls, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('claude plugin marketplace update xm');
    expect(log).toContain('claude plugin update xm@xm -s user');
    expect(log).toContain('codex plugin add xm@personal');
    expect(existsSync(join(home, '.codex', 'xm', 'manifest.json'))).toBe(true);
    const plugin = JSON.parse(readFileSync(join(home, 'plugins', 'xm', '.codex-plugin', 'plugin.json'), 'utf8'));
    expect(plugin.version).toBe(VERSION);
  }, 30_000);

  test('skips plugins already at the marketplace version and updates only the rest', () => {
    const { home, calls, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    seedPluginState(home, {
      market: { xm: VERSION, build: '3.0.0', panel: '0.9.0', probe: '2.2.1' },
      registry: { xm: '0.1.0', build: '2.0.0', panel: '0.9.0', probe: '2.2.1' },
    });

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    const log = readFileSync(calls, 'utf8');
    // Stale ones get the expensive call...
    expect(log).toContain('claude plugin update build@xm -s user');
    expect(log).toContain('claude plugin update xm@xm -s user');
    // ...current ones do not.
    expect(log).not.toContain('panel@xm -s user');
    expect(log).not.toContain('probe@xm -s user');
    expect(result.stdout).toContain('2 plugin(s) already at the marketplace version');
  }, 30_000);

  test('reinstalls a plugin whose cached files are gone even when versions match', () => {
    const { home, calls, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    seedPluginState(home, {
      market: { xm: VERSION, panel: '0.9.0' },
      registry: { xm: '0.1.0', panel: '0.9.0' },
    });
    rmSync(join(home, '.claude', 'plugins', 'cache', 'xm', 'panel', '0.9.0'), { recursive: true });

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    expect(readFileSync(calls, 'utf8')).toContain('claude plugin install panel@xm -s user');
  }, 30_000);

  test('falls back to touching every plugin when the registry is unreadable', () => {
    const { home, calls, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    seedPluginState(home, {
      market: { xm: VERSION, build: '3.0.0', panel: '0.9.0' },
      registry: { xm: '0.1.0', build: '3.0.0', panel: '0.9.0' },
    });
    writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), '{ not json');

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    const log = readFileSync(calls, 'utf8');
    // A broken registry must never be read as "everything is current".
    for (const name of ['xm', 'build', 'panel']) {
      expect(log).toContain(`${name}@xm -s user`);
    }
    expect(result.stdout).not.toContain('already at the marketplace version');
  }, 30_000);

  // install.sh resolves the registry, clone and cache through CLAUDE_CONFIG_DIR.
  // Without a test that reads state from somewhere other than $HOME/.claude, the
  // variable could stop being honoured and every other test would stay green.
  test('resolves plugin state through CLAUDE_CONFIG_DIR, not $HOME/.claude', () => {
    const { home, calls, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    const altHome = mkdtempSync(join(tmpdir(), 'xm-install-altcfg-'));
    seedPluginState(altHome, {
      market: { xm: VERSION, panel: '0.9.0' },
      registry: { xm: '0.1.0', panel: '0.9.0' },
    });

    const result = spawnSync('bash', [SCRIPT, '--yes'], {
      cwd: home,
      env: { ...env, CLAUDE_CONFIG_DIR: join(altHome, '.claude') },
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    // panel is current only in the ALTERNATE config; $HOME/.claude knows nothing
    // about it, so a skip here proves the alternate dir was the one consulted.
    expect(readFileSync(calls, 'utf8')).not.toContain('panel@xm -s user');
    expect(result.stdout).toContain('already at the marketplace version');
    rmSync(altHome, { recursive: true, force: true });
  }, 30_000);

  // The clone is refreshed only on an update run, so planning from it alone
  // drops a plugin it has not picked up yet — silently, with the run still
  // reporting success. The plan must cover the fetched marketplace too.
  test('installs a plugin missing from the marketplace clone', () => {
    const { home, calls, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    seedPluginState(home, {
      market: { xm: VERSION, panel: '0.9.0' }, // clone has not seen `build` yet
      registry: { xm: '0.1.0', panel: '0.9.0' },
    });
    // The fetched marketplace is the repo's own, which does carry `build`.
    expect(JSON.parse(readFileSync(join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8'))
      .plugins.map((p) => p.name)).toContain('build');

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    expect(readFileSync(calls, 'utf8')).toContain('claude plugin install build@xm -s user');
  }, 30_000);

  // `claude plugin marketplace update` can exit 0 without moving the clone. The
  // plan then compares the registry with the stale clone, calls everything
  // current, and the run used to report success while installing nothing.
  test('fails when the marketplace clone stays behind the released version', () => {
    const { home, env } = fixture({ installedVersion: '0.0.1', withClaude: true });
    seedPluginState(home, { market: { xm: '0.0.1' }, registry: { xm: '0.0.1' } });

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`The xm marketplace clone is still at 0.0.1, but ${VERSION} is released`);
    expect(result.stdout).not.toContain('Claude plugins are already current');
    expect(result.stdout).not.toContain('Claude plugins are ready');
  }, 30_000);

  test('fails when claude plugin update exits 0 without moving the plugin', () => {
    const { home, env } = fixture({ installedVersion: '0.1.0', withClaude: true });
    seedPluginState(home, { market: { xm: VERSION }, registry: { xm: '0.1.0' } });

    const result = spawnSync('bash', [SCRIPT, '--yes'], {
      cwd: home, env: { ...env, XM_TEST_CLAUDE_NOOP: '1' }, encoding: 'utf8', timeout: 60_000,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Claude plugins did not reach the marketplace version:');
    expect(result.stderr).toContain(`xm 0.1.0 (expected ${VERSION})`);
    expect(result.stdout).not.toContain('Claude plugins are ready');
  }, 30_000);

  // With no plugin named anywhere the plan has zero lines: the planner lists nothing and the
  // fallback has no names to walk. Nothing was compared or installed, yet the script printed
  // "already current" right after its own "could not compare" warning.
  test('fails when neither the marketplace nor its clone names a plugin', () => {
    const { home, calls, env } = fixture({ withClaude: true });
    // install.sh takes its repo root from its own location, so it runs from a checkout
    // whose marketplace.json lists no plugin. The rest of the bundle links to the real one.
    const checkout = join(home, 'checkout');
    mkdirSync(join(checkout, 'xm'), { recursive: true });
    mkdirSync(join(checkout, '.claude-plugin'), { recursive: true });
    for (const entry of readdirSync(join(REPO, 'xm'))) {
      if (entry === 'scripts') cpSync(join(REPO, 'xm', entry), join(checkout, 'xm', entry), { recursive: true });
      else symlinkSync(join(REPO, 'xm', entry), join(checkout, 'xm', entry));
    }
    writeFileSync(join(checkout, 'package.json'), JSON.stringify({ version: VERSION }));
    writeFileSync(join(checkout, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'xm', plugins: [] }));

    const result = spawnSync('bash', [join(checkout, 'xm', 'scripts', 'install.sh'), '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });

    expect(result.stdout).not.toContain('Claude plugins are already current');
    expect(result.stderr).toContain('No xm plugin list was available');
    expect(result.status).toBe(1);
    expect(readFileSync(calls, 'utf8')).not.toMatch(/claude plugin (install|update) /);
  }, 30_000);

  // The next two runs are not updates: xm is already at the installer version, so
  // install.sh installs what is missing and leaves a stale plugin to `xm update`.
  test('reports "already current" when every plugin matches the marketplace', () => {
    const { home, calls, env } = fixture({ withClaude: true });
    seedPluginState(home, { market: MARKET, registry: MARKET });

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    expect(result.stdout).toContain(`${Object.keys(MARKET).length} plugin(s) already at the marketplace version; skipped.`);
    expect(result.stdout).toContain('Claude plugins are already current. No restart needed.');
    const log = readFileSync(calls, 'utf8');
    expect(log).not.toMatch(/claude plugin (install|update) /);
    expect(log).not.toContain('claude plugin marketplace update');
  }, 30_000);

  // Three plugins differ from the marketplace and only one has a known gap. The other two
  // have no version on one side, and counting them would report an upgrade nobody can name.
  test('holds a stale plugin without updating it and counts only a known version gap', () => {
    const [stale, cloneUnversioned, registryUnversioned] = SUB_PLUGINS;
    const { home, calls, env } = fixture({ withClaude: true });
    seedPluginState(home, { market: MARKET, registry: { ...MARKET, [stale]: '0.0.1' } });
    dropVersion(home, { market: [cloneUnversioned], registry: [registryUnversioned] });

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    expect(result.stdout).toContain(`  → ${stale} (0.0.1 installed, ${MARKET[stale]} available — run 'xm update' to upgrade)`);
    expect(result.stdout).toContain(`  → ${cloneUnversioned} (already installed; version unknown)`);
    expect(result.stdout).toContain(`  → ${registryUnversioned} (already installed; version unknown)`);
    expect(result.stdout).toContain('Claude plugins unchanged; 1 plugin(s) have a newer version available.');
    const log = readFileSync(calls, 'utf8');
    expect(log).not.toMatch(/claude plugin (install|update) /);
    expect(log).not.toContain('claude plugin marketplace update');
  }, 30_000);

  // An update run must still update a plugin whose version is unknown on one side, and
  // the line it prints must not carry a blank version or an arrow with nothing after it.
  test('updates a plugin with an unknown version and prints no blank version', () => {
    const [cloneUnversioned, registryUnversioned] = SUB_PLUGINS;
    const { home, calls, env } = fixture({ withClaude: true });
    seedPluginState(home, { market: MARKET, registry: { ...MARKET, xm: '0.1.0' } });
    dropVersion(home, { market: [cloneUnversioned], registry: [registryUnversioned] });

    const result = spawnSync('bash', [SCRIPT, '--yes'], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0) throw new Error(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);

    expect(result.stdout).toContain(`  → ${cloneUnversioned} (update from ${MARKET[cloneUnversioned]})`);
    expect(result.stdout).toContain(`  → ${registryUnversioned} (update)`);
    const log = readFileSync(calls, 'utf8');
    expect(log).toContain(`claude plugin update ${cloneUnversioned}@xm -s user`);
    expect(log).toContain(`claude plugin update ${registryUnversioned}@xm -s user`);
  }, 30_000);
});
