/**
 * Adaptive execution routing. The long-lived metrics ledger stores numeric
 * metadata only. Short-lived local leases hold expected files and gate commands
 * so the CLI can verify execution without copying command output into receipts.
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildRoot } from './root.mjs';
import {
  COST_EVENT_MAX_BYTES, INHERIT_MODEL, METRICS_MAX_BYTES, resolveRoleModel,
  metricsPath, parseModelPin, parseModelSpec, resolveProfileName, resolveVendorModel,
} from './cost-engine.mjs';
import { loadSharedConfig } from './config-loader.mjs';
import { appendCostEvent, readCostEvents } from '../cost/index.mjs';

export const ADAPTIVE_MIN_SAMPLES = 10;
export const ADAPTIVE_MAX_ESCALATION_RATE = 0.40;
export const ADAPTIVE_MIN_COST_SAVING = 0.20;
export const ADAPTIVE_MIN_LATENCY_SAVING = 0.15;
export const ADAPTIVE_EVALUATION_WINDOW = 30;
export const ADAPTIVE_CALIBRATION_INTERVAL = 10;
export const ADAPTIVE_MIN_PLANNED_SAMPLES = 3;
const STRONG_GATES = new Set(['boundary', 'property', 'schema', 'stress', 'typecheck', 'build']);
const ROUTES = new Set(['direct', 'planned']);
const OUTCOMES = new Set(['accepted', 'escalated', 'failed']);
const TASK_KINDS = new Set(['bugfix', 'feature', 'refactor', 'docs', 'test', 'config', 'dependency', 'schema', 'security', 'architecture']);
const HIGH_RISK_KINDS = new Set(['dependency', 'schema', 'security', 'architecture']);
const QUALITY_GATES = new Set(['test', 'boundary', 'property', 'schema', 'stress', 'typecheck', 'build']);
const TASK_CLASS_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function adaptiveRoutingPath() {
  return join(process.env.X_BUILD_ROOT || buildRoot(), 'metrics', 'adaptive-routing.jsonl');
}

function adaptiveRunDir() {
  return join(process.env.X_BUILD_ROOT || buildRoot(), 'adaptive-runs');
}

function leasePath(decisionId) {
  return join(adaptiveRunDir(), `${decisionId}.lease.json`);
}

function receiptPath(decisionId) {
  return join(adaptiveRunDir(), `${decisionId}.receipt.json`);
}

function failedReceiptPath(decisionId) {
  return join(adaptiveRunDir(), `${decisionId}.direct-failed.receipt.json`);
}

// Read by the lease-guard hook (templates/hooks/hook-state.mjs), which blocks an Agent
// dispatch in the same session while a failed start has no later lease. One file per
// decision AND session: with one file per decision, another session that retried the same
// decision and failed replaced the record, and the first session was no longer blocked.
// The session id comes from the environment and must not shape a path, so the name carries
// its SHA-256. Replacing unsafe characters instead gave different ids (a/b, a?b) one file.
function startFailedPath(decisionId, sessionId) {
  const session = sessionId ? createHash('sha256').update(String(sessionId)).digest('hex') : 'no-session';
  return join(adaptiveRunDir(), `${decisionId}.start-failed.${session}.json`);
}

function readLocalJSON(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeLocalJSON(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function createLocalJSON(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Error('decision_id already has an execution lease');
    throw error;
  }
}

function sha256File(path) {
  if (!existsSync(path)) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function safeRelativeFile(cwd, file) {
  const value = normalize(String(file || '').trim());
  if (!value || isAbsolute(value) || value === '..' || value.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
    throw new Error(`unsafe expected file path: ${file}`);
  }
  const absolute = resolve(cwd, value);
  const rel = relative(cwd, absolute);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`expected file escapes cwd: ${file}`);
  const realCwd = realpathSync(cwd);
  let existing = absolute;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const realExisting = realpathSync(existing);
  const realRel = relative(realCwd, realExisting);
  if (realRel === '..' || realRel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(realRel)) {
    throw new Error(`expected file resolves outside cwd: ${file}`);
  }
  return rel.split('\\').join('/');
}

// xm keeps its runtime state in a .xm/ directory: the routing ledger, leases, receipts, plan
// progress, traces. A repository that ignores .xm/ never shows those files here. One that
// does not ignore it refused to start because of the ledger and failed every verify on the
// run's own lease. So an untracked file under .xm/ is left out, and both repositories give
// the route the same view. A tracked file is still reported, as it is past an ignore rule.
const XM_STATE_PATH = /(^|\/)\.xm\//;

function gitStatus(cwd) {
  const result = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git status failed: ${(result.stderr || '').trim()}`);
  const fields = String(result.stdout || '').split('\0').filter(Boolean);
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    const status = field.slice(0, 2);
    if (status === '??' && XM_STATE_PATH.test(field.slice(3))) continue;
    paths.push(field.slice(3));
    if (/[RC]/.test(status) && fields[index + 1]) paths.push(fields[++index]);
  }
  return [...new Set(paths)].sort();
}

function gitHead(cwd) {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git rev-parse HEAD failed: ${(result.stderr || '').trim()}`);
  return result.stdout.trim();
}

// Why cwd has no commit to record as a baseline, or null when it has one. A git that cannot
// run, or does not answer within the limit, returns null, so the later git call reports that
// failure itself.
function missingBaselineCommit(cwd) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000 });
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (head.error || head.status === 0) return null;
  const inside = git('rev-parse', '--is-inside-work-tree');
  if (inside.error) return null;
  return inside.status === 0 ? 'this repository has no commit yet' : `${cwd} is not in a git repository`;
}

function hashMap(cwd, files) {
  return Object.fromEntries(files.map((file) => [file, sha256File(resolve(cwd, file))]));
}

// Expected files are meant to change, so only the other files that were dirty at start are compared.
function changedBaselineDirty(lease) {
  return lease.baseline_dirty.filter((file) => !lease.expected_files.includes(file))
    .filter((file) => lease.baseline_dirty_hashes[file] !== sha256File(resolve(lease.cwd, file)));
}

function parseGateCommands(values) {
  const commands = {};
  for (const value of values || []) {
    const split = String(value).indexOf('=');
    if (split <= 0 || split === String(value).length - 1) throw new Error(`gate command must be gate=command: ${value}`);
    const gate = String(value).slice(0, split).trim().toLowerCase();
    const command = String(value).slice(split + 1).trim();
    if (!QUALITY_GATES.has(gate)) throw new Error(`unknown gate command: ${gate}`);
    if (commands[gate]) throw new Error(`duplicate gate command: ${gate}`);
    commands[gate] = command;
  }
  return commands;
}

function measuredCostForEvent(eventId, decisionId) {
  if (!eventId) return null;
  const matches = readCostEvents({ filePath: metricsPath() }).filter((event) => event?.event_id === eventId);
  if (matches.length !== 1) throw new Error('cost_event_id must match exactly one cost event');
  const event = matches[0];
  if (event.cost_source !== 'actual' || finiteNonNegative(event.cost_usd) == null) {
    throw new Error('cost_event_id must reference an actual measured cost');
  }
  if (event.routing_decision_id !== decisionId && event.correlation_id !== decisionId) {
    throw new Error('cost_event_id is not bound to this route decision');
  }
  return event.cost_usd;
}

function measuredCostForDecision(decisionId) {
  const seen = new Set();
  const costs = readCostEvents({ filePath: metricsPath() })
    .filter((event) => event?.cost_source === 'actual'
      && (event.routing_decision_id === decisionId || event.correlation_id === decisionId)
      && finiteNonNegative(event.cost_usd) != null)
    .filter((event) => {
      const key = event.event_id || JSON.stringify([event.timestamp, event.cost_usd]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((event) => event.cost_usd);
  return costs.length ? costs.reduce((sum, value) => sum + value, 0) : null;
}

function normalizeGates(gates) {
  return [...new Set((gates || []).map((gate) => String(gate).trim().toLowerCase()).filter(Boolean))];
}

function finiteNonNegative(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function mean(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  return usable.length ? usable.reduce((sum, value) => sum + value, 0) / usable.length : null;
}

function percentile50(values) {
  const usable = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!usable.length) return null;
  const middle = Math.floor(usable.length / 2);
  return usable.length % 2 ? usable[middle] : (usable[middle - 1] + usable[middle]) / 2;
}

function fileSurface(files) {
  const paths = (files || []).map((file) => String(file).toLowerCase());
  if (paths.length && paths.every((file) => /(^|\/)(docs?|readme)|\.(md|mdx|txt)$/.test(file))) return 'docs';
  if (paths.length && paths.every((file) => /(^|\/)(__tests__|test|tests|spec)(\/|$)|\.(test|spec)\.[^.]+$/.test(file))) return 'test';
  if (paths.length && paths.every((file) => /(^|\/)(package(-lock)?\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|[^/]+\.(json|ya?ml|toml|ini))$/.test(file))) return 'config';
  return paths.length ? 'code' : 'unknown';
}

export function classifyAdaptiveTask(input) {
  const files = (input.files || []).map((file) => String(file).trim()).filter(Boolean);
  const surface = fileSurface(files);
  let kind = String(input.kind || '').trim().toLowerCase();
  if (!kind && ['docs', 'test', 'config'].includes(surface)) kind = surface;
  const signals = [];
  if (!TASK_KINDS.has(kind)) signals.push('task_kind_missing_or_invalid');
  if (input.public_contract === true) signals.push('public_contract');
  if (input.shared_state === true) signals.push('shared_state');
  if (input.external_dependency === true) signals.push('external_dependency');
  if (input.data_migration === true) signals.push('data_migration');
  if (input.security_sensitive === true) signals.push('security_sensitive');
  const forcedHighRisk = HIGH_RISK_KINDS.has(kind) || signals.some((signal) => [
    'public_contract', 'external_dependency', 'data_migration', 'security_sensitive',
  ].includes(signal));
  return {
    task_class: TASK_KINDS.has(kind) ? `${kind}-${surface}` : null,
    kind: TASK_KINDS.has(kind) ? kind : null,
    surface,
    scope: input.scope || (files.length > 0 && files.length <= 5 ? 'bounded' : 'broad'),
    independent: input.independent === true && input.shared_state !== true,
    file_count: files.length,
    risk: forcedHighRisk ? 'high' : String(input.risk || 'unknown').toLowerCase(),
    signals,
  };
}

export function aggregateAdaptiveRouting(events, taskClass) {
  // Concurrent record attempts can both pass the pre-append replay check. Keep
  // one outcome per recorded decision so a duplicate cannot weight routing.
  const seenDecisions = new Set();
  const allRows = events.filter((row) => {
    if (row?.type !== 'adaptive_route_outcome' || row.task_class !== taskClass) return false;
    if (row.learning_eligible !== true) return false;
    if (!row.decision_id || seenDecisions.has(row.decision_id)) return false;
    seenDecisions.add(row.decision_id);
    return true;
  });
  const historicalFinalFailures = allRows.filter((row) => row.quality_passed === false || row.outcome === 'failed').length;
  const rows = allRows.slice(-ADAPTIVE_EVALUATION_WINDOW);
  const adaptive = rows.filter((row) => row.selected_route === 'direct');
  const planned = rows.filter((row) => row.selected_route === 'planned');
  const escalations = adaptive.filter((row) => row.outcome === 'escalated').length;
  const finalFailures = rows.filter((row) => row.quality_passed === false || row.outcome === 'failed').length;
  const adaptiveCost = mean(adaptive.map((row) => finiteNonNegative(row.cost_usd)));
  const plannedCost = mean(planned.map((row) => finiteNonNegative(row.cost_usd)));
  const adaptiveLatency = percentile50(adaptive.map((row) => finiteNonNegative(row.duration_ms)));
  const plannedLatency = percentile50(planned.map((row) => finiteNonNegative(row.duration_ms)));
  const directCostSamples = adaptive.filter((row) => finiteNonNegative(row.cost_usd) != null).length;
  const plannedCostSamples = planned.filter((row) => finiteNonNegative(row.cost_usd) != null).length;
  const directLatencySamples = adaptive.filter((row) => finiteNonNegative(row.duration_ms) != null).length;
  const plannedLatencySamples = planned.filter((row) => finiteNonNegative(row.duration_ms) != null).length;
  return {
    task_class: taskClass,
    observed_samples: allRows.length,
    observed_planned_samples: allRows.filter((row) => row.selected_route === 'planned').length,
    samples: rows.length,
    direct_samples: adaptive.length,
    planned_samples: planned.length,
    escalations,
    escalation_rate: adaptive.length ? escalations / adaptive.length : null,
    final_quality_failures: finalFailures,
    historical_final_quality_failures: historicalFinalFailures,
    quality_pass_rate: rows.length ? (rows.length - finalFailures) / rows.length : null,
    direct_cost_usd_avg: adaptiveCost,
    planned_cost_usd_avg: plannedCost,
    direct_latency_ms_p50: adaptiveLatency,
    planned_latency_ms_p50: plannedLatency,
    cost_saving: adaptiveCost != null && plannedCost ? 1 - adaptiveCost / plannedCost : null,
    latency_saving: adaptiveLatency != null && plannedLatency ? 1 - adaptiveLatency / plannedLatency : null,
    direct_cost_samples: directCostSamples,
    planned_cost_samples: plannedCostSamples,
    direct_latency_samples: directLatencySamples,
    planned_latency_samples: plannedLatencySamples,
    cost_measurement_coverage: rows.length
      ? rows.filter((row) => finiteNonNegative(row.cost_usd) != null).length / rows.length
      : null,
    latency_measurement_coverage: rows.length
      ? rows.filter((row) => finiteNonNegative(row.duration_ms) != null).length / rows.length
      : null,
    sufficient_sample: adaptive.length >= ADAPTIVE_MIN_SAMPLES,
    evaluation_window: ADAPTIVE_EVALUATION_WINDOW,
  };
}

export function adaptiveEvidenceBlockers(stats) {
  const blockers = [];
  // Planned successes do not prove that a previously failing direct path is
  // safe. Keep the class fail-closed until telemetry is explicitly reset or
  // versioned by a future policy migration.
  if (stats.historical_final_quality_failures > 0) blockers.push('historical_quality_failure');
  if (stats.sufficient_sample && stats.escalation_rate != null && stats.escalation_rate > ADAPTIVE_MAX_ESCALATION_RATE) {
    blockers.push('escalation_rate_above_40_percent');
  }
  if (stats.observed_samples > 0
    && stats.observed_samples % ADAPTIVE_CALIBRATION_INTERVAL === 0) {
    blockers.push('calibration_sample_due');
  }
  if (stats.planned_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES) {
    if (stats.direct_cost_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES
      && stats.planned_cost_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES
      && stats.cost_saving < ADAPTIVE_MIN_COST_SAVING) blockers.push('cost_saving_below_20_percent');
    if (stats.direct_latency_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES
      && stats.planned_latency_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES
      && stats.latency_saving < ADAPTIVE_MIN_LATENCY_SAVING) blockers.push('latency_saving_below_15_percent');
  }
  return blockers;
}

function appendAdaptiveEvent(event) {
  return appendCostEvent({
    filePath: adaptiveRoutingPath(), event, maxBytes: COST_EVENT_MAX_BYTES, rotateAtBytes: METRICS_MAX_BYTES,
  });
}

function unresolvedVerificationFailures(events, taskClass) {
  const outcomes = new Set(events.filter((event) => event?.type === 'adaptive_route_outcome').map((event) => event.decision_id));
  return events.filter((event) => event?.type === 'adaptive_route_verification_failed'
    && event.task_class === taskClass && !outcomes.has(event.decision_id));
}

function resolveRoleRoute(role, size, config, warnings) {
  const roleModel = resolveRoleModel(role, size, config);
  const model = roleModel.tier;
  const modelByVendor = { claude: model };
  // A direct codex: pin skips the tier-reversal lookup entirely — it already
  // carries its exact spec (R5). claude still only ever gets the tier: a pin
  // can leave resolveRoleModel as a vendor+spec, never as model_by_vendor.claude.
  if (roleModel.source === 'pin' && roleModel.vendor === 'codex') {
    modelByVendor.codex = roleModel.spec;
    return { role, model, model_by_vendor: modelByVendor };
  }
  const codexTier = model === INHERIT_MODEL ? 'opus' : model;
  const resolved = resolveVendorModel(codexTier, 'codex', config);
  if (resolved.warning) warnings.push(`codex ${role}: ${resolved.warning}`);
  if (resolved.spec != null) {
    const parsed = parseModelSpec(resolved.spec);
    if (parsed.warning || !parsed.model) warnings.push(`codex ${role}: ${parsed.warning || 'model is missing'}`);
    else if (!resolved.warning) modelByVendor.codex = resolved.spec;
  }
  return { role, model, model_by_vendor: modelByVendor };
}

export function resolveAdaptiveModelRoutes(config = loadSharedConfig()) {
  const warnings = [];
  return {
    plan: resolveRoleRoute('planner', 'large', config, warnings),
    execute: resolveRoleRoute('executor', 'medium', config, warnings),
    warnings,
  };
}

const MODEL_TIER_CHOICES = new Set(['haiku', 'sonnet', 'opus', 'fable', INHERIT_MODEL]);
const MODEL_HOSTS = new Set(['claude', 'codex']);
const MODEL_CONFIRMATION_SOURCES = new Set(['asked', 'args', 'default']);
// Searched anywhere in the id: Bedrock prefixes `anthropic.`, Vertex appends
// `@<version>`, and 1M-context variants append `[1m]`.
const CLAUDE_SESSION_TIER = /claude-(haiku|sonnet|opus|fable)-/;
const MODEL_CONFIRM_COMMAND = 'xm build route confirm --decision-id <id> --host claude|codex --session-model <id> [--plan <model>] [--exec <model>] --source asked|args|default';

function validateModelChoice(flag, value, config, host) {
  if (value == null) return;
  const text = String(value).trim();
  if (MODEL_TIER_CHOICES.has(text)) {
    // resolveRoleModel silently swaps inherit for the economy default; a choice the user
    // just made must not be replaced without telling them.
    if (text === INHERIT_MODEL && resolveProfileName(config.model_profile) === 'economy') {
      throw new Error(`${flag} inherit is not allowed under the economy profile`);
    }
    return;
  }
  const pin = parseModelPin(text, config);
  if (!pin.isPin || pin.warning) {
    throw new Error(`${flag} must be haiku, sonnet, opus, fable, inherit, or a vendor:model[:effort] pin (got "${text}")${pin.warning ? `: ${pin.warning}` : ''}`);
  }
  // A pin for another vendor would leave this host running only the tier inferred from it,
  // which is not the model the user confirmed.
  if (pin.vendor !== host) {
    throw new Error(`${flag} pin "${text}" targets ${pin.vendor}, but this run's host is ${host}; pass a tier or a ${host}: pin`);
  }
}

function planExecution(host, sessionModel, planRoute) {
  if (planRoute.model === INHERIT_MODEL) return 'inline';
  if (host === 'claude') {
    const match = sessionModel.match(CLAUDE_SESSION_TIER);
    return match && match[1] === planRoute.model_by_vendor.claude ? 'inline' : 'agent';
  }
  return planRoute.model_by_vendor.codex === sessionModel ? 'inline' : 'agent';
}

export function resolveConfirmedModelRoutes(input, config = loadSharedConfig()) {
  const host = String(input.host || '');
  if (!MODEL_HOSTS.has(host)) throw new Error('--host must be claude or codex');
  const sessionModel = String(input.session_model || '').trim();
  if (!sessionModel) throw new Error('--session-model is required: pass the exact model id of the current session');
  validateModelChoice('--plan', input.plan, config, host);
  validateModelChoice('--exec', input.exec, config, host);
  const overrides = { ...(config.model_overrides || {}) };
  if (input.plan != null) overrides.planner = String(input.plan).trim();
  if (input.exec != null) overrides.executor = String(input.exec).trim();
  const routes = resolveAdaptiveModelRoutes({ ...config, model_overrides: overrides });
  if (host === 'codex') {
    const missing = ['plan', 'execute'].filter((step) => !routes[step].model_by_vendor.codex);
    if (missing.length) {
      throw new Error(`codex has no model for ${missing.join(' and ')} (${routes.warnings.join('; ')}); set vendor_models.codex or pass a codex:<model>[:effort] pin`);
    }
  }
  routes.plan.execution = planExecution(host, sessionModel, routes.plan);
  // Execution stays in an agent even on the session model: the root session checks the
  // executor's changes, and that check is only independent when someone else made them.
  routes.execute.execution = 'agent';
  return { host, session_model: sessionModel, model_routes: routes };
}

function modelConfirmations(events, decisionId) {
  return events.filter((row) => row?.type === 'adaptive_route_models_confirmed' && row.decision_id === decisionId);
}

export function confirmAdaptiveModels(input, config = loadSharedConfig()) {
  const source = String(input.source || '');
  if (!MODEL_CONFIRMATION_SOURCES.has(source)) throw new Error('--source must be asked, args, or default');
  const ledger = input.events || readAdaptiveRoutingEvents();
  const decisions = ledger.filter((row) => row?.type === 'adaptive_route_decision' && row.decision_id === input.decision_id);
  if (decisions.length !== 1) throw new Error('decision_id must match exactly one recorded route decision');
  const decision = decisions[0];
  if (modelConfirmations(ledger, decision.decision_id).length) throw new Error('decision_id already has confirmed model routes');
  const resolved = resolveConfirmedModelRoutes(input, config);
  const event = appendAdaptiveEvent({
    schema_v: 1,
    type: 'adaptive_route_models_confirmed',
    event_id: `arm-${randomBytes(8).toString('hex')}`,
    timestamp: new Date().toISOString(),
    decision_id: decision.decision_id,
    task_class: decision.task_class,
    source,
    host: resolved.host,
    session_model: resolved.session_model,
    model_routes: resolved.model_routes,
  });
  return {
    schema: 1, decision_id: decision.decision_id, selected_route: decision.selected_route,
    source, ...resolved, event_id: event.event_id,
  };
}

export function recordAdaptiveDecision(decision, options = {}) {
  if (!decision?.decision_id || !TASK_CLASS_PATTERN.test(String(decision.task_class || '')) || !ROUTES.has(decision.route)) {
    throw new Error('invalid adaptive route decision');
  }
  return appendAdaptiveEvent({
    schema_v: 1,
    type: 'adaptive_route_decision',
    event_id: `ard-${randomBytes(8).toString('hex')}`,
    timestamp: new Date().toISOString(),
    decision_id: decision.decision_id,
    task_class: decision.task_class,
    selected_route: decision.route,
    quality_hard_gate: true,
    blockers: decision.blockers,
    required_gates: normalizeGates(decision.gates),
    ...(options.model_confirmation_required === true ? { model_confirmation_required: true } : {}),
  });
}

export function decideAdaptiveRoute(input, events = []) {
  const classification = input.classification || null;
  const taskClass = String(input.task_class || classification?.task_class || '').trim();
  const fileCount = Number(input.file_count ?? classification?.file_count ?? 0);
  const requestedGates = normalizeGates(input.gates);
  const unknownGates = requestedGates.filter((gate) => !QUALITY_GATES.has(gate));
  const gates = requestedGates.filter((gate) => QUALITY_GATES.has(gate));
  const failureModes = Number(input.failure_modes || 0);
  const blockers = [];
  if (!taskClass) blockers.push('task_class_missing');
  else if (!TASK_CLASS_PATTERN.test(taskClass)) blockers.push('task_class_invalid');
  const scope = input.scope || classification?.scope;
  const independent = input.independent ?? classification?.independent;
  const risk = input.risk || classification?.risk;
  if (classification?.signals?.includes('task_kind_missing_or_invalid')) blockers.push('task_kind_missing_or_invalid');
  if (scope !== 'bounded') blockers.push('scope_not_bounded');
  if (independent !== true) blockers.push('files_not_independent');
  if (!Number.isInteger(fileCount) || fileCount < 1 || fileCount > 5) blockers.push('file_scope_not_small');
  if (!['low', 'medium'].includes(risk)) blockers.push('risk_high_or_unknown');
  if (failureModes < 1) blockers.push('failure_modes_missing');
  if (!gates.length) blockers.push('quality_gate_missing');
  if (unknownGates.length) blockers.push('unknown_quality_gate');
  if (!gates.some((gate) => STRONG_GATES.has(gate))) blockers.push('strong_quality_gate_missing');

  const stats = aggregateAdaptiveRouting(events, taskClass);
  blockers.push(...adaptiveEvidenceBlockers(stats));
  const unresolvedFailures = unresolvedVerificationFailures(events, taskClass);
  if (unresolvedFailures.length) blockers.push('unresolved_verification_failure');

  const route = blockers.length ? 'planned' : 'direct';
  return {
    schema: 1,
    decision_id: `route-${randomBytes(8).toString('hex')}`,
    task_class: taskClass || null,
    route,
    quality_hard_gate: true,
    max_escalations: route === 'direct' ? 1 : 0,
    clean_state_fallback: route === 'direct',
    gates,
    unknown_gates: unknownGates,
    classification,
    blockers,
    telemetry: stats,
    unresolved_verification_failures: unresolvedFailures.map((event) => event.decision_id),
    model_routes: input.model_routes || null,
    thresholds: {
      min_samples: ADAPTIVE_MIN_SAMPLES,
      max_escalation_rate: ADAPTIVE_MAX_ESCALATION_RATE,
      min_cost_saving: ADAPTIVE_MIN_COST_SAVING,
      min_latency_saving: ADAPTIVE_MIN_LATENCY_SAVING,
      evaluation_window: ADAPTIVE_EVALUATION_WINDOW,
      calibration_interval: ADAPTIVE_CALIBRATION_INTERVAL,
      min_planned_samples: ADAPTIVE_MIN_PLANNED_SAMPLES,
    },
  };
}

export function readAdaptiveRoutingEvents() {
  return readCostEvents({ filePath: adaptiveRoutingPath() });
}

export function recordAdaptiveOutcome(input) {
  const selectedRoute = String(input.selected_route || '');
  const outcome = String(input.outcome || '');
  if (!input.task_class) throw new Error('task_class is required');
  if (!TASK_CLASS_PATTERN.test(String(input.task_class))) throw new Error('task_class must be a stable lowercase kebab-case id');
  if (!ROUTES.has(selectedRoute)) throw new Error('selected_route must be direct or planned');
  if (!OUTCOMES.has(outcome)) throw new Error('outcome must be accepted, escalated, or failed');
  if (typeof input.quality_passed !== 'boolean') throw new Error('quality_passed must be true or false');
  if (selectedRoute === 'planned' && outcome === 'escalated') throw new Error('planned route cannot have escalated outcome');
  if (outcome === 'accepted' && input.quality_passed !== true) throw new Error('accepted outcome requires quality_passed=true');
  if (input.duration_ms != null && finiteNonNegative(input.duration_ms) == null) throw new Error('duration_ms must be a non-negative number');
  if (input.cost_usd != null && finiteNonNegative(input.cost_usd) == null) throw new Error('cost_usd must be a non-negative number');
  if (!input.decision_id) throw new Error('decision_id is required');
  const ledger = input.events || readAdaptiveRoutingEvents();
  const decisions = ledger.filter((row) => row?.type === 'adaptive_route_decision' && row.decision_id === input.decision_id);
  if (decisions.length !== 1) throw new Error('decision_id must match exactly one recorded route decision');
  const decision = decisions[0];
  if (decision.task_class !== input.task_class) throw new Error('task_class does not match the recorded route decision');
  if (decision.selected_route !== selectedRoute) throw new Error('selected_route does not match the recorded route decision');
  if (ledger.some((row) => row?.type === 'adaptive_route_outcome' && row.decision_id === input.decision_id)) {
    throw new Error('decision_id already has an outcome');
  }
  const gatesRun = normalizeGates(input.gates_run);
  if (gatesRun.some((gate) => !QUALITY_GATES.has(gate))) throw new Error('gates_run contains an unknown quality gate');
  const requiredGates = normalizeGates(decision.required_gates);
  const missingGates = requiredGates.filter((gate) => !gatesRun.includes(gate));
  if (input.quality_passed && missingGates.length) {
    throw new Error(`quality pass is missing required gates: ${missingGates.join(', ')}`);
  }
  const decisionStartedAt = Date.parse(decision.timestamp);
  const measuredDuration = input.duration_ms == null && Number.isFinite(decisionStartedAt)
    ? Math.max(0, (input.now_ms ?? Date.now()) - decisionStartedAt)
    : input.duration_ms;
  const event = {
    schema_v: 1,
    type: 'adaptive_route_outcome',
    event_id: `aro-${randomBytes(8).toString('hex')}`,
    timestamp: new Date().toISOString(),
    decision_id: input.decision_id || null,
    task_class: String(input.task_class),
    selected_route: selectedRoute,
    outcome,
    quality_passed: input.quality_passed,
    gates_run: gatesRun,
    duration_ms: finiteNonNegative(measuredDuration),
    cost_usd: finiteNonNegative(input.cost_usd),
    evidence_source: input.receipt_verified === true ? 'receipt' : 'manual',
    learning_eligible: input.receipt_verified === true,
  };
  return appendAdaptiveEvent(event);
}

function runGate(cwd, command, timeoutMs) {
  return spawnSync(process.env.SHELL || '/bin/sh', ['-lc', command], {
    cwd, encoding: 'utf8', timeout: Number(timeoutMs || 120000), maxBuffer: 4 * 1024 * 1024,
  });
}

function gatePassed(result) { return result.status === 0 && !result.error; }

export function startAdaptiveRun(input) {
  const cwd = realpathSync(resolve(input.cwd || process.cwd()));
  const ledger = input.events || readAdaptiveRoutingEvents();
  const decisions = ledger.filter((row) => row?.type === 'adaptive_route_decision' && row.decision_id === input.decision_id);
  if (decisions.length !== 1) throw new Error('decision_id must match exactly one recorded route decision');
  const decision = decisions[0];
  if (decision.model_confirmation_required === true && !modelConfirmations(ledger, decision.decision_id).length) {
    throw new Error(`model routes are not confirmed for ${decision.decision_id}: run ${MODEL_CONFIRM_COMMAND.replace('<id>', decision.decision_id)}`);
  }
  const previousLease = readLocalJSON(leasePath(input.decision_id));
  const fallback = input.fallback === true;
  if (previousLease && !fallback) throw new Error('decision_id already has an execution lease');
  if (fallback && (!previousLease || previousLease.status !== 'verification_failed' || decision.selected_route !== 'direct')) {
    throw new Error('fallback requires a failed direct execution lease');
  }
  try {
    return createStartLease(input, { cwd, decision, previousLease, fallback });
  } catch (error) {
    recordStartFailure(decision.decision_id, error, input.now_ms);
    throw error;
  }
}

// Only a failure past the decision, confirmation, and lease checks is recorded. After a
// "not confirmed" error the next legitimate Agent call can be the planner, so that error
// must not arm the lease guard.
function recordStartFailure(decisionId, error, nowMs) {
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID || null;
  try {
    writeLocalJSON(startFailedPath(decisionId, sessionId), {
      schema: 1, decision_id: decisionId, session_id: sessionId,
      failed_at: new Date(nowMs ?? Date.now()).toISOString(), error: error.message,
    });
  } catch (writeError) {
    error.message += ` (the failed start was not recorded: ${writeError.message})`;
  }
}

function createStartLease(input, { cwd, decision, previousLease, fallback }) {
  // Checked before the expected files and gate commands: no flag gives a repository its first
  // commit, and an error about a missing gate command invites a placeholder command for a run
  // that still cannot start.
  const noBaseline = missingBaselineCommit(cwd);
  if (noBaseline) throw new Error(`route start records HEAD as the baseline, and ${noBaseline}. Create the first commit, then run route start again. An agent asks the user before it creates a repository or a commit.`);
  const expectedInput = fallback ? previousLease.expected_files : input.expected_files;
  const expectedFiles = [...new Set((expectedInput || []).map((file) => safeRelativeFile(cwd, file)))].sort();
  if (!expectedFiles.length) throw new Error('at least one expected file is required');
  const requiredGates = normalizeGates(decision.required_gates);
  const gateCommands = fallback ? previousLease.gate_commands : parseGateCommands(input.gate_commands);
  const missingCommands = requiredGates.filter((gate) => !gateCommands[gate]);
  if (missingCommands.length) throw new Error(`missing gate commands: ${missingCommands.join(', ')}`);
  const baselineDirty = gitStatus(cwd);
  if (baselineDirty.length && (fallback || input.allow_dirty !== true)) {
    // Only a tracked file under .xm/ reaches this list. Without the reason, the message reads
    // as if xm objected to its own state file.
    const trackedState = baselineDirty.some((file) => XM_STATE_PATH.test(file))
      ? '. A path under .xm/ is listed because git tracks it: commit or restore it, or stop tracking xm state with `git rm --cached`'
      : '';
    throw new Error(`working tree must be clean before route start: ${baselineDirty.join(', ')}${trackedState}`);
  }
  const baselineHead = gitHead(cwd);
  const baselineDirtyHashes = hashMap(cwd, baselineDirty);
  const baselineHashes = hashMap(cwd, expectedFiles);
  // Each gate runs once on the untouched tree so the receipt can name the gates that already
  // passed and so did not observe the change. This happens before started_at is stamped: the
  // route comparison reads the duration, and the baseline pass is not part of the work. A
  // fallback restarts from the same tree, so it reuses the stored results.
  const baselineGates = fallback
    ? previousLease.baseline_gates
    : requiredGates.map((gate) => ({ gate, passed: gatePassed(runGate(cwd, gateCommands[gate], input.timeout_ms)) }));
  // A gate that writes into the tree would turn the baseline into work nobody did: a rewritten
  // expected file lets an empty run pass verify, and a new file fails it. Refuse before any lease
  // exists and leave the files as they are, so the user can see what the gate wrote.
  if (!fallback) {
    const changed = new Set(gitStatus(cwd).filter((file) => !baselineDirty.includes(file)));
    for (const [file, hash] of Object.entries({ ...baselineDirtyHashes, ...baselineHashes })) {
      if (sha256File(resolve(cwd, file)) !== hash) changed.add(file);
    }
    if (changed.size) {
      throw new Error(`baseline gate run changed the working tree: ${[...changed].sort().join(', ')}; a gate must not change files git status reports, so restore them, point its output at an ignored path, and start again`);
    }
  }
  const lease = {
    schema: 1,
    decision_id: decision.decision_id,
    task_class: decision.task_class,
    selected_route: decision.selected_route,
    cwd,
    baseline_head: baselineHead,
    baseline_dirty: baselineDirty,
    baseline_dirty_hashes: baselineDirtyHashes,
    expected_files: expectedFiles,
    baseline_hashes: baselineHashes,
    baseline_gates: baselineGates,
    required_gates: requiredGates,
    gate_commands: gateCommands,
    started_at: fallback ? previousLease.started_at : new Date(input.now_ms ?? Date.now()).toISOString(),
    fallback_started_at: fallback ? new Date(input.now_ms ?? Date.now()).toISOString() : null,
    execution_phase: fallback ? 'planned-fallback' : decision.selected_route,
    failed_direct_receipt: fallback ? failedReceiptPath(decision.decision_id) : null,
    status: 'started',
  };
  if (fallback) writeLocalJSON(leasePath(decision.decision_id), lease);
  else createLocalJSON(leasePath(decision.decision_id), lease);
  return lease;
}

export function verifyAdaptiveRun(input) {
  const lease = readLocalJSON(leasePath(input.decision_id));
  if (!lease) throw new Error('execution lease not found');
  // A failed planned verification is re-verifiable: the planned route has no fallback, so
  // correcting the run and verifying again is its only way forward. A direct lease keeps
  // exactly two exits — `route start --fallback`, recorded as `escalated`, and `route abandon`,
  // recorded as `failed`. finishAdaptiveRun labels anything that is not a `planned-fallback`
  // as `accepted`, and escalation telemetry counts only `escalated`, so letting a direct lease
  // re-verify would erase the escalation the routing evidence gate depends on.
  const reverifiable = lease.status === 'started'
    || (lease.status === 'verification_failed' && lease.execution_phase !== 'direct');
  if (!reverifiable) {
    throw new Error(`execution lease is not verifiable: ${lease.status}`);
  }
  // The declaration is fixed at start. Amending it on re-verification was tried twice and
  // produced a passing receipt for a no-op run both times: an added path has no recorded
  // baseline, so it compares as changed forever, and seeding that baseline from the stored
  // blob diverges from the worktree bytes wherever a git checkout filter applies. Correcting
  // an incomplete declaration therefore needs a new lease, not a mutable one.
  if (Array.isArray(input.expected_files) && input.expected_files.length > 0) {
    throw new Error('expected files are fixed at route start; abandon the lease and start again with the full declaration');
  }
  // A lease written before baseline runs existed has no results, which reads as unknown (null).
  const baseline = new Map((lease.baseline_gates || []).map((row) => [row.gate, row.passed]));
  const gates = [];
  for (const gate of lease.required_gates) {
    const command = lease.gate_commands[gate];
    const result = runGate(lease.cwd, command, input.timeout_ms);
    gates.push({
      gate, command_sha256: createHash('sha256').update(command).digest('hex'),
      passed: gatePassed(result), exit_code: result.status, signal: result.signal || null,
      error_code: result.error?.code || null,
      passed_at_baseline: baseline.has(gate) ? baseline.get(gate) : null,
    });
  }
  for (const file of lease.expected_files) safeRelativeFile(lease.cwd, file);
  const changedFiles = gitStatus(lease.cwd);
  const unexpectedFiles = changedFiles.filter((file) => !lease.expected_files.includes(file) && !lease.baseline_dirty.includes(file));
  const finalHashes = hashMap(lease.cwd, lease.expected_files);
  const baselineDirtyChanged = changedBaselineDirty(lease);
  const changedExpectedFiles = lease.expected_files.filter((file) => lease.baseline_hashes[file] !== finalHashes[file]);
  const headChanged = gitHead(lease.cwd) !== lease.baseline_head;
  const passed = !headChanged && unexpectedFiles.length === 0 && baselineDirtyChanged.length === 0
    && changedExpectedFiles.length > 0 && gates.every((gate) => gate.passed);
  const receipt = {
    schema: 1, decision_id: lease.decision_id, task_class: lease.task_class, selected_route: lease.selected_route,
    baseline_head: lease.baseline_head, head_changed: headChanged, expected_files: lease.expected_files, changed_files: changedFiles,
    unexpected_files: unexpectedFiles, unexpected_hashes: hashMap(lease.cwd, unexpectedFiles), baseline_dirty_changed: baselineDirtyChanged,
    changed_expected_files: changedExpectedFiles, final_hashes: finalHashes, gates, passed,
    // Reported, never part of `passed`: a refactor's gates pass both times, and a test the
    // change adds cannot fail before it exists.
    gates_passing_before_change: gates.filter((gate) => gate.passed && gate.passed_at_baseline === true).map((gate) => gate.gate),
    verified_at: new Date(input.now_ms ?? Date.now()).toISOString(),
  };
  writeLocalJSON(receiptPath(lease.decision_id), receipt);
  if (!passed && lease.execution_phase === 'direct') {
    writeLocalJSON(failedReceiptPath(lease.decision_id), receipt);
    appendAdaptiveEvent({
      schema_v: 1, type: 'adaptive_route_verification_failed', event_id: `arvf-${randomBytes(8).toString('hex')}`,
      timestamp: receipt.verified_at, decision_id: lease.decision_id, task_class: lease.task_class, selected_route: 'direct',
    });
  }
  writeLocalJSON(leasePath(lease.decision_id), {
    ...lease, status: passed ? 'verified' : 'verification_failed',
    // Retained on any failure, not just a direct one. Dropping them on a planned failure
    // left the lease unrecoverable: fallback is direct-only and re-verification needs the
    // commands to re-run the gates, so nothing could move the lease forward.
    gate_commands: passed ? undefined : lease.gate_commands,
  });
  return receipt;
}

export function finishAdaptiveRun(input) {
  const lease = readLocalJSON(leasePath(input.decision_id));
  const receipt = readLocalJSON(receiptPath(input.decision_id));
  if (!lease || !receipt) throw new Error('verified execution receipt is required');
  if (lease.status !== 'verified' || receipt.passed !== true) throw new Error('execution receipt did not pass');
  for (const file of lease.expected_files) safeRelativeFile(lease.cwd, file);
  if (gitHead(lease.cwd) !== receipt.baseline_head) throw new Error('HEAD changed after verification receipt');
  const currentHashes = hashMap(lease.cwd, lease.expected_files);
  if (JSON.stringify(currentHashes) !== JSON.stringify(receipt.final_hashes)) {
    throw new Error('expected files changed after verification receipt');
  }
  const dirtyChanged = changedBaselineDirty(lease);
  if (dirtyChanged.length) throw new Error(`baseline dirty bytes changed after verification receipt; restore them and finish again: ${dirtyChanged.join(', ')}`);
  const currentUnexpected = gitStatus(lease.cwd).filter((file) => !lease.expected_files.includes(file) && !lease.baseline_dirty.includes(file));
  if (currentUnexpected.length) throw new Error(`unexpected files changed after verification: ${currentUnexpected.join(', ')}`);
  const startedAt = Date.parse(lease.started_at);
  const durationMs = Number.isFinite(startedAt) ? Math.max(0, (input.now_ms ?? Date.now()) - startedAt) : null;
  const measuredCost = input.cost_event_id
    ? measuredCostForEvent(input.cost_event_id, lease.decision_id)
    : measuredCostForDecision(lease.decision_id);
  const outcomeName = lease.execution_phase === 'planned-fallback' ? 'escalated' : 'accepted';
  const outcome = recordAdaptiveOutcome({
    decision_id: lease.decision_id, task_class: lease.task_class, selected_route: lease.selected_route,
    outcome: outcomeName, quality_passed: true, gates_run: receipt.gates.map((gate) => gate.gate),
    duration_ms: durationMs, cost_usd: measuredCost,
    receipt_verified: true,
  });
  writeLocalJSON(leasePath(lease.decision_id), { ...lease, status: 'finished', finished_at: outcome.timestamp });
  // Surfaced so a run that skipped the model question (source=default) is visible in the report.
  const confirmation = modelConfirmations(readAdaptiveRoutingEvents(), lease.decision_id)[0] || null;
  return {
    lease: readLocalJSON(leasePath(lease.decision_id)), receipt, outcome,
    model_confirmation_source: confirmation?.source ?? null,
  };
}

export function adaptiveRunStatus(decisionId = null, nowMs = Date.now()) {
  if (!existsSync(adaptiveRunDir())) return { schema: 1, runs: [] };
  const names = decisionId ? [`${decisionId}.lease.json`] : readdirSync(adaptiveRunDir()).filter((name) => name.endsWith('.lease.json'));
  const runs = names.map((name) => readLocalJSON(join(adaptiveRunDir(), name))).filter(Boolean).map((lease) => {
    const started = Date.parse(lease.started_at);
    const ageMs = Number.isFinite(started) ? Math.max(0, nowMs - started) : null;
    const changed = existsSync(lease.cwd) ? gitStatus(lease.cwd) : null;
    let nextAction = 'none';
    if (lease.status === 'started') nextAction = changed?.length ? 'verify' : 'abandon_or_resume';
    else if (lease.status === 'verification_failed') {
      // Only a direct execution can restart as a planned fallback (startAdaptiveRun rejects
      // --fallback for every other route). Recommending it for a planned run pointed the
      // user at a command that refuses to run, after telling them to discard clean work.
      if (lease.execution_phase === 'direct') {
        nextAction = changed?.length ? 'restore_clean_then_fallback' : 'start_fallback';
      } else {
        const receipt = readLocalJSON(receiptPath(lease.decision_id));
        // Every action named here has to be one the CLI accepts for this lease — recommending
        // a command that refuses to run is the defect this branch was added to fix. The
        // declaration is fixed at start, so an undeclared change is resolved by restoring it,
        // not by amending the lease.
        if (receipt?.head_changed) nextAction = 'restore_head_then_abandon';
        else if (receipt?.unexpected_files?.length) nextAction = lease.execution_phase === 'planned' && onlyUndeclaredFailure(receipt) ? 'restore_undeclared_then_verify_or_close' : 'restore_undeclared_then_verify';
        else nextAction = 'fix_then_verify';
      }
    }
    else if (lease.status === 'verified') nextAction = 'finish';
    return {
      decision_id: lease.decision_id, task_class: lease.task_class, selected_route: lease.selected_route,
      status: lease.status, execution_phase: lease.execution_phase, started_at: lease.started_at, age_ms: ageMs,
      stale: ageMs != null && ageMs > 24 * 60 * 60 * 1000 && !['finished', 'abandoned', 'closed'].includes(lease.status),
      changed_files: changed, next_action: nextAction,
    };
  });
  if (decisionId && !runs.length) throw new Error('execution lease not found');
  return { schema: 1, runs: runs.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at))) };
}

function onlyUndeclaredFailure(receipt) {
  return receipt.head_changed === false && !receipt.baseline_dirty_changed?.length && receipt.changed_expected_files?.length > 0
    && receipt.unexpected_files?.length > 0 && Array.isArray(receipt.gates) && receipt.gates.every((gate) => gate.passed);
}

// A planned run whose gates all passed but that also changed files outside its declaration
// had no exit: restoring a change the gates need fails them, abandon needs the baseline
// worktree, and amending the declaration was rejected (see verifyAdaptiveRun). Close records
// the reason and the files without an outcome, so the run neither counts as accepted nor marks
// its task class with a quality failure that keeps it planned for good.
export function closeAdaptiveRun(input) {
  const lease = readLocalJSON(leasePath(input.decision_id));
  if (!lease) throw new Error('execution lease not found');
  if (lease.status !== 'verification_failed') throw new Error(`only a failed verification can be closed: ${lease.status}`);
  // A planned-fallback lease carries the direct attempt's verification failure, which only
  // an outcome resolves; closing it without one would keep the task class planned for good.
  if (lease.execution_phase !== 'planned') {
    throw new Error(`only a planned lease can be closed: a direct lease uses route start --fallback or route abandon, and a planned-fallback lease must finish or abandon so its escalation is recorded (${lease.execution_phase})`);
  }
  const receipt = readLocalJSON(receiptPath(lease.decision_id));
  if (!receipt || !onlyUndeclaredFailure(receipt)) {
    throw new Error('close needs a receipt whose gates all passed and whose only failure is undeclared files');
  }
  if (!existsSync(lease.cwd)) throw new Error('execution repository is unavailable; lease preserved for manual recovery');
  if (gitHead(lease.cwd) !== receipt.baseline_head) throw new Error('HEAD changed after verification receipt');
  if (JSON.stringify(hashMap(lease.cwd, lease.expected_files)) !== JSON.stringify(receipt.final_hashes)) {
    throw new Error('expected files changed after verification receipt; verify again');
  }
  if (!receipt.unexpected_hashes) throw new Error('the receipt predates undeclared-file hashes; verify again');
  const dirtyChanged = changedBaselineDirty(lease);
  if (dirtyChanged.length) throw new Error(`baseline dirty bytes changed after verification receipt; verify again: ${dirtyChanged.join(', ')}`);
  const undeclared = gitStatus(lease.cwd).filter((file) => !lease.expected_files.includes(file) && !lease.baseline_dirty.includes(file));
  if (JSON.stringify(undeclared) !== JSON.stringify(receipt.unexpected_files)
    || JSON.stringify(hashMap(lease.cwd, undeclared)) !== JSON.stringify(receipt.unexpected_hashes)) {
    throw new Error('undeclared files changed after verification receipt; verify again');
  }
  const closed = {
    ...lease, status: 'closed', closed_reason: 'undeclared_files', undeclared_files: receipt.unexpected_files,
    closed_at: new Date(input.now_ms ?? Date.now()).toISOString(), gate_commands: undefined,
  };
  writeLocalJSON(leasePath(lease.decision_id), closed);
  return closed;
}

export function abandonAdaptiveRun(input) {
  const lease = readLocalJSON(leasePath(input.decision_id));
  if (!lease) {
    // A start that failed left no lease to close, but its record still blocks Agent
    // dispatches through the lease guard. Abandoning releases that block for the session
    // that runs this command only: releasing every session's record would let one session
    // unblock another whose start also failed.
    const ownPath = /^route-[0-9a-f]{16}$/.test(String(input.decision_id))
      ? startFailedPath(input.decision_id, process.env.CLAUDE_CODE_SESSION_ID || null) : null;
    const failedStart = ownPath ? readLocalJSON(ownPath) : null;
    if (!failedStart || failedStart.abandoned_at) throw new Error('execution lease not found');
    const dropped = { ...failedStart, status: 'start_abandoned', abandoned_at: new Date(input.now_ms ?? Date.now()).toISOString() };
    writeLocalJSON(ownPath, dropped);
    return dropped;
  }
  if (['finished', 'abandoned', 'closed'].includes(lease.status)) throw new Error(`execution lease is already ${lease.status}`);
  if (!existsSync(lease.cwd)) throw new Error('execution repository is unavailable; lease preserved for manual recovery');
  if (gitHead(lease.cwd) !== lease.baseline_head) throw new Error('cannot abandon after HEAD changed');
  const changed = gitStatus(lease.cwd);
  if (JSON.stringify(changed) !== JSON.stringify(lease.baseline_dirty)) {
    throw new Error('cannot abandon while worktree differs from the recorded baseline');
  }
  const currentDirtyHashes = hashMap(lease.cwd, lease.baseline_dirty);
  if (JSON.stringify(currentDirtyHashes) !== JSON.stringify(lease.baseline_dirty_hashes)) {
    throw new Error('cannot abandon after baseline dirty bytes changed');
  }
  // A planned-fallback lease keeps the direct attempt's verification failure whatever its own
  // status is, and only an outcome resolves that failure.
  const unresolvedFailure = unresolvedVerificationFailures(readAdaptiveRoutingEvents(), lease.task_class)
    .some((event) => event.decision_id === lease.decision_id);
  if (lease.status === 'verification_failed' || unresolvedFailure) {
    const receipt = readLocalJSON(receiptPath(lease.decision_id));
    recordAdaptiveOutcome({
      decision_id: lease.decision_id, task_class: lease.task_class, selected_route: lease.selected_route,
      outcome: 'failed', quality_passed: false, gates_run: receipt?.gates?.filter((gate) => gate.passed).map((gate) => gate.gate) || [],
      receipt_verified: true,
    });
  }
  const abandoned = { ...lease, status: 'abandoned', abandoned_at: new Date(input.now_ms ?? Date.now()).toISOString() };
  writeLocalJSON(leasePath(lease.decision_id), abandoned);
  return abandoned;
}

function take(args, name, fallback = null) {
  const direct = args.indexOf(`--${name}`);
  if (direct >= 0) return args[direct + 1] ?? fallback;
  const prefix = `--${name}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) ?? fallback;
}

function has(args, name) {
  const option = `--${name}`;
  const given = new Set(args
    .filter((arg) => arg === option || arg.startsWith(`${option}=`))
    .map((arg) => (arg === option ? 'true' : arg.slice(option.length + 1))));
  for (const value of given) {
    if (value !== 'true' && value !== 'false') throw new Error(`${option} accepts only true or false (got "${value}")`);
  }
  if (given.size > 1) throw new Error(`${option} is given as both true and false`);
  return given.has('true');
}
// A trailing `--plan` with no value would otherwise read as "no override" and confirm the default.
function modelOption(args, name) {
  const value = take(args, name);
  if (value == null && has(args, name)) throw new Error(`--${name} requires a model value`);
  return value;
}
function list(value) { return String(value || '').split(',').map((item) => item.trim()).filter(Boolean); }
function values(args, name) {
  const result = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === `--${name}` && args[index + 1]) result.push(args[index + 1]);
    else if (args[index].startsWith(`--${name}=`)) result.push(args[index].slice(name.length + 3));
  }
  return result;
}

const ROUTE_USAGE = 'Usage: xm build route decide|confirm|models|start|verify|finish|status|abandon|close|record|report [options]';

const ROUTE_HELP = {
  decide: '--kind <kind> --scope bounded|broad --independent|--shared --files a,b --risk low|medium|high --failure-modes <n> --gates test,boundary,... [--class <id>] [--public-contract] [--external-dependency] [--data-migration] [--security-sensitive] [--json]',
  confirm: '--decision-id <id> --host claude|codex --session-model <id> [--plan <model>] [--exec <model>] --source asked|args|default\n  <model>  haiku|sonnet|opus|fable|inherit or vendor:model[:effort]; applies to this decision only and never edits config\n  --source asked = the user answered the question, args = the user passed --plan/--exec, default = the caller cannot ask',
  models: '--host claude|codex --session-model <id> [--plan <model>] [--exec <model>]\n  Resolves the same routes as confirm without writing the ledger.',
  start: '--decision-id <id> --expected-files a,b --gate-cmd \'<gate>=<command>\' (once per gate; chain several commands with &&) [--allow-dirty] [--fallback] [--timeout-ms <n>]\n  --allow-dirty  start with pre-existing uncommitted files (e.g. an uncommitted plan PRD); their hashes are kept in the baseline\n  Runs each gate once before the change and stores pass or fail; route verify reports the gates that already passed.\n  --timeout-ms   per-gate limit for that baseline run (default 120000)',
  verify: '--decision-id <id> [--expected-files a,b] [--timeout-ms <n>]',
  finish: '--decision-id <id> [--cost-event-id <id>]',
  status: '[--decision-id <id>]',
  abandon: '--decision-id <id>\n  Closes an interrupted lease. With no lease, drops the failed start of this session so the lease guard hook stops blocking its Agent dispatches.',
  close: '--decision-id <id>',
  record: '--decision-id <id> --class <id> --route direct|planned --outcome accepted|escalated|failed --quality pass|fail [--gates-run a,b] [--duration-ms <n>] [--cost-usd <n>] [--json]',
  report: '[--class <id>]',
};

// The verbs whose result looks valid when an option is dropped: a route without its risk
// flag, or the default model in place of the one the user chose.
const ROUTE_STRICT_OPTIONS = {
  decide: {
    values: ['kind', 'scope', 'files', 'risk', 'failure-modes', 'gates', 'class'],
    flags: ['independent', 'shared', 'shared-state', 'public-contract', 'external-dependency', 'data-migration', 'security-sensitive', 'json'],
  },
  confirm: { values: ['decision-id', 'host', 'session-model', 'plan', 'exec', 'source'], flags: ['json'] },
  models: { values: ['host', 'session-model', 'plan', 'exec'], flags: ['json'] },
};

function rejectUnreadArguments(verb, args) {
  const known = ROUTE_STRICT_OPTIONS[verb];
  if (!known) return;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      throw new Error(`unexpected argument: "${arg}" (see xm build route ${verb} --help)`);
    }
    const [name] = arg.slice(2).split('=', 1);
    const takesValue = known.values.includes(name);
    if (!takesValue && !known.flags.includes(name)) {
      throw new Error(`unknown option: --${name} (see xm build route ${verb} --help)`);
    }
    if (takesValue && !arg.includes('=') && !args[index + 1]?.startsWith('--')) index += 1;
  }
}

export function cmdAdaptiveRoute(args) {
  const [verb] = args;
  try {
    const json = has(args, 'json');
    if (has(args, 'help') || args.includes('-h')) {
      console.log(ROUTE_HELP[verb] ? `Usage: xm build route ${verb} ${ROUTE_HELP[verb]}` : ROUTE_USAGE);
      return null;
    }
    rejectUnreadArguments(verb, args);
    if (verb === 'decide') {
      const files = list(take(args, 'files'));
      const classification = classifyAdaptiveTask({
        kind: take(args, 'kind'), files, scope: take(args, 'scope'),
        independent: has(args, 'independent') && !has(args, 'shared'),
        shared_state: has(args, 'shared-state') || has(args, 'shared'),
        public_contract: has(args, 'public-contract'),
        external_dependency: has(args, 'external-dependency'),
        data_migration: has(args, 'data-migration'),
        security_sensitive: has(args, 'security-sensitive'),
        risk: take(args, 'risk'),
      });
      const decision = decideAdaptiveRoute({
        task_class: take(args, 'class'),
        classification,
        failure_modes: Number(take(args, 'failure-modes', 0)),
        gates: list(take(args, 'gates')),
        model_routes: resolveAdaptiveModelRoutes(),
      }, readAdaptiveRoutingEvents());
      recordAdaptiveDecision(decision, { model_confirmation_required: true });
      const result = {
        ...decision,
        model_confirmation: {
          required: true, confirmed: false,
          command: MODEL_CONFIRM_COMMAND.replace('<id>', decision.decision_id),
        },
      };
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'confirm') {
      const result = confirmAdaptiveModels({
        decision_id: take(args, 'decision-id'), host: take(args, 'host'), session_model: take(args, 'session-model'),
        plan: modelOption(args, 'plan'), exec: modelOption(args, 'exec'), source: take(args, 'source'),
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'models') {
      const result = {
        schema: 1,
        ...resolveConfirmedModelRoutes({
          host: take(args, 'host'), session_model: take(args, 'session-model'),
          plan: modelOption(args, 'plan'), exec: modelOption(args, 'exec'),
        }),
      };
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'record') {
      const quality = take(args, 'quality');
      const event = recordAdaptiveOutcome({
        decision_id: take(args, 'decision-id'),
        task_class: take(args, 'class'),
        selected_route: take(args, 'route'),
        outcome: take(args, 'outcome'),
        quality_passed: quality === 'pass' ? true : quality === 'fail' ? false : null,
        gates_run: list(take(args, 'gates-run')),
        duration_ms: take(args, 'duration-ms'),
        cost_usd: take(args, 'cost-usd'),
      });
      const result = { schema: 1, recorded: true, event };
      console.log(json ? JSON.stringify(result, null, 2) : `Recorded adaptive outcome ${event.event_id}`);
      return result;
    }
    if (verb === 'start') {
      const result = startAdaptiveRun({
        decision_id: take(args, 'decision-id'), expected_files: list(take(args, 'expected-files')),
        gate_commands: values(args, 'gate-cmd'), allow_dirty: has(args, 'allow-dirty'), fallback: has(args, 'fallback'),
        timeout_ms: take(args, 'timeout-ms'),
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'verify') {
      const result = verifyAdaptiveRun({
        decision_id: take(args, 'decision-id'), timeout_ms: take(args, 'timeout-ms'),
        expected_files: list(take(args, 'expected-files')),
      });
      console.log(JSON.stringify(result, null, 2));
      if (!result.passed) process.exitCode = 2;
      return result;
    }
    if (verb === 'finish') {
      if (take(args, 'cost-usd') != null) throw new Error('route finish does not accept self-reported --cost-usd; actual cost is linked automatically');
      const result = finishAdaptiveRun({
        decision_id: take(args, 'decision-id'), cost_event_id: take(args, 'cost-event-id'),
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'status') {
      const result = adaptiveRunStatus(take(args, 'decision-id'));
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'abandon') {
      const result = abandonAdaptiveRun({ decision_id: take(args, 'decision-id') });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'close') {
      const result = closeAdaptiveRun({ decision_id: take(args, 'decision-id') });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (verb === 'report') {
      const events = readAdaptiveRoutingEvents();
      const requestedClass = take(args, 'class');
      const classes = requestedClass
        ? [requestedClass]
        : [...new Set(events.map((event) => event?.task_class).filter((value) => TASK_CLASS_PATTERN.test(String(value))))].sort();
      const reports = classes.map((taskClass) => {
        const telemetry = aggregateAdaptiveRouting(events, taskClass);
        return {
          task_class: taskClass,
          evidence_blockers: adaptiveEvidenceBlockers(telemetry),
          comparison_ready: telemetry.direct_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES
            && telemetry.planned_samples >= ADAPTIVE_MIN_PLANNED_SAMPLES,
          coverage: {
            cost: telemetry.cost_measurement_coverage,
            latency: telemetry.latency_measurement_coverage,
            quality: telemetry.samples ? 1 : null,
          },
          telemetry,
        };
      });
      const result = { schema: 1, reports };
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    throw new Error(ROUTE_USAGE);
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
    return null;
  }
}
