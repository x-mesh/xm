import { afterAll, describe, test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import {
  mkdtempSync, mkdirSync, copyFileSync, readdirSync, readFileSync, writeFileSync,
  existsSync, statSync, unlinkSync, chmodSync, symlinkSync, cpSync, realpathSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import * as merge from '../xm/lib/install/merge.mjs';
import { LOCK_TTL_MS } from '../xm/lib/install/types.mjs';
import { buildManifest, writeManifest } from '../xm/lib/install/manifest.mjs';
import { codexMarketplaceName, renderCodexPluginManifest, renderCodexSkill } from '../xm/lib/install/transform/codex.mjs';
import { checksumFiles } from '../xm/lib/install/util/reference-checksum.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const CLI = join(REPO, 'xm', 'lib', 'install', 'install-cli.mjs');
const SKILLS = join(REPO, 'xm', 'skills');
const LIB = join(REPO, 'xm', 'lib');
const TEMP_ROOTS = [];

function makeTmp(prefix) {
  const path = mkdtempSync(join(tmpdir(), prefix));
  TEMP_ROOTS.push(path);
  return path;
}

afterAll(() => {
  for (const path of TEMP_ROOTS) rmSync(path, { recursive: true, force: true });
});

// `--verify` without --scope also checks the global install under HOME, so the
// developer's real ~/.codex or ~/.claude state must never decide a test result.
const ISOLATED_HOME = makeTmp('xm-install-home-');

function run(args, opts = {}) {
  const env = opts.env ?? process.env;
  const result = spawnSync('node', [CLI, ...args], {
    cwd: opts.cwd ?? process.cwd(),
    encoding: 'utf8',
    timeout: 30_000,
    input: opts.input,
    env: { ...env, HOME: env.HOME === process.env.HOME ? ISOLATED_HOME : env.HOME },
  });
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    status: result.status ?? -1,
  };
}

function seedTmp() {
  const tmp = makeTmp('xm-install-');
  mkdirSync(join(tmp, '.claude'), { recursive: true });
  copyFileSync(join(REPO, '.claude', 'settings.json'), join(tmp, '.claude', 'settings.json'));
  cpSync(join(REPO, '.claude', 'hooks'), join(tmp, '.claude', 'hooks'), { recursive: true });
  return tmp;
}

function hashDir(dir) {
  if (!existsSync(dir)) return '';
  return readdirSync(dir, { recursive: true }).sort().map((f) => {
    const fp = join(dir, f);
    if (!existsSync(fp) || !statSync(fp).isFile()) return '';
    return f + ':' + createHash('sha256').update(readFileSync(fp)).digest('hex').slice(0, 12);
  }).filter(Boolean).join('|');
}

function hookCommands(document) {
  return Object.values(document.hooks ?? {}).flatMap((groups) =>
    Array.isArray(groups) ? groups.flatMap((group) =>
      Array.isArray(group?.hooks) ? group.hooks.map((hook) => hook.command) : []) : []);
}

const EXPECTED_SKILL_COUNT = readdirSync(SKILLS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(SKILLS, entry.name, 'SKILL.md')))
  .length;
const EXPECTED_REFERENCE_COUNT = readdirSync(SKILLS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(SKILLS, entry.name, 'SKILL.md')))
  .reduce((count, entry) => {
    const refsDir = join(SKILLS, entry.name, 'references');
    if (!existsSync(refsDir)) return count;
    return count + readdirSync(refsDir, { recursive: true })
      .filter((file) => file.endsWith('.md') && statSync(join(refsDir, file)).isFile())
      .length;
  }, 0);
const EXPECTED_CURSOR_RULE_COUNT = EXPECTED_SKILL_COUNT + EXPECTED_REFERENCE_COUNT;
const EXPECTED_KIRO_MANUAL_COUNT = EXPECTED_CURSOR_RULE_COUNT - EXPECTED_SKILL_COUNT;

describe('install-cli — input validation (R-SEC-04)', () => {
  test('help does not advertise reserved --auto-detect', () => {
    const r = run(['--help']);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('--auto-detect');
  });
  test('--auto-detect fails loudly until implemented', () => {
    const r = run(['--auto-detect', '--skills-dir', SKILLS, '--lib-dir', LIB]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/reserved and not implemented/);
  });
  test('--target unknown rejected', () => {
    const r = run(['--target', 'evil', '--skills-dir', SKILLS, '--lib-dir', LIB]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/unknown target/i);
  });
  test('--target with shell metacharacter rejected', () => {
    const r = run(['--target', 'cursor;rm', '--skills-dir', SKILLS, '--lib-dir', LIB]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/shell metacharacters|forbidden/i);
  });
});

describe('install-cli — --list and --dry-run (no fs writes)', () => {
  test('--list produces 5-target plan, no fs side effects', () => {
    const tmp = seedTmp();
    const r = run(['--list', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/# cursor/);
    expect(r.stdout).toMatch(/# codex/);
    expect(r.stdout).toMatch(/# kiro/);
    expect(r.stdout).toMatch(/# antigravity/);
    expect(r.stdout).toMatch(/# opencode/);
    expect(r.stdout).toContain(join('plugins', 'xm', 'skills', 'build', 'references', 'phases', 'plan.md'));
    expect(r.stdout).toContain(join('.agents', 'skills', 'xm-build', 'references', 'phases', 'plan.md'));
    expect(r.stdout).not.toMatch(/CLI reference\(s\) point to missing files/);
    expect(existsSync(join(tmp, '.cursor'))).toBe(false);
    expect(existsSync(join(tmp, '.codex'))).toBe(false);
    expect(existsSync(join(tmp, '.opencode'))).toBe(false);
  });
  test('--list reaches a slow reader in full', () => {
    const tmp = seedTmp();
    const command = `node "${CLI}" --list --skills-dir "${SKILLS}" --lib-dir "${LIB}"`;
    const direct = join(tmp, 'direct.txt');
    const r = spawnSync('sh', ['-c', `${command} > "${direct}"; ${command} | (sleep 1; cat)`], { cwd: tmp, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const expected = readFileSync(direct, 'utf8');
    expect(expected.length).toBeGreaterThan(65536);
    expect(r.stdout.length).toBe(expected.length);
  });
  test('--dry-run leaves fs untouched', () => {
    const tmp = seedTmp();
    run(['--dry-run', '--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(existsSync(join(tmp, '.cursor'))).toBe(false);
  });
});

describe('install-cli — install + idempotency (SC1, SC5)', () => {
  test('installs cursor rules and hooks.json', () => {
    const tmp = seedTmp();
    const r = run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);
    const rules = readdirSync(join(tmp, '.cursor', 'rules')).filter((f) => f.endsWith('.mdc'));
    expect(rules.length).toBe(EXPECTED_CURSOR_RULE_COUNT);
    expect(existsSync(join(tmp, '.cursor', 'hooks.json'))).toBe(true);
  });
  test('idempotent: re-run produces zero diff', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const before = hashDir(join(tmp, '.cursor', 'rules'));
    const r = run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const after = hashDir(join(tmp, '.cursor', 'rules'));
    expect(after).toBe(before);
    expect(r.stdout).toMatch(/unchanged: \d+/);
  });
  test('codex writes an xm Plugin with native Skills and marketplace entry', () => {
    const tmp = seedTmp();
    const r = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);
    expect(existsSync(join(tmp, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(tmp, '.codex', 'prompts'))).toBe(false);
    const standaloneSkills = readdirSync(join(tmp, '.agents', 'skills'));
    expect(standaloneSkills.length).toBe(EXPECTED_SKILL_COUNT);
    const standaloneOp = readFileSync(join(tmp, '.agents', 'skills', 'xm-op', 'SKILL.md'), 'utf8');
    expect(standaloneOp).toMatch(/^---\nname: xm-op\ndescription: /);
    expect(standaloneOp).toContain('`$xm-op` or `$xm:op`');
    const standaloneBuild = readFileSync(join(tmp, '.agents', 'skills', 'xm-build', 'SKILL.md'), 'utf8');
    expect(standaloneBuild).toContain('`$xm-build` or `$xm:build`');
    expect(standaloneBuild).not.toContain('<!-- [See:');
    expect(Buffer.byteLength(standaloneBuild, 'utf8')).toBeLessThan(60 * 1024);
    const pluginRoot = join(tmp, 'plugins', 'xm');
    const plugin = JSON.parse(readFileSync(join(pluginRoot, '.codex-plugin', 'plugin.json'), 'utf8'));
    expect(plugin.name).toBe('xm');
    expect(plugin.version).toBe(JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version);
    expect(plugin.skills).toBe('./skills/');
    expect(readdirSync(join(pluginRoot, 'skills')).length).toBe(EXPECTED_SKILL_COUNT);
    const opSkill = readFileSync(join(pluginRoot, 'skills', 'op', 'SKILL.md'), 'utf8');
    expect(opSkill).toMatch(/^---\nname: op\ndescription: /);
    expect(opSkill).toContain('`$xm-op` or `$xm:op`');
    const sourceReference = join(SKILLS, 'build', 'references', 'phases', 'plan.md');
    const pluginReference = join(pluginRoot, 'skills', 'build', 'references', 'phases', 'plan.md');
    const standaloneReference = join(tmp, '.agents', 'skills', 'xm-build', 'references', 'phases', 'plan.md');
    expect(readFileSync(pluginReference, 'utf8')).toBe(readFileSync(sourceReference, 'utf8'));
    expect(readFileSync(standaloneReference, 'utf8')).toBe(readFileSync(sourceReference, 'utf8'));
    const marketplace = JSON.parse(readFileSync(join(tmp, '.agents', 'plugins', 'marketplace.json'), 'utf8'));
    expect(marketplace.name).toStartWith('xm-');
    expect(marketplace.plugins.find((entry) => entry.name === 'xm')?.source.path).toBe('./plugins/xm');
    expect(r.stdout).toContain('codex plugin marketplace add');
    expect(r.stdout).toContain(`codex plugin add xm@${marketplace.name}`);
    expect(r.stdout).toContain('codex features enable hooks');
    expect(r.stdout).toContain('[features] hooks = true');
    expect(r.stdout).not.toContain('codex config set features.codex_hooks true');
    expect(r.stdout).not.toContain('codex_hooks');
    const installedHook = join(tmp, '.codex', 'xm', 'hooks', 'xm-last-inject.sh');
    expect(existsSync(installedHook)).toBe(true);
    expect(readFileSync(installedHook, 'utf8'))
      .toBe(readFileSync(join(REPO, '.claude', 'hooks', 'xm-last-inject.sh'), 'utf8'));
    expect(readFileSync(join(tmp, '.codex', 'hooks.json'), 'utf8'))
      .toContain('bash \\".codex/xm/hooks/xm-last-inject.sh\\"');
    expect(r.stdout).toContain('mirrored 3 referenced hook file(s)');
  });
  test('codex standalone alias uses the searchable xm-prefixed name', () => {
    const alias = renderCodexSkill({
      pluginName: 'op',
      skillName: 'op',
      description: 'Strategy orchestration',
      body: '# op',
      references: [],
    }, { scope: 'local' }, 'xm-op');
    expect(alias).toMatch(/^---\nname: xm-op\ndescription: /);
    expect(alias).toContain('`$xm-op` or `$xm:op`');
  });
  test('codex cleans up sidecars for a deleted source reference', () => {
    const tmp = seedTmp();
    const sourceRoot = makeTmp('xm-codex-sidecars-');
    const skillsCopy = join(sourceRoot, 'skills');
    cpSync(SKILLS, skillsCopy, { recursive: true });
    copyFileSync(join(REPO, 'package.json'), join(sourceRoot, 'package.json'));
    const reference = join('references', 'ask-user-question-rule.md');
    const pluginReference = join(tmp, 'plugins', 'xm', 'skills', 'build', reference);
    const standaloneReference = join(tmp, '.agents', 'skills', 'xm-build', reference);

    expect(run(['--target', 'codex', '--skills-dir', skillsCopy, '--lib-dir', LIB, '--allow-unverified'], { cwd: tmp }).status).toBe(0);
    expect(existsSync(pluginReference)).toBe(true);
    expect(existsSync(standaloneReference)).toBe(true);

    unlinkSync(join(skillsCopy, 'build', reference));
    const reinstall = run(['--target', 'codex', '--skills-dir', skillsCopy, '--lib-dir', LIB, '--allow-unverified'], { cwd: tmp });
    expect(reinstall.status).toBe(0);
    expect(existsSync(pluginReference)).toBe(false);
    expect(existsSync(standaloneReference)).toBe(false);
    expect(run(['--verify', '--target', 'codex'], { cwd: tmp }).status).toBe(0);
  });
  test('codex cachebuster replaces existing build metadata for an active-cache refresh', () => {
    const tmp = seedTmp();
    const env = { ...process.env, XM_CODEX_CACHEBUSTER: 'local-20260721-120000' };
    const r = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp, env });
    expect(r.status).toBe(0);
    const plugin = JSON.parse(readFileSync(join(tmp, 'plugins', 'xm', '.codex-plugin', 'plugin.json'), 'utf8'));
    const base = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version.split('+', 1)[0];
    expect(plugin.version).toBe(`${base}+codex.local-20260721-120000`);
  });
  test('codex cachebuster rejects invalid SemVer build tokens', () => {
    const tmp = seedTmp();
    const env = { ...process.env, XM_CODEX_CACHEBUSTER: 'bad token' };
    const r = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp, env });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('invalid XM_CODEX_CACHEBUSTER');
  });
  test('codex plugin manifest accepts prerelease with build metadata', () => {
    const manifest = JSON.parse(renderCodexPluginManifest('1.2.3-rc.1+build.7'));
    expect(manifest.version).toBe('1.2.3-rc.1+build.7');
    expect(() => renderCodexPluginManifest('01.2.3')).toThrow(/must be semver/);
    expect(() => renderCodexPluginManifest('1.2.3-01')).toThrow(/must be semver/);
    expect(() => renderCodexPluginManifest('1.2.3+build..7')).toThrow(/must be semver/);
  });
  test('codex marketplace merge preserves existing plugins and uninstall removes only xm', () => {
    const tmp = seedTmp();
    const marketplacePath = join(tmp, '.agents', 'plugins', 'marketplace.json');
    mkdirSync(join(tmp, '.agents', 'plugins'), { recursive: true });
    writeFileSync(marketplacePath, JSON.stringify({
      name: 'team-local',
      interface: { displayName: 'Team Local' },
      plugins: [{ name: 'existing', source: { source: 'local', path: './plugins/existing' } }],
    }, null, 2));
    const installed = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(installed.status).toBe(0);
    expect(installed.stdout).toContain('codex plugin add xm@team-local');
    let marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8'));
    expect(marketplace.plugins.map((entry) => entry.name)).toEqual(['existing', 'xm']);
    const removed = run(['--uninstall', '--target', 'codex'], { cwd: tmp });
    expect(removed.status).toBe(0);
    expect(existsSync(join(tmp, '.agents', 'skills', 'xm-op', 'SKILL.md'))).toBe(false);
    marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8'));
    expect(marketplace.name).toBe('team-local');
    expect(marketplace.interface.displayName).toBe('Team Local');
    expect(marketplace.plugins.map((entry) => entry.name)).toEqual(['existing']);
  });
  test('codex local marketplace names stay unique for projects with the same basename', () => {
    const first = codexMarketplaceName({ scope: 'local', installRoot: '/workspace/a/project' });
    const second = codexMarketplaceName({ scope: 'local', installRoot: '/workspace/b/project' });
    expect(first).not.toBe(second);
    expect(first).toMatch(/^xm-project-[0-9a-f]{8}$/);
    expect(second).toMatch(/^xm-project-[0-9a-f]{8}$/);
    expect(codexMarketplaceName({ scope: 'global', installRoot: '/ignored' })).toBe('personal');
  });
  test('codex migration removes unchanged legacy prompts and only the xm AGENTS block', () => {
    const tmp = seedTmp();
    const promptPath = join(tmp, '.codex', 'prompts', 'xm-op.md');
    const dispatcherPath = join(tmp, '.agents', 'skills', 'xm', 'SKILL.md');
    const agentsPath = join(tmp, 'AGENTS.md');
    mkdirSync(dirname(promptPath), { recursive: true });
    mkdirSync(dirname(dispatcherPath), { recursive: true });
    writeFileSync(promptPath, 'legacy prompt\n');
    writeFileSync(dispatcherPath, 'legacy dispatcher\n');
    writeFileSync(agentsPath, '# user rules\n\n<!-- xm:BEGIN v2 -->\nlegacy index\n<!-- xm:END -->\n');
    writeManifest(buildManifest({
      target: 'codex',
      scope: 'local',
      installRoot: tmp,
      entries: [
        { relativePath: '.codex/prompts/xm-op.md', content: 'legacy prompt\n', mode: 0o644 },
        { relativePath: '.agents/skills/xm/SKILL.md', content: 'legacy dispatcher\n', mode: 0o644 },
        { relativePath: 'AGENTS.md', content: readFileSync(agentsPath, 'utf8'), mode: 0o644 },
      ],
    }));
    const migrated = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(migrated.status).toBe(0);
    expect(existsSync(promptPath)).toBe(false);
    expect(existsSync(dispatcherPath)).toBe(false);
    expect(readFileSync(agentsPath, 'utf8')).toContain('# user rules');
    expect(readFileSync(agentsPath, 'utf8')).not.toContain('xm:BEGIN');
  });
  test('codex migration removes the folders of a retired skill but keeps user files', () => {
    const tmp = seedTmp();
    const retired = {
      'plugins/xm/skills/extreme/SKILL.md': 'retired skill\n',
      'plugins/xm/skills/extreme/references/measured.md': 'retired reference\n',
      '.agents/skills/xm-extreme/SKILL.md': 'retired standalone\n',
    };
    for (const [relativePath, content] of Object.entries(retired)) {
      mkdirSync(dirname(join(tmp, relativePath)), { recursive: true });
      writeFileSync(join(tmp, relativePath), content);
    }
    const userNote = join(tmp, '.agents', 'skills', 'xm-extreme', 'my-notes.md');
    writeFileSync(userNote, 'mine\n');
    writeManifest(buildManifest({
      target: 'codex',
      scope: 'local',
      installRoot: tmp,
      entries: Object.entries(retired).map(([relativePath, content]) => ({ relativePath, content, mode: 0o644 })),
    }));
    const migrated = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(migrated.status).toBe(0);
    expect(migrated.stderr).not.toContain('failed stale cleanup');
    expect(existsSync(join(tmp, 'plugins', 'xm', 'skills', 'extreme'))).toBe(false);
    expect(existsSync(join(tmp, '.agents', 'skills', 'xm-extreme', 'SKILL.md'))).toBe(false);
    expect(readFileSync(userNote, 'utf8')).toBe('mine\n');
  });
  test('codex migration preserves AGENTS block owned by antigravity', () => {
    const tmp = seedTmp();
    const agentsPath = join(tmp, 'AGENTS.md');
    const agentsContent = '# user rules\n\n<!-- xm:BEGIN v2 -->\nshared index\n<!-- xm:END -->\n';
    writeFileSync(agentsPath, agentsContent);
    for (const target of /** @type {const} */ (['codex', 'antigravity'])) {
      writeManifest(buildManifest({
        target,
        scope: 'local',
        installRoot: tmp,
        entries: [{ relativePath: 'AGENTS.md', content: agentsContent, mode: 0o644 }],
      }));
    }
    const migrated = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(migrated.status).toBe(0);
    expect(migrated.stderr).toContain('preserved shared stale marker AGENTS.md');
    expect(readFileSync(agentsPath, 'utf8')).toBe(agentsContent);
  });
  test('kiro steering inclusion matches skill and reference counts', () => {
    const tmp = seedTmp();
    run(['--target', 'kiro', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const files = readdirSync(join(tmp, '.kiro', 'steering'));
    expect(files.length).toBe(EXPECTED_CURSOR_RULE_COUNT);
    const counts = files.map((f) => (readFileSync(join(tmp, '.kiro', 'steering', f), 'utf8').match(/^inclusion: (\w+)/m) || [, '?'])[1])
      .reduce((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
    expect(counts.auto).toBe(EXPECTED_SKILL_COUNT);
    expect(counts.manual).toBe(EXPECTED_KIRO_MANUAL_COUNT);
  });
  test('antigravity keeps its AGENTS.md index alongside codex Plugin output', () => {
    const tmp = seedTmp();
    run(['--target', 'codex,antigravity', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(readdirSync(tmp).filter((f) => f === 'AGENTS.md').length).toBe(1);
    expect(readdirSync(join(tmp, '.agent', 'skills')).length).toBe(EXPECTED_SKILL_COUNT);
  });
  test('opencode writes native SKILL.md files with frontmatter', () => {
    const tmp = seedTmp();
    const r = run(['--target', 'opencode', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);
    const skills = readdirSync(join(tmp, '.opencode', 'skills'));
    expect(skills.length).toBe(EXPECTED_SKILL_COUNT);
    const skillFile = join(tmp, '.opencode', 'skills', 'xm-build', 'SKILL.md');
    expect(readFileSync(skillFile, 'utf8')).toMatch(/^---\nname: "xm-build"\ndescription: /);
    expect(existsSync(join(tmp, '.opencode', 'xm', 'lib', 'x-build-cli.mjs'))).toBe(true);
    expect(existsSync(join(tmp, '.opencode', 'xm', 'manifest.json'))).toBe(true);
  });
});

describe('install-cli — shared Codex hooks ownership', () => {
  test('merges event/handler entries and preserves non-xm fields across re-install', () => {
    const tmp = seedTmp();
    mkdirSync(join(tmp, '.codex'), { recursive: true });
    const externalCommand = 'bash "$HOME/.codex/hooks/mem-mesh-session-start.sh"';
    writeFileSync(join(tmp, '.codex', 'hooks.json'), JSON.stringify({
      version: 1,
      custom: { owner: 'mem-mesh' },
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: externalCommand, timeout: 30 }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'bash "$HOME/.codex/hooks/mem-mesh-stop.sh"' }] }],
      },
    }, null, 2));

    const first = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(first.status).toBe(0);
    const installed = JSON.parse(readFileSync(join(tmp, '.codex', 'hooks.json'), 'utf8'));
    expect(installed.version).toBe(1);
    expect(installed.custom).toEqual({ owner: 'mem-mesh' });
    expect(hookCommands(installed)).toContain(externalCommand);
    expect(hookCommands(installed).some((command) => command.includes('.codex/xm/hooks/'))).toBe(true);
    const ownership = JSON.parse(readFileSync(join(tmp, '.codex', 'xm', 'manifest.json'), 'utf8')).hookOwnership;
    expect(ownership).toBeDefined();

    const second = run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(second.status).toBe(0);
    const reinstalled = JSON.parse(readFileSync(join(tmp, '.codex', 'hooks.json'), 'utf8'));
    expect(hookCommands(reinstalled).filter((command) => command === externalCommand)).toHaveLength(1);
    const xmCommands = hookCommands(reinstalled).filter((command) => command.includes('.codex/xm/hooks/'));
    expect(new Set(xmCommands).size).toBe(xmCommands.length);
  });

  test('verify allows external handler changes but detects a missing xm handler', () => {
    const tmp = seedTmp();
    run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const hooksPath = join(tmp, '.codex', 'hooks.json');
    const hooks = JSON.parse(readFileSync(hooksPath, 'utf8'));
    // xm now owns a Stop handler too (trace-session close), so an external change
    // is an added group, not a replacement of the whole event.
    hooks.hooks.Stop = [...(hooks.hooks.Stop || []), { hooks: [{ type: 'command', command: 'bash "$HOME/.codex/hooks/other-stop.sh"' }] }];
    writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + '\n');
    const externalChange = run(['--verify', '--target', 'codex'], { cwd: tmp });
    expect(externalChange.status).toBe(0);
    expect(externalChange.stdout).toContain('hook ownership: ok');

    const event = Object.keys(hooks.hooks).find((name) =>
      hooks.hooks[name].some((group) => group.hooks?.some((hook) => hook.command?.includes('.codex/xm/hooks/'))));
    expect(event).toBeDefined();
    const group = hooks.hooks[event].find((entry) =>
      entry.hooks?.some((hook) => hook.command?.includes('.codex/xm/hooks/')));
    group.hooks = group.hooks.filter((hook) => !hook.command?.includes('.codex/xm/hooks/'));
    writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + '\n');
    const missingOwned = run(['--verify', '--target', 'codex'], { cwd: tmp });
    expect(missingOwned.status).not.toBe(0);
    expect(missingOwned.stdout).toMatch(/hook ownership: FAIL \(1 owned handler\(s\) missing\)/);
  });

  test('uninstall removes only xm handlers and leaves the shared file', () => {
    const tmp = seedTmp();
    mkdirSync(join(tmp, '.codex'), { recursive: true });
    const externalCommand = 'bash "$HOME/.codex/hooks/mem-mesh-session-start.sh"';
    writeFileSync(join(tmp, '.codex', 'hooks.json'), JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: externalCommand }] }] },
    }, null, 2));
    run(['--target', 'codex', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });

    const removed = run(['--uninstall', '--target', 'codex'], { cwd: tmp });
    expect(removed.status).toBe(0);
    expect(existsSync(join(tmp, '.codex', 'hooks.json'))).toBe(true);
    const remaining = JSON.parse(readFileSync(join(tmp, '.codex', 'hooks.json'), 'utf8'));
    expect(hookCommands(remaining)).toContain(externalCommand);
    expect(hookCommands(remaining).some((command) => command.includes('.codex/xm/hooks/'))).toBe(false);
  });
});

describe('install-cli — interactive selection', () => {
  test('--interactive prompts for global scope and selected targets', () => {
    const tmp = seedTmp();
    const fakeHome = join(tmp, 'fakehome');
    mkdirSync(fakeHome, { recursive: true });

    const r = run(['--interactive', '--skills-dir', SKILLS, '--lib-dir', LIB], {
      cwd: tmp,
      input: '2\n1,5\n',
      env: { ...process.env, HOME: fakeHome },
    });

    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/xm install interactive/);
    expect(r.stdout).toMatch(/Selected: global -> cursor, opencode/);
    expect(r.stdout).toMatch(/# cursor \(global\)/);
    expect(r.stdout).toMatch(/# opencode \(global\)/);
    expect(r.stdout).not.toMatch(/# codex \(global\)/);
    expect(existsSync(join(fakeHome, '.cursor', 'skills', 'xm-build', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(fakeHome, '.config', 'opencode', 'skills', 'xm-build', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(fakeHome, '.config', 'opencode', 'xm', 'lib', 'x-build-cli.mjs'))).toBe(true);
  });

  test('--interactive with empty stdin fails instead of installing defaults', () => {
    const tmp = seedTmp();
    const r = run(['--interactive', '--skills-dir', SKILLS, '--lib-dir', LIB], {
      cwd: tmp,
      input: '',
    });

    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/requires terminal input/);
    expect(existsSync(join(tmp, '.cursor'))).toBe(false);
  });
});

describe('install-cli — supply-chain guard (R-SEC-02)', () => {
  test('mismatched checksum aborts install', () => {
    const tmp = seedTmp();
    const fakeSkillsRoot = makeTmp('xm-fake-skills-');
    const fakeSkills = join(fakeSkillsRoot, 'skills');
    mkdirSync(join(fakeSkills, 'handoff'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkills, 'handoff', 'SKILL.md'));
    writeFileSync(join(fakeSkillsRoot, 'skills.checksums.json'), JSON.stringify({
      version: 1,
      skills: [{ plugin: 'handoff', sha256: '0'.repeat(64), bytes: 0 }],
    }));
    const r = run(['--target', 'cursor', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--list'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/R-SEC-02/);
  });
  test('--allow-unverified bypasses checksum guard', () => {
    const tmp = seedTmp();
    const fakeSkillsRoot = makeTmp('xm-fake-skills-');
    const fakeSkills = join(fakeSkillsRoot, 'skills');
    mkdirSync(join(fakeSkills, 'handoff'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkills, 'handoff', 'SKILL.md'));
    writeFileSync(join(fakeSkillsRoot, 'skills.checksums.json'), JSON.stringify({
      version: 1,
      skills: [{ plugin: 'handoff', sha256: '0'.repeat(64), bytes: 0 }],
    }));
    const r = run(['--target', 'cursor', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--allow-unverified'], { cwd: tmp });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/bypassed source verification/);
    const manifest = JSON.parse(readFileSync(join(tmp, '.cursor', 'xm', 'manifest.json'), 'utf8'));
    expect(manifest.files.length).toBeGreaterThan(0);
    expect(manifest.files.every(entry => entry.unverified === true)).toBe(true);
  });
  test('missing checksum registry fails without an explicit opt-out', () => {
    const tmp = seedTmp();
    const sourceRoot = makeTmp('xm-missing-registry-');
    const fakeSkills = join(sourceRoot, 'skills');
    mkdirSync(join(fakeSkills, 'handoff'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkills, 'handoff', 'SKILL.md'));

    const r = run(['--target', 'cursor', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--list'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('R-SEC-02');
    expect(r.stderr).toContain('checksum registry not found');
    expect(existsSync(join(tmp, '.cursor', 'xm', 'manifest.json'))).toBe(false);
  });
  test('missing registry opt-out is visible and marks every manifest entry unverified', () => {
    const tmp = seedTmp();
    const sourceRoot = makeTmp('xm-missing-registry-optout-');
    const fakeSkills = join(sourceRoot, 'skills');
    mkdirSync(join(fakeSkills, 'handoff'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkills, 'handoff', 'SKILL.md'));

    const r = run(['--target', 'cursor', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--allow-unverified'], { cwd: tmp });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('bypassed source verification');
    expect(r.stdout).toContain('manifest entries flagged unverified=true');
    const manifest = JSON.parse(readFileSync(join(tmp, '.cursor', 'xm', 'manifest.json'), 'utf8'));
    expect(manifest.files.length).toBeGreaterThan(0);
    expect(manifest.files.every(entry => entry.unverified === true)).toBe(true);
  });
  test.each([
    ['unknown scanned skill', 'unregistered scanned skill'],
    ['stale registry row', 'stale registry skill'],
    ['duplicate registry row', 'duplicate registry plugin'],
  ])('fails closed on %s', (_label, expectedMessage) => {
    const tmp = seedTmp();
    const fakeSkillsRoot = makeTmp('xm-fake-registry-set-');
    const fakeSkills = join(fakeSkillsRoot, 'skills');
    mkdirSync(join(fakeSkills, 'handoff'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkills, 'handoff', 'SKILL.md'));
    const skillBytes = readFileSync(join(fakeSkills, 'handoff', 'SKILL.md'));
    const handoff = {
      plugin: 'handoff',
      sha256: createHash('sha256').update(skillBytes).digest('hex'),
      bytes: skillBytes.length,
      referencesSha256: checksumFiles([]),
      referenceFiles: 0,
      referenceBytes: 0,
      assetsSha256: checksumFiles([]),
      assetFiles: 0,
      assetBytes: 0,
    };
    const rows = expectedMessage.startsWith('unregistered')
      ? []
      : expectedMessage.startsWith('stale')
        ? [handoff, { ...handoff, plugin: 'ghost' }]
        : [handoff, { ...handoff }];
    writeFileSync(join(fakeSkillsRoot, 'skills.checksums.json'), JSON.stringify({ version: 3, skills: rows }));

    const r = run(['--target', 'cursor', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--list'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('R-SEC-02');
    expect(r.stderr).toContain(expectedMessage);
  });
  test('reference-only checksum drift aborts install', () => {
    const tmp = seedTmp();
    const fakeSkillsRoot = makeTmp('xm-fake-reference-drift-');
    const fakeSkills = join(fakeSkillsRoot, 'skills');
    const fakeSkillDir = join(fakeSkills, 'handoff');
    mkdirSync(join(fakeSkillDir, 'references', 'nested'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkillDir, 'SKILL.md'));
    writeFileSync(join(fakeSkillDir, 'references', 'nested', 'contract.md'), 'tampered reference\n');
    const skillBytes = readFileSync(join(fakeSkillDir, 'SKILL.md'));
    writeFileSync(join(fakeSkillsRoot, 'skills.checksums.json'), JSON.stringify({
      version: 2,
      skills: [{
        plugin: 'handoff',
        sha256: createHash('sha256').update(skillBytes).digest('hex'),
        bytes: skillBytes.length,
        referencesSha256: '0'.repeat(64),
        referenceFiles: 1,
        referenceBytes: 19,
      }],
    }));

    const r = run(['--target', 'codex', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--list'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/R-SEC-02/);
    expect(r.stderr).toMatch(/refs:/);
  });
  test.each(['missing', 'tampered'])('%s asset aborts install under registry schema v3', (state) => {
    const tmp = seedTmp();
    const fakeSkillsRoot = makeTmp(`xm-fake-asset-${state}-`);
    const fakeSkills = join(fakeSkillsRoot, 'skills');
    const fakeSkillDir = join(fakeSkills, 'handoff');
    mkdirSync(join(fakeSkillDir, 'lenses'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkillDir, 'SKILL.md'));
    if (state === 'tampered') writeFileSync(join(fakeSkillDir, 'lenses', 'security.md'), 'tampered asset\n');
    const skillBytes = readFileSync(join(fakeSkillDir, 'SKILL.md'));
    const trustedAsset = { relativePath: 'lenses/security.md', body: 'trusted asset\n' };
    writeFileSync(join(fakeSkillsRoot, 'skills.checksums.json'), JSON.stringify({
      version: 3,
      skills: [{
        plugin: 'handoff',
        sha256: createHash('sha256').update(skillBytes).digest('hex'),
        bytes: skillBytes.length,
        referencesSha256: checksumFiles([]),
        referenceFiles: 0,
        referenceBytes: 0,
        assetsSha256: checksumFiles([trustedAsset]),
        assetFiles: 1,
        assetBytes: Buffer.byteLength(trustedAsset.body),
      }],
    }));

    const r = run(['--target', 'codex', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--list'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/R-SEC-02/);
    expect(r.stderr).toMatch(/assets:/);
  });
  test('asset-bearing skill requires an asset digest even under an older registry schema', () => {
    const tmp = seedTmp();
    const fakeSkillsRoot = makeTmp('xm-fake-legacy-asset-');
    const fakeSkills = join(fakeSkillsRoot, 'skills');
    const fakeSkillDir = join(fakeSkills, 'handoff');
    mkdirSync(join(fakeSkillDir, 'lenses'), { recursive: true });
    copyFileSync(join(SKILLS, 'handoff', 'SKILL.md'), join(fakeSkillDir, 'SKILL.md'));
    writeFileSync(join(fakeSkillDir, 'lenses', 'security.md'), 'executable sidecar\n');
    const skillBytes = readFileSync(join(fakeSkillDir, 'SKILL.md'));
    writeFileSync(join(fakeSkillsRoot, 'skills.checksums.json'), JSON.stringify({
      version: 2,
      skills: [{
        plugin: 'handoff',
        sha256: createHash('sha256').update(skillBytes).digest('hex'),
        bytes: skillBytes.length,
        referencesSha256: checksumFiles([]),
        referenceFiles: 0,
        referenceBytes: 0,
      }],
    }));

    const r = run(['--target', 'codex', '--skills-dir', fakeSkills, '--lib-dir', LIB, '--list'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/R-SEC-02/);
    expect(r.stderr).toMatch(/assets:/);
  });
});

describe('install-cli — verify (SC8/SC17)', () => {
  test('fresh install verifies clean', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const r = run(['--verify', '--target', 'cursor'], { cwd: tmp });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/selfChecksum: ok/);
  });
  test('tampered file flagged', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    writeFileSync(join(tmp, '.cursor', 'rules', 'xm-build.mdc'), 'tampered\n');
    const r = run(['--verify', '--target', 'cursor'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/changed/);
  });
  test('missing file flagged', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    unlinkSync(join(tmp, '.cursor', 'rules', 'xm-handoff.mdc'));
    const r = run(['--verify', '--target', 'cursor'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/missing/);
  });
});

describe('install-cli — uninstall (SC6)', () => {
  test('removes xm files, preserves user content in AGENTS.md', () => {
    const tmp = seedTmp();
    writeFileSync(join(tmp, 'AGENTS.md'), '# my own\n\nuser notes\n');
    run(['--target', 'codex,antigravity,cursor,kiro,opencode', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const r = run(['--uninstall', '--target', 'codex,antigravity,cursor,kiro,opencode'], { cwd: tmp });
    expect(r.status).toBe(0);
    expect(existsSync(join(tmp, 'AGENTS.md'))).toBe(true);
    expect(readFileSync(join(tmp, 'AGENTS.md'), 'utf8')).toMatch(/user notes/);
    expect(readFileSync(join(tmp, 'AGENTS.md'), 'utf8')).not.toMatch(/xm:BEGIN/);
    const cursorRulesAfter = existsSync(join(tmp, '.cursor', 'rules'))
      ? readdirSync(join(tmp, '.cursor', 'rules')).filter((f) => f.startsWith('xm-')).length
      : 0;
    expect(cursorRulesAfter).toBe(0);
    const opencodeSkillsAfter = existsSync(join(tmp, '.opencode', 'skills'))
      ? readdirSync(join(tmp, '.opencode', 'skills'))
        .filter((f) => f.startsWith('xm-') && existsSync(join(tmp, '.opencode', 'skills', f, 'SKILL.md')))
        .length
      : 0;
    expect(opencodeSkillsAfter).toBe(0);
  });
  test('preserves external .cursor file added after install', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    writeFileSync(join(tmp, '.cursor', 'rules', 'my-personal.mdc'), '# mine\n');
    run(['--uninstall', '--target', 'cursor'], { cwd: tmp });
    expect(existsSync(join(tmp, '.cursor', 'rules', 'my-personal.mdc'))).toBe(true);
  });
});

describe('install-cli — file permissions (R-SEC-08, SC15, t24)', () => {
  test('local install sets 0o644 on rule files', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const mode = statSync(join(tmp, '.cursor', 'rules', 'xm-build.mdc')).mode & 0o777;
    expect(mode).toBe(0o644);
  });
  test('verify flags chmod-tampered file', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const f = join(tmp, '.cursor', 'rules', 'xm-handoff.mdc');
    chmodSync(f, 0o666);
    const r = run(['--verify', '--target', 'cursor'], { cwd: tmp });
    expect(r.stdout).toMatch(/mode mismatch/);
  });
});

// H8 (tests review): merge.mjs lock + symlink + bak unit coverage.
describe('merge.mjs — lock and symlink unit (H8)', () => {
  test('acquireLock contention throws then release succeeds', () => {
    const dir = makeTmp('merge-lock-');
    const f = join(dir, 'x.txt');
    writeFileSync(f, 'a');
    const release = merge.acquireLock(f);
    expect(() => merge.acquireLock(f)).toThrow(/lock held|lock contention/);
    release();
    expect(existsSync(f + '.lock')).toBe(false);
  });

  test('acquireLock takes over stale lock past TTL', () => {
    const dir = makeTmp('merge-stale-');
    const f = join(dir, 'y.txt');
    writeFileSync(f, 'b');
    writeFileSync(f + '.lock', JSON.stringify({ pid: 99999, timestamp: 0, hostname: 'old' }));
    const release = merge.acquireLock(f, { ttlMs: LOCK_TTL_MS, now: LOCK_TTL_MS + 1 });
    release();
  });

  test('rotateBackup refuses symlink (R-SEC-05)', () => {
    const dir = makeTmp('merge-symlink-');
    const real = join(dir, 'real.txt');
    const link = join(dir, 'link.txt');
    writeFileSync(real, 'real');
    symlinkSync(real, link);
    expect(() => merge.rotateBackup(link)).toThrow(/symlink/i);
  });
});

// H9 (tests review): manifest selfChecksum tamper + path-traversal entry detection.
describe('manifest — selfChecksum tamper (H9 + H1)', () => {
  test('--verify reports selfChecksum FAIL on hand-edited manifest body', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const mp = join(tmp, '.cursor', 'xm', 'manifest.json');
    const m = JSON.parse(readFileSync(mp, 'utf8'));
    m.files[0].sha256 = 'a'.repeat(64);
    writeFileSync(mp, JSON.stringify(m, null, 2));
    const r = run(['--verify', '--target', 'cursor'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/selfChecksum: FAIL/);
    expect(r.stdout).toMatch(/manifest.json may have been edited/);
  });

  test('--verify rejects path-traversal entry in tampered manifest (security H1)', () => {
    const tmp = seedTmp();
    run(['--target', 'cursor', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    const mp = join(tmp, '.cursor', 'xm', 'manifest.json');
    const m = JSON.parse(readFileSync(mp, 'utf8'));
    m.files.push({
      relativePath: '../../../etc/passwd',
      sha256: 'b'.repeat(64),
      bytes: 1,
      mode: 0o644,
      installedAt: Date.now(),
    });
    writeFileSync(mp, JSON.stringify(m, null, 2));
    const r = run(['--verify', '--target', 'cursor'], { cwd: tmp });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/refused/);
    // The refused message echoes the untrusted relativePath (audit trail) but
    // must not include the resolved absolute path that would leak filesystem
    // structure outside installRoot.
    expect(r.stdout).not.toMatch(/^\/etc\/passwd|\s\/etc\/passwd/m);
  });
});

// Layout auto-detection: install-cli must default skills/lib paths correctly
// in BOTH the source-repo layout (HERE/../../..) AND the marketplace plugin
// cache layout (HERE/../..), where the cache inserts a version directory.
// Regression: previously `../../..` jumped one level too high in the cache,
// producing "skillsDir not found: .../xm/xm/skills" when invoked via `xm install`.
describe('install-cli — layout auto-detection', () => {
  test('plugin-cache layout: <root>/lib/install + <root>/skills resolves without --skills-dir', () => {
    // realpathSync collapses macOS /var → /private/var so install-cli's
    // invokedDirectly guard (which compares argv[1] against import.meta.url)
    // matches; otherwise the script imports cleanly and exits silently.
    const tmp = realpathSync(makeTmp('xm-cache-layout-'));
    cpSync(join(LIB, 'install'), join(tmp, 'lib', 'install'), { recursive: true });
    cpSync(SKILLS, join(tmp, 'skills'), { recursive: true });
    copyFileSync(join(REPO, 'xm', 'skills.checksums.json'), join(tmp, 'skills.checksums.json'));
    const cli = join(tmp, 'lib', 'install', 'install-cli.mjs');
    const r = spawnSync('node', [cli, '--list'], { encoding: 'utf8', timeout: 30_000 });
    expect(r.stderr).not.toMatch(/skillsDir not found/);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/# cursor/);
  });

  test('source-repo layout: HERE/../../.. with xm/skills still resolves without --skills-dir', () => {
    const r = spawnSync('node', [CLI, '--list'], { encoding: 'utf8', timeout: 30_000 });
    expect(r.stderr).not.toMatch(/skillsDir not found/);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/# cursor/);
  });
});

// H10 (tests review): --global scope (Cursor 2.4 Skills layout, mode 0o600).
describe('install-cli — --global scope (H10)', () => {
  test('cursor --global writes Skills layout under HOME with 0o600', () => {
    const tmp = seedTmp();
    const fakeHome = join(tmp, 'fakehome');
    mkdirSync(fakeHome, { recursive: true });
    const result = spawnSync('node', [CLI, '--target', 'cursor', '--global',
      '--skills-dir', SKILLS, '--lib-dir', LIB], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: fakeHome },
    });
    expect(result.status).toBe(0);
    const skillFile = join(fakeHome, '.cursor', 'skills', 'xm-build', 'SKILL.md');
    expect(existsSync(skillFile)).toBe(true);
    const mode = statSync(skillFile).mode & 0o777;
    expect(mode).toBe(0o600);
  });
  test('opencode --global writes Skills layout under ~/.config/opencode with 0o600', () => {
    const tmp = seedTmp();
    const fakeHome = join(tmp, 'fakehome');
    mkdirSync(fakeHome, { recursive: true });
    const result = spawnSync('node', [CLI, '--target', 'opencode', '--global',
      '--skills-dir', SKILLS, '--lib-dir', LIB], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: fakeHome },
    });
    expect(result.status).toBe(0);
    const skillFile = join(fakeHome, '.config', 'opencode', 'skills', 'xm-build', 'SKILL.md');
    expect(existsSync(skillFile)).toBe(true);
    const mode = statSync(skillFile).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(existsSync(join(fakeHome, '.config', 'opencode', 'xm', 'manifest.json'))).toBe(true);
  });
});

// Task 5.1: Kiro hook schema validation (kiro-xm-compatibility)
// Validates: Requirements 8.1, 8.2, 8.3, 8.4
describe('install-cli — Kiro hook schema validation (kiro-xm-compatibility)', () => {
  test('kiro hooks have correct schema: toolTypes array, semver version, no enabled, no when.tool', () => {
    const tmp = seedTmp();
    const r = run(['--target', 'kiro', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);

    const hooksDir = join(tmp, '.kiro', 'hooks');
    expect(existsSync(hooksDir)).toBe(true);

    const hookFiles = readdirSync(hooksDir).filter(f => f.endsWith('.kiro.hook'));
    expect(hookFiles.length).toBeGreaterThan(0);

    const TOOL_EVENTS = new Set(['preToolUse', 'postToolUse']);
    const FILE_EVENTS = new Set(['fileEdited', 'fileCreated', 'fileDeleted']);

    for (const file of hookFiles) {
      const content = readFileSync(join(hooksDir, file), 'utf8');
      const hook = JSON.parse(content);

      // version is semver
      expect(hook.version).toMatch(/^\d+\.\d+\.\d+$/);
      // no enabled field
      expect(hook).not.toHaveProperty('enabled');
      // no when.tool (old schema)
      expect(hook.when).not.toHaveProperty('tool');

      // Field shape per event category — tool events have toolTypes, file
      // events have patterns, other events have neither.
      const eventType = hook.when.type;
      if (TOOL_EVENTS.has(eventType)) {
        expect(Array.isArray(hook.when.toolTypes)).toBe(true);
        hook.when.toolTypes.forEach(t => expect(typeof t).toBe('string'));
        expect(hook.when.patterns).toBeUndefined();
      } else if (FILE_EVENTS.has(eventType)) {
        expect(Array.isArray(hook.when.patterns)).toBe(true);
        hook.when.patterns.forEach(p => expect(typeof p).toBe('string'));
        expect(hook.when.toolTypes).toBeUndefined();
      } else {
        expect(hook.when.toolTypes).toBeUndefined();
        expect(hook.when.patterns).toBeUndefined();
      }
    }
  });

  // Task 5.2: Kiro steering frontmatter validation
  // Validates: Requirements 8.5
  test('kiro steering frontmatter has no name: field', () => {
    const tmp = seedTmp();
    const r = run(['--target', 'kiro', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);

    const steeringDir = join(tmp, '.kiro', 'steering');
    const files = readdirSync(steeringDir).filter(f => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = readFileSync(join(steeringDir, file), 'utf8');
      const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
      if (fmMatch) {
        expect(fmMatch[1]).not.toMatch(/^name:/m);
      }
    }
  });

  // Task 5.3: Trace-session best-effort hook generation validation
  // Validates: Requirements 6.1, 6.2
  test('trace-session Skill matcher hooks are generated as best-effort (not skipped)', () => {
    const tmp = seedTmp();
    const r = run(['--target', 'kiro', '--skills-dir', SKILLS, '--lib-dir', LIB], { cwd: tmp });
    expect(r.status).toBe(0);

    const hooksDir = join(tmp, '.kiro', 'hooks');
    const hookFiles = readdirSync(hooksDir).filter(f => f.endsWith('.kiro.hook'));

    // Find hooks that contain trace-session in their command
    const traceHooks = hookFiles.filter(f => {
      const content = readFileSync(join(hooksDir, f), 'utf8');
      return content.includes('trace-session');
    });

    // Should have at least one trace-session hook (was previously skipped)
    expect(traceHooks.length).toBeGreaterThan(0);

    // Each trace-session hook should have best-effort in description and
    // explicitly explain why (Skill matcher has no Kiro equivalent).
    let skillMatcherHooks = 0;
    for (const file of traceHooks) {
      const hook = JSON.parse(readFileSync(join(hooksDir, file), 'utf8'));
      // The Stop registration closes the session and has no Claude matcher (and
      // no tool filter), so it carries no Skill note; only the pre/post
      // (Skill|Agent) hooks do.
      if (/trace-session\.mjs["']?\s+stop\b/.test(hook.then.command)) continue;
      skillMatcherHooks += 1;
      expect(hook.when.toolTypes).toEqual(['*']);
      expect(hook.description).toContain('best-effort');
      expect(hook.description).toContain('Kiro has no Skill matcher');
      expect(hook.description).toContain('Original Claude hook targeted Skill matcher');
    }
    expect(skillMatcherHooks).toBeGreaterThan(0);
  });
});

// A partial install must never prune what it did not render: `--only xm` (no plugin is
// named "xm") rendered nothing and deleted all 26 installed skills.
describe('install-cli — partial (--only) install', () => {
  const globalArgs = ['--target', 'codex', '--global', '--yes', '--skills-dir', SKILLS, '--lib-dir', LIB];

  function fakeHomeTmp() {
    const tmp = seedTmp();
    const fakeHome = join(tmp, 'fakehome');
    mkdirSync(fakeHome, { recursive: true });
    return { tmp, env: { ...process.env, HOME: fakeHome }, fakeHome };
  }

  test('keeps files and manifest entries for plugins it did not render', () => {
    const { tmp, env, fakeHome } = fakeHomeTmp();
    const seeded = spawnSync('node', [CLI, ...globalArgs, '--only', 'agent,build'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(seeded.status).toBe(0);
    const manifestFile = join(fakeHome, '.codex', 'xm', 'manifest.json');
    const before = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const unselected = join(fakeHome, '.agents', 'skills', 'xm-build', 'SKILL.md');
    expect(existsSync(unselected)).toBe(true);

    const narrowed = spawnSync('node', [CLI, ...globalArgs, '--only', 'agent'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(narrowed.status).toBe(0);
    expect(existsSync(unselected)).toBe(true);
    const after = JSON.parse(readFileSync(manifestFile, 'utf8'));
    expect(after.files.length).toBe(before.files.length);
    expect(after.files.some((entry) => entry.relativePath.endsWith('xm-build/SKILL.md'))).toBe(true);
  });

  test('refuses --only for a target whose index lists the whole skill set', () => {
    const { tmp, env, fakeHome } = fakeHomeTmp();
    const agArgs = ['--target', 'antigravity', '--global', '--yes', '--skills-dir', SKILLS, '--lib-dir', LIB];

    // Writing the index from a narrowed selection de-registered every unselected plugin, and
    // skipping it either left the selected plugin unregistered or attested whatever bytes were
    // on disk. A full install re-renders the block from source, so that stays the only route.
    const refused = spawnSync('node', [CLI, ...agArgs, '--only', 'agent'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('--only is not supported for antigravity');
    expect(refused.stderr).toContain('rendered from the full skill set');
    expect(existsSync(join(fakeHome, '.gemini', 'AGENTS.md'))).toBe(false);

    // The refusal happens before any target is written, so a multi-target selection leaves
    // nothing half-applied — refusing inside the loop used to install codex first.
    const multi = spawnSync('node', [CLI, '--target', 'codex,antigravity', '--global', '--yes', '--skills-dir', SKILLS, '--lib-dir', LIB, '--only', 'build'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(multi.status).toBe(2);
    expect(existsSync(join(fakeHome, '.codex', 'xm', 'manifest.json'))).toBe(false);
    expect(existsSync(join(fakeHome, '.agents', 'skills'))).toBe(false);

    // The full install is unaffected.
    const full = spawnSync('node', [CLI, ...agArgs], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(full.status).toBe(0);
    const rows = readFileSync(join(fakeHome, '.gemini', 'AGENTS.md'), 'utf8')
      .split('\n').filter((line) => /^- `xm-/.test(line)).length;
    expect(rows).toBeGreaterThan(2);
  });

  test('refuses a partial install when the existing manifest fails its selfChecksum', () => {
    const { tmp, env, fakeHome } = fakeHomeTmp();
    const codexArgs = ['--target', 'codex', '--global', '--yes', '--skills-dir', SKILLS, '--lib-dir', LIB];
    expect(spawnSync('node', [CLI, ...codexArgs], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env }).status).toBe(0);
    const manifestFile = join(fakeHome, '.codex', 'xm', 'manifest.json');
    const before = JSON.parse(readFileSync(manifestFile, 'utf8')).files.length;

    // A partial install carries the rows it did not re-render from this manifest. With the
    // manifest untrusted there is nothing to carry, and proceeding wrote a manifest describing
    // only the narrowed subset while every unselected file stayed installed — after which
    // --verify attested that narrowed surface as healthy.
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    manifest.nonce = '0'.repeat(32);
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

    const refused = spawnSync('node', [CLI, ...codexArgs, '--only', 'build'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('failed its selfChecksum');
    expect(JSON.parse(readFileSync(manifestFile, 'utf8')).files.length).toBe(before);

    // A full install is still the documented repair and restores a trusted manifest.
    const repaired = spawnSync('node', [CLI, ...codexArgs], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(repaired.status).toBe(0);
    const verified = spawnSync('node', [CLI, '--verify', '--global', '--target', 'codex'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(verified.status).toBe(0);
    expect(verified.stdout).toContain('selfChecksum: ok');
  });

  test('rejects an unknown --only plugin instead of rendering an empty selection', () => {
    const { tmp, env, fakeHome } = fakeHomeTmp();
    const seeded = spawnSync('node', [CLI, ...globalArgs, '--only', 'build'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(seeded.status).toBe(0);
    const skill = join(fakeHome, '.agents', 'skills', 'xm-build', 'SKILL.md');
    expect(existsSync(skill)).toBe(true);

    const typo = spawnSync('node', [CLI, ...globalArgs, '--only', 'xm'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(typo.status).toBe(2);
    expect(typo.stderr).toContain('unknown plugin(s): xm');
    expect(existsSync(skill)).toBe(true);
  });

  test('--verify without a scope flag finds a global manifest from any cwd', () => {
    const { tmp, env } = fakeHomeTmp();
    const installed = spawnSync('node', [CLI, ...globalArgs, '--only', 'build'], { cwd: tmp, encoding: 'utf8', timeout: 60_000, env });
    expect(installed.status).toBe(0);
    const elsewhere = makeTmp('xm-verify-cwd-');
    const verified = spawnSync('node', [CLI, '--verify', '--target', 'codex'], { cwd: elsewhere, encoding: 'utf8', timeout: 60_000, env });
    expect(verified.status).toBe(0);
    expect(verified.stdout).toMatch(/# codex \(global/);
  });
});
