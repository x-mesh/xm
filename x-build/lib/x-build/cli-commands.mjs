/** Every x-build command except `progress`, which x-build-cli.mjs routes without loading this file. */

import { resolveProject, resetCircuitBreaker, getCircuitState, setExplicitProject, cmdProjectKind } from './core.mjs';
import { cmdInit, cmdList, cmdArchive, cmdStatus, cmdClose, cmdDashboard, interactiveInit, interactiveDashboard, cmdHandoffFull, cmdHandoffMirror, cmdHandon } from './project.mjs';
import { cmdPhase, cmdGate, cmdCheckpoint } from './phase.mjs';
import { cmdTasks, cmdTaskCheck, cmdSteps, cmdRun, cmdRunStatus, cmdReviewGroup, cmdGroupCheck, interactiveTasksAdd, cmdDispatch } from './tasks.mjs';
import { cmdLater } from './later.mjs';
import { cmdHooks } from './hooks.mjs';
import { cmdPlan, cmdPlanCheck, cmdPrdGate, cmdPrdCheck, cmdConsensus, cmdDiscuss, cmdResearch, cmdForecast, cmdCostPredict, cmdRoi, cmdNext, cmdHandoff, cmdSummarize, cmdSaveArtifact, cmdContextUsage, cmdResearchCheck } from './plan.mjs';
import { cmdQuality, cmdVerifyCoverage, cmdVerifyTraceability, cmdVerifyContracts, cmdVerifyReviewFix, cmdVerifyDrift, cmdReviewPrecision } from './verify.mjs';
import { cmdExport, cmdImport } from './export.mjs';
import { cmdAlias, cmdDemo, cmdWatch, cmdMetrics, cmdMode, cmdContext, cmdPhaseContext, cmdDecisions, cmdTemplates, printHelp } from './misc.mjs';
import { cmdRelease } from './release.mjs';
import { cmdGatePanel } from './gate-panel.mjs';
import { cmdWorktrees, cmdReviewIntegration } from './worktrees.mjs';
import { cmdCostCache } from './cost-cache.mjs';
import { cmdEffectiveness } from './effectiveness.mjs';
import { cmdImportPlan } from './plan-import.mjs';
import { cmdXPlan } from './plan-bridge.mjs';
import { cmdAdaptiveRoute } from './adaptive-routing.mjs';
import { cmdAdaptiveProof } from './adaptive-proof.mjs';
import { cmdAttention } from './attention.mjs';
import { cmdMutate, cmdMutateDiff } from './mutate.mjs';
import { cmdVerifyTests } from './escape-verify.mjs';
import { cmdBatch } from './batch.mjs';
import { cmdPr } from './pr-land.mjs';
import { cmdNextWork } from './next-work.mjs';
import { extractFlags } from './cli-flags.mjs';

// Skip top-level execution when imported by xm-server
if (process.env.XKIT_SERVER !== '1') {

const { cleaned: _cleanedArgv, projectFlag: _projectFlag } = extractFlags(process.argv.slice(2));

// Make --project apply to every subcommand's resolveProject() call. Without
// this, multi-active workspaces collapse all writes onto findCurrentProject()
// (last-init wins) and the user's explicit target is silently discarded.
if (_projectFlag) setExplicitProject(_projectFlag);

// ── Main Router ─────────────────────────────────────────────────────

const [cmd, ...args] = _cleanedArgv;

// Do not re-inject --project as a positional argument. setExplicitProject above
// is the single routing channel for the flag. Re-injection made trailing flags
// such as `phase next --project demo --json` turn `--json` into the project
// name (and auto-created a ghost project named `-json`). Commands that support
// a legacy positional project still receive an actual positional unchanged.

switch (cmd) {
  case 'init':
    if (args.length === 0) { await interactiveInit(); } else { cmdInit(args); }
    break;
  case 'list':       cmdList(args); break;
  case 'archive':    cmdArchive(args); break;
  case 'status':     cmdStatus(args); break;
  case 'phase':      cmdPhase(args); break;
  case 'gate':       cmdGate(args); break;
  case 'tasks':
    if (args[0] === 'add' && args.length <= 1) { await interactiveTasksAdd(); }
    else { cmdTasks(args); }
    break;
  case 'task-check':  cmdTaskCheck(args); break;
  case 'later': cmdLater(args); break;
  case 'hooks': cmdHooks(args); break;
  case 'steps':      cmdSteps(args); break;
  case 'checkpoint': cmdCheckpoint(args); break;
  case 'context':       cmdContext(args); break;
  case 'close':         cmdClose(args); break;
  case 'quality':       cmdQuality(args); break;
  case 'templates':     cmdTemplates(args); break;
  case 'decisions':     cmdDecisions(args); break;
  case 'summarize':     cmdSummarize(args); break;
  case 'forecast':      cmdForecast(args); break;
  case 'cost':
    if (args[0] === 'predict') cmdCostPredict(args.slice(1));
    else if (args[0] === 'cache') cmdCostCache(args.slice(1));
    else {
      console.error('Usage: xm cost predict <task-description> [--role executor] [--strategy name] [--size small|medium|large]\n       xm cost cache gc [--dry-run] [--model model] [--ttl-days days]');
      process.exitCode = 1;
    }
    break;
  case 'roi':           cmdRoi(args); break;
  case 'run':            await cmdRun(args); break;
  case 'mode':           cmdMode(args); break;
  case 'export':         cmdExport(args); break;
  case 'import':         cmdImport(args); break;
  case 'import-plan':    await cmdImportPlan(args); break;
  case 'plan':
    console.error('⚠ `xm build plan` is deprecated; use `xm plan`. Delegating to x-plan.');
    process.exitCode = await cmdXPlan(args);
    break;
  case 'legacy-plan':    await cmdPlan(args); break;
  case 'build':          await cmdPlan(['--execute', ...args]); break;
  case 'discuss':        cmdDiscuss(args); break;
  case 'research':       cmdResearch(args); break;
  case 'plan-check':     cmdPlanCheck(args); break;
  case 'research-check': await cmdResearchCheck(args); break;
  case 'project-kind':   cmdProjectKind(args); break;
  case 'dispatch':       cmdDispatch(args); break;
  case 'prd-check':      cmdPrdCheck(args); break;
  case 'prd-gate':       cmdPrdGate(args); break;
  case 'consensus':      cmdConsensus(args); break;
  case 'next':           await cmdNext(args); break;
  case 'handoff':
    if (args.includes('--mirror-status') || args.includes('--mirror-skip') || args.some(a => a === '--mirror-done' || a.startsWith('--mirror-done='))) { cmdHandoffMirror(args); }
    else if (args.includes('--full')) { cmdHandoffFull(args); }
    else { cmdHandoff(args); }
    break;
  case 'handon':         cmdHandon(args); break;
  case 'verify-coverage': cmdVerifyCoverage(args); break;
  case 'verify-traceability': cmdVerifyTraceability(args); break;
  case 'verify-contracts': cmdVerifyContracts(args); break;
  case 'verify-review-fix': await cmdVerifyReviewFix(args); break;
  case 'review-precision': cmdReviewPrecision(args); break;
  case 'verify-drift': cmdVerifyDrift(args); break;
  case 'context-usage':  cmdContextUsage(args); break;
  case 'save':           cmdSaveArtifact(args); break;
  case 'run-status':     cmdRunStatus(args); break;
  case 'review-group':   cmdReviewGroup(args); break;
  case 'group-check':    cmdGroupCheck(args); break;
  case 'watch':         cmdWatch(args); break;
  case 'dashboard':     cmdDashboard(); break;
  case 'metrics':       cmdMetrics(args); break;
  case 'effectiveness': cmdEffectiveness(args); break;
  case 'attention': cmdAttention(args); break;
  case 'mutate': await cmdMutate(args); break;
  // `xm mutate` routes here; the dispatcher keeps the diff entry separate.
  case 'mutate-diff': await cmdMutateDiff(args); break;
  case 'verify-tests': cmdVerifyTests(args); break;
  case 'route':
    if (args[0] === 'prove') cmdAdaptiveProof(args.slice(1));
    else cmdAdaptiveRoute(args);
    break;
  case 'phase-context': cmdPhaseContext(args); break;
  case 'alias':         cmdAlias(args); break;
  case 'demo':          cmdDemo(args); break;
  case 'release':       cmdRelease(args); break;
  case 'gate-panel':    cmdGatePanel(args); break;
  case 'worktrees':     cmdWorktrees(args); break;
  case 'batch':         await cmdBatch(args); break;
  case 'pr':            await cmdPr(args); break;
  // `xm next` routes here; `next` is the x-build phase command.
  case 'next-work':     cmdNextWork(args); break;
  case 'review-integration': cmdReviewIntegration(args); break;
  case 'circuit-breaker': {
    const project = resolveProject(args[1]);
    if (args[0] === 'reset') { resetCircuitBreaker(project); }
    else if (args[0] === 'status') {
      const cb = getCircuitState(project);
      console.log(`⚡ Circuit breaker: ${cb.state} (${cb.reason}; failures: ${cb.consecutive_failures})`);
      if (cb.cooldown_until) console.log(`  Cooldown until: ${cb.cooldown_until}`);
    }
    else { console.error('Usage: x-build circuit-breaker <reset|status>'); }
    break;
  }
  case 'help':
  case '--help':
  case '-h':            printHelp(); break;
  default:
    if (!cmd) {
      await interactiveDashboard();
    } else {
      console.error(`❌ Unknown command: "${cmd}". Run: x-build help`);
      process.exit(1);
    }
}
} // end XKIT_SERVER guard
