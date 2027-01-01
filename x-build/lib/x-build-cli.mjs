#!/usr/bin/env node

/**
 * x-build — Phase-Based Project Harness CLI
 * term-mesh 생태계의 프로젝트 라이프사이클 관리 도구
 *
 * Usage: node <plugin-root>/lib/x-build-cli.mjs <command> [args] [options]
 */

import { extractFlags } from './x-build/cli-flags.mjs';

// `progress` runs between the steps of every plan, so it loads only its own modules.
// It names its plan with --plan and has no use for --project.
const [command, ...args] = extractFlags(process.argv.slice(2)).cleaned;
if (command === 'progress' && process.env.XKIT_SERVER !== '1') {
  const [{ cmdProgress }, { recordOnExit }] = await Promise.all([import('./x-build/plan-progress.mjs'), import('./x-build/dispatch-trace.mjs')]);
  await recordOnExit('build progress');
  await cmdProgress(args);
} else {
  await import('./x-build/cli-commands.mjs');
}
