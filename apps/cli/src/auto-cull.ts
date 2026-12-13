import type { DaemonCuller } from '@lobstah/supervisor';
import { applyCull, orderCull, planCull, planPressureCull } from './cull.js';
import { runMergeRelease } from './release.js';
import { emptyWorktreeTrash, loadConfig } from '@lobstah/core';

export const cliCuller: DaemonCuller = {
  retention(days, now, log) {
    const plan = planCull(days, now, { measure: false, keepOpenPrs: true, worktrees: days > 0, recordRetentionDays: loadConfig().limits.recordRetentionDays });
    const items = orderCull(plan);
    if (items.length === 0) return 0;
    const applied = applyCull(items, log);
    const ids = new Set(applied.filter((i) => i.kind === 'done' || i.kind === 'worktree' || i.kind === 'state').map((i) => i.id));
    return ids.size;
  },
  release(now, log) {
    const { released, kept } = runMergeRelease(now, log);
    for (const k of kept) log(`release on merge: kept worktree ${k.id} (${k.reason})`);
    return released;
  },
  pressure(enough, now, log) {
    let removed = 0;
    for (const item of planPressureCull(now)) {
      if (enough()) break;
      if (applyCull([item], log).length === 0) continue;
      emptyWorktreeTrash();
      removed++;
      log(`free-space cull: removed worktree ${item.id} (${item.ageDays}d old)`);
    }
    return removed;
  },
};
