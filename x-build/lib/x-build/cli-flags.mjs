/** Takes --project out of the arguments, wherever it stands. */
export function extractFlags(rawArgs) {
  const cleaned = [];
  let projectFlag = null;
  for (let i = 0; i < rawArgs.length; i++) {
    if ((rawArgs[i] === '--project' || rawArgs[i] === '-p') && i + 1 < rawArgs.length) {
      projectFlag = rawArgs[++i];
    } else if (rawArgs[i].startsWith('--project=')) {
      projectFlag = rawArgs[i].slice('--project='.length);
    } else if (rawArgs[i] === '--global') {
      // already handled in core.mjs, skip
    } else {
      cleaned.push(rawArgs[i]);
    }
  }
  return { cleaned, projectFlag };
}
