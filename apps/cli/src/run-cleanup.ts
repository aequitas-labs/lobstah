import { loadConfig, pruneRunHistory, retireFinishedRuns } from '@lobstah/core';

export const RUN_RETIRE_EVERY_MS = 30_000;
export const RUN_PRUNE_EVERY_MS = 3_600_000;

export function createRunCleanup(): (now: number, log: (message: string) => void) => void {
  let retiredAt = 0;
  let prunedAt = 0;
  return (now, log) => {
    if (now - retiredAt >= RUN_RETIRE_EVERY_MS) {
      retiredAt = now;
      const retired = retireFinishedRuns(now);
      if (retired.length) log(`run cleanup: ${retired.length} finished run card(s) left the glass`);
    }
    if (now - prunedAt >= RUN_PRUNE_EVERY_MS) {
      prunedAt = now;
      const { attempts, cards, proposals } = pruneRunHistory(loadConfig().limits.recordRetentionDays, now);
      if (attempts || cards || proposals) log(`run cleanup: archived ${attempts} run(s), ${cards} card(s) and ${proposals} proposal(s)`);
    }
  };
}
