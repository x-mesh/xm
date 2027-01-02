#!/usr/bin/env node
// .claude/hooks/block-marketplace-copy.mjs
//
// PreToolUse hook: deny Edit/Write/MultiEdit/NotebookEdit on xm marketplace copies.
// Source of truth for the protected set: scripts/sync-bundle.sh
// Rationale: CLAUDE.md § Edit Policy + § Lessons (x-humble) L4/L5.

import path from 'node:path';

import { findSourcePath } from './marketplace-copies.mjs';

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  let input;
  try {
    const raw = await readStdin();
    input = raw ? JSON.parse(raw) : {};
  } catch {
    // Malformed hook payload — fail open so we don't break the session.
    process.exit(0);
  }

  const toolName = input.tool_name;
  if (!WRITE_TOOLS.has(toolName)) {
    process.exit(0);
  }

  const filePath = input.tool_input?.file_path;
  if (typeof filePath !== 'string' || filePath.length === 0) {
    process.exit(0);
  }

  // Prefer CLAUDE_PROJECT_DIR (the repo root) so the check is stable regardless
  // of which subdirectory the shell was launched from.
  const projectRoot = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
  const rel = path.relative(projectRoot, abs);

  // Outside the repo root — not our concern.
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    process.exit(0);
  }

  const source = findSourcePath(rel, projectRoot);
  if (!source) {
    process.exit(0);
  }

  process.stderr.write(
    `✋ Blocked by .claude/hooks/block-marketplace-copy.mjs\n` +
      `\n` +
      `${rel} is a marketplace copy — a build artifact produced by scripts/sync-bundle.sh.\n` +
      `\n` +
      `Edit the source instead:\n` +
      `  ${source}\n` +
      `\n` +
      `After editing the source, run \`./scripts/sync-bundle.sh\` to update the bundle.\n` +
      `See CLAUDE.md § Edit Policy.\n`
  );
  process.exit(2);
}

main();
