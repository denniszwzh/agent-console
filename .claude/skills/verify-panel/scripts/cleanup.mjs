// Lists what earlier runs left behind, and removes it with --apply. Finished runs clean up after themselves; this is for
// runs that were interrupted.
// Usage: node cleanup.mjs [--apply]
import { parseArgs, runScript } from './panel.mjs';
import { cleanupPlan, listRuns, printPlan, removeRun } from './runs.mjs';

await runScript(async () => {
  const { apply } = parseArgs({ apply: false });
  const runs = listRuns();
  if (runs.length === 0) console.log('Nothing to clean up.');
  for (const name of runs) {
    if (apply) await removeRun(name);
    else printPlan(name, cleanupPlan(name));
  }
  if (runs.length && !apply) console.log('\nNothing was removed. Stop runs that are still going, then add --apply.');
});
