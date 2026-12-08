import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { RepoConfig } from '@lobstah/core';
import { observeSessionWorker, trapBySession, helmOf, settlePermissionCards } from '@lobstah/core';
import { detectHarness } from './harness-detect.js';
import { recordHookRun } from './hook-runs.js';

function git(dir: string, ...args: string[]): string | undefined {
  const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : undefined;
}

export function canon(p: string): string {
  try {
    const real = path.resolve(fs.realpathSync.native(p));
    return process.platform === 'win32' ? real.toLowerCase() : real;
  } catch {
    return path.resolve(p);
  }
}

export interface SoakSite {
  worktree: string;
  primary: boolean;
  repoKey?: string;
}

export function inspectSoakSite(cwd: string, repos: Record<string, RepoConfig>): SoakSite | undefined {
  const [top, gitDir, commonDir] = git(cwd, 'rev-parse', '--show-toplevel', '--absolute-git-dir', '--path-format=absolute', '--git-common-dir')?.split(/\r?\n/) ?? [];
  if (!top || !gitDir || !commonDir) return undefined;
  const primary = canon(gitDir) === canon(commonDir);
  const primaryRoot = canon(path.dirname(commonDir));
  const repoKey = Object.entries(repos).find(([, r]) => canon(r.path) === primaryRoot)?.[0];
  return { worktree: canon(top), primary, repoKey };
}

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  stop_hook_active?: boolean;
  model?: unknown;
  permission_mode?: unknown;
  prompt?: unknown;
}

export function readHookStdin(): HookInput | undefined {
  if (process.stdin.isTTY) return undefined;
  try {
    const raw = fs.readFileSync(0, 'utf8');
    if (!raw.trim()) return undefined;
    const parsed = JSON.parse(raw) as HookInput;
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    settlePermissionCards(parsed);
    const prior = parsed.session_id ? trapBySession(parsed.session_id)?.harness ?? helmOf(parsed.session_id)?.harness : undefined;
    const harness = detectHarness({ flag: prior, sessionId: parsed.session_id }).harness;
    recordHookRun(parsed.hook_event_name, harness);
    observeSessionWorker(parsed, harness);
    return parsed;
  } catch {
    return undefined;
  }
}
