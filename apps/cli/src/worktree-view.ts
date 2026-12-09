import * as fs from 'node:fs';
import { dispatchWorktree, readEvidence, readKeptWorktrees } from '@lobstah/core';
import type { Lane } from '@lobstah/core';

export interface WorktreeView {
  worktree?: string;
  worktreeOf?: string;
  worktreeKept?: string;
}

export function worktreeView(id: string, lane: Lane): WorktreeView {
  const ev = readEvidence(id, lane);
  const wt = dispatchWorktree(id, lane);
  const exists = fs.existsSync(wt.path);
  if (!exists && ev.worktree === undefined) return {};
  const kept = exists ? readKeptWorktrees().find((k) => k.id === wt.owner) : undefined;
  return {
    worktree: exists ? wt.path : ev.worktreeReleased ? `released on merge (${ev.worktreeReleased})`
      : ev.worktreeFreed ? `removed when the chore finished (${ev.worktreeFreed})` : '(removed)',
    ...(wt.reused ? { worktreeOf: wt.owner } : {}),
    ...(kept ? { worktreeKept: `${kept.reason} (${kept.pr ?? 'merged PR'})` } : {}),
  };
}
