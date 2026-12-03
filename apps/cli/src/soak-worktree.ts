import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  GB,
  loadConfig,
  recoverTrapCaches,
  formatGB,
  newTrapId,
  statfsFreeBytes,
  worktreePath,
  worktreesDir,
  writeTrapAnchor,
  type FreeBytesReader,
  type RepoConfig,
} from '@lobstah/core';
import { allocate, discard } from '@lobstah/worktree';

export interface SoakWorktree {
  dir: string;
  trapId: string;
  branch: string;
}

function branchExists(repo: RepoConfig, branch: string): boolean {
  return spawnSync('git', ['-C', repo.path, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { stdio: 'ignore' }).status === 0;
}

export async function createSoakWorktree(opts: {
  repoKey: string;
  repo: RepoConfig;
  sessionId: string;
  minFreeGB: number;
  freeBytes?: FreeBytesReader;
  trapId?: string;
}): Promise<SoakWorktree> {
  recoverTrapCaches(loadConfig(), worktreesDir(), opts.freeBytes ?? statfsFreeBytes);
  const need = opts.minFreeGB * GB;
  if (need > 0) {
    let free: number | undefined;
    try {
      free = (opts.freeBytes ?? statfsFreeBytes)(worktreesDir());
    } catch {
      free = undefined;
    }
    if (free !== undefined && free < need) {
      throw new Error(
        `could not create a worktree for repo ${opts.repoKey}: ${formatGB(free)} free on ${worktreesDir()}, ` +
          `needs ${formatGB(need)} ([limits].minFreeGB)`,
      );
    }
  }
  const taken = (id: string): boolean => branchExists(opts.repo, `lobstah/soak-${id}`) || fs.existsSync(worktreePath(`soak-${id}`));
  let trapId = opts.trapId ?? newTrapId();
  if (opts.trapId !== undefined && taken(trapId)) {
    throw new Error(`could not create a worktree for repo ${opts.repoKey}: soak-${trapId} or its branch already exists`);
  }
  while (taken(trapId)) trapId = newTrapId();
  const id = `soak-${trapId}`;
  const branch = `lobstah/${id}`;
  try {
    const dir = await allocate(opts.repo, id);
    writeTrapAnchor(dir, { trapId, createdBy: 'soak', sessionId: opts.sessionId, repo: opts.repoKey, branch });
    return { dir, trapId, branch };
  } catch (err) {
    await discard(opts.repo, worktreePath(id), branch);
    const detail = (err as { stderr?: string }).stderr?.trim() || (err instanceof Error ? err.message : String(err));
    throw new Error(`could not create a worktree for repo ${opts.repoKey}: ${detail}`, { cause: err });
  }
}

export async function discardSoakWorktree(repo: RepoConfig, made: SoakWorktree): Promise<void> {
  await discard(repo, made.dir, made.branch);
}
