import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendStatus, isFinished, laneDirs } from '@lobstah/core';
import type { Lane } from '@lobstah/core';
import { main } from './run.js';
import { reapStarted } from './reap.js';
import { releaseReviewWorktree, warmPool } from '@lobstah/worktree';

export { main } from './run.js';
export type { RunnerDeps } from './run.js';
export { planStart } from './plan.js';
export { reapStarted, startedBy, listProcesses, stopPids } from './reap.js';
export type { ProcRow } from './reap.js';
export type { StartPlan } from './plan.js';

const EXIT_LINGER_MS = 5000;

export function runRunner(activeDirArg: string, laneArg?: string): void {
  const lane = (laneArg === 'chore' ? 'chore' : 'work') as Lane;
  const id = path.basename(activeDirArg);
  main(activeDirArg, lane, { reap: () => reapStarted(process.pid) })
    .catch((err) => {
      try {
        if (!isFinished(id, lane)) {
          appendStatus(id, lane, 'failed', String(err instanceof Error ? err.message : err).slice(0, 500));
        }
        fs.renameSync(activeDirArg, path.join(laneDirs(lane).done, id));
      } catch {
      }
      process.exitCode = 1;
    })
    .finally(async () => {
      await releaseReviewWorktree(id, lane, console.log);
      setTimeout(() => process.exit(), EXIT_LINGER_MS).unref();
    });
}

export function runPoolWarm(name: string): void {
  const log = (m: string) => console.log(`[pool-warm] ${new Date().toISOString()} ${m}`);
  warmPool(name, { log })
    .then((ran) => {
      if (!ran) log(`pool ${name}: another warm-up is running`);
    })
    .catch((err) => {
      log(`pool ${name}: warm-up failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    })
    .finally(() => {
      setTimeout(() => process.exit(), EXIT_LINGER_MS).unref();
    });
}

const [activeDirArg, laneArg] = process.argv.slice(2);
const importedByCompiledCli = activeDirArg === '__runner' || activeDirArg === '__pool-warm';
if (activeDirArg === '--pool-warm') {
  if (laneArg) runPoolWarm(laneArg);
} else if (activeDirArg && !importedByCompiledCli) runRunner(activeDirArg, laneArg);
