// Lists what earlier runs left behind, and removes it with --apply. Finished runs clean up after themselves; this is for
// runs that were interrupted.
// Usage: node cleanup.mjs [--apply]
import { listIsolated, removeIsolated } from './isolated.mjs';
import { parseArgs, runScript } from './panel.mjs';
import { cleanupPlan, listRuns, printPlan, removeRun } from './runs.mjs';

await runScript(async () => {
  const { apply } = parseArgs({ apply: false });
  const runs = listRuns();
  const trials = listIsolated();
  if (runs.length + trials.length === 0) console.log('Nothing to clean up.');
  for (const name of runs) {
    if (apply) await removeRun(name);
    else printPlan(cleanupPlan(name));
  }
  // What cli-trial.mjs leaves when its window was closed half way.
  for (const { root, going } of trials) {
    if (!apply || going) console.log(`\nTrial folder of cli-trial.mjs: ${root}${going ? ` (still going, PID ${going})` : ''}`);
    else console.log((await removeIsolated(root)) ? `\nRemoved ${root}` : `\nLeft behind, something still holds it: ${root}`);
  }
  if (runs.length + trials.length && !apply) console.log('\nNothing was removed; add --apply to do it. Runs that are still going, or held by the live panel, stay.');
});
