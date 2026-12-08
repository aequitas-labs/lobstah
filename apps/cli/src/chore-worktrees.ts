import { choreWorktreesAwaitingRelease, markChoreWorktreeForRelease, releaseAwaitingChoreWorktrees } from '@lobstah/worktree';
import type { WorkingDirectoryLister } from '@lobstah/worktree';
import type { ChoreWorktreeHooks } from '@lobstah/supervisor';

export function createChoreWorktreeHooks(workingDirectories?: WorkingDirectoryLister): ChoreWorktreeHooks & { settled(): Promise<void> } {
  let pass: Promise<void> | undefined;
  const retry = (log: (m: string) => void) => {
    if (pass || choreWorktreesAwaitingRelease().length === 0) return;
    pass = releaseAwaitingChoreWorktrees(log, workingDirectories)
      .catch((error: unknown) => log(`chore worktrees: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => { pass = undefined; });
  };
  return {
    finished(id, log) {
      markChoreWorktreeForRelease(id);
      retry(log);
    },
    retry,
    settled: async () => { await pass; },
  };
}
