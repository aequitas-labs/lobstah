import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { exec, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  acquireWorktreeLock,
  activeIds,
  applyHeavyHooks,
  chainWorktree,
  dispatchWorktree,
  laneOf,
  listTraps,
  poolSlotLabel,
  poolSlotOf,
  readSlotClaim,
  writeSlotClaim,
  inspectTrapWorktree,
  releaseWorktreeLock,
  removeLinkedWorktree,
  storedDescriptor,
  worktreeGitDir,
  worktreeHolder,
  worktreePath,
} from '@lobstah/core';
import type { Lane, RepoConfig } from '@lobstah/core';

export { worktreePath };

const run = promisify(execFile);
const shell = promisify(exec);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: process.env });
  return stdout.trim();
}

const REF_LOCK_HELD_OR_REF_MOVED = /cannot lock ref/;
const FETCH_REF_UPDATE_FAILED = /unable to update local ref/;
const LOCK_FILE_HELD_BY_ANOTHER_PROCESS = /Unable to create '[^']*\.lock': File exists/;
const BATCHED_FETCH_REF_MOVED_SINCE_READ_GIT_2_51 = /incorrect old value provided/;
const BATCHED_FETCH_REF_LOCK_HELD_GIT_2_51 = /reference already exists/;
const WINDOWS_LOOSE_OBJECT_HELD_OPEN_BY_PARALLEL_FETCH =
  /unable to write file \S*objects[\\/][0-9a-f]{2}[\\/][0-9a-f]{38,}: Permission denied/;

const LOCK_CONTENTION = [
  REF_LOCK_HELD_OR_REF_MOVED,
  FETCH_REF_UPDATE_FAILED,
  LOCK_FILE_HELD_BY_ANOTHER_PROCESS,
  BATCHED_FETCH_REF_MOVED_SINCE_READ_GIT_2_51,
  BATCHED_FETCH_REF_LOCK_HELD_GIT_2_51,
  WINDOWS_LOOSE_OBJECT_HELD_OPEN_BY_PARALLEL_FETCH,
];

function gitStderr(err: unknown): string {
  const stderr = (err as { stderr?: string }).stderr;
  return (stderr ?? (err instanceof Error ? err.message : String(err))).trim();
}

export function isLockContention(err: unknown): boolean {
  const text = `${(err as { stderr?: string }).stderr ?? ''}\n${err instanceof Error ? err.message : ''}`;
  return LOCK_CONTENTION.some((re) => re.test(text));
}

const ATTEMPTS = 6;
const FIRST_RETRY_DELAY_MS = 100;

function jitteredBackoffMs(attempt: number): number {
  const doubledPerAttempt = FIRST_RETRY_DELAY_MS * 2 ** (attempt - 1);
  const jitterSoRetriesDoNotCollideAgain = 0.5 + Math.random();
  return doubledPerAttempt * jitterSoRetriesDoNotCollideAgain;
}

export async function gitShared(cwd: string, ...args: string[]): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await git(cwd, ...args);
    } catch (err) {
      if (!isLockContention(err)) throw err;
      if (attempt >= ATTEMPTS) {
        throw new Error(`git ${args.join(' ')}: lock contention, ${attempt} attempts\n${gitStderr(err)}`, { cause: err });
      }
      await new Promise((r) => setTimeout(r, jitteredBackoffMs(attempt)));
    }
  }
}

const REPO_LOCK_WAIT_MS = 5 * 60_000;

const repoQueues = new Map<string, Promise<void>>();

interface RepoLock {
  pid: number;
  at: string;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const LOCK_FILE_BEING_DELETED_ON_WINDOWS = new Set(['EPERM', 'EACCES', 'EBUSY']);
const UNREADABLE_LOCK_STALE_AFTER_MS = 5_000;

function takeRepoLock(file: string, mine: string): { state: 'held' | 'retry' | 'wait'; holder?: number } {
  try {
    fs.writeFileSync(file, mine, { flag: 'wx' });
    return { state: 'held' };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    if (code !== 'EEXIST' && !LOCK_FILE_BEING_DELETED_ON_WINDOWS.has(code)) throw err;
  }
  let raw = '';
  let age = 0;
  try {
    raw = fs.readFileSync(file, 'utf8');
    age = Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return { state: 'retry' };
  }
  let holder: RepoLock | undefined;
  try {
    holder = JSON.parse(raw) as RepoLock;
  } catch {
    holder = undefined;
  }
  const holderGone = () => (holder ? !pidAlive(holder.pid) : age > UNREADABLE_LOCK_STALE_AFTER_MS);
  const stale = age > REPO_LOCK_WAIT_MS || holderGone();
  if (stale) {
    try {
      if (fs.readFileSync(file, 'utf8') === raw) fs.rmSync(file, { force: true });
    } catch {
    }
    return { state: 'retry' };
  }
  return { state: 'wait', ...(holder ? { holder: holder.pid } : {}) };
}

function releaseRepoLock(file: string, mine: string): void {
  try {
    if (fs.readFileSync(file, 'utf8') === mine) fs.rmSync(file, { force: true, recursive: true, maxRetries: 5 });
  } catch {
  }
}

async function withRepoLock(common: string, fn: () => Promise<void>): Promise<void> {
  const file = path.join(common, 'lobstah-git.lock');
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString() } satisfies RepoLock);
  const deadline = Date.now() + REPO_LOCK_WAIT_MS;
  let held = false;
  while (Date.now() < deadline) {
    const took = takeRepoLock(file, mine);
    if (took.state === 'held') {
      held = true;
      break;
    }
    if (took.state === 'wait') await new Promise((r) => setTimeout(r, 50 + Math.random() * 50));
  }
  try {
    await fn();
  } finally {
    if (held) releaseRepoLock(file, mine);
  }
}

export function withRepoLockSync<T>(cwd: string, fn: () => T): T {
  let common: string;
  try {
    common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return fn();
  }
  const file = path.join(common, 'lobstah-git.lock');
  const mine = JSON.stringify({ pid: process.pid, at: new Date().toISOString() } satisfies RepoLock);
  const deadline = Date.now() + REPO_LOCK_WAIT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let held = false;
  while (Date.now() < deadline) {
    const took = takeRepoLock(file, mine);
    if (took.state === 'held') {
      held = true;
      break;
    }
    if (took.state === 'wait') {
      if (took.holder === process.pid) break;
      Atomics.wait(pause, 0, 0, 50 + Math.random() * 50);
    }
  }
  try {
    return fn();
  } finally {
    if (held) releaseRepoLock(file, mine);
  }
}

export async function oneAtATime(cwd: string, fn: (common: string) => Promise<void>): Promise<void> {
  const common = await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const key = realpath(common);
  const run = (repoQueues.get(key) ?? Promise.resolve()).then(() => withRepoLock(common, () => fn(common)));
  const tail = run.catch(() => {});
  repoQueues.set(key, tail);
  try {
    await run;
  } finally {
    if (repoQueues.get(key) === tail) repoQueues.delete(key);
  }
}

function fetchStamps(common: string): Record<string, number> {
  try {
    return JSON.parse(fs.readFileSync(path.join(common, 'lobstah-fetch.json'), 'utf8')) as Record<string, number>;
  } catch {
    return {};
  }
}

export async function fetchShared(cwd: string, remote: string, ref: string): Promise<void> {
  const asked = Date.now();
  const key = `${remote} ${ref}`;
  await oneAtATime(cwd, async (common) => {
    if ((fetchStamps(common)[key] ?? -Infinity) >= asked) return;
    const started = Date.now();
    await gitShared(cwd, 'fetch', remote, ref);
    const stamps = { ...fetchStamps(common), [key]: started };
    fs.writeFileSync(path.join(common, 'lobstah-fetch.json'), JSON.stringify(stamps, null, 2));
  });
}

export async function allocate(repo: RepoConfig, id: string, fromRemoteBranch = repo.trunk): Promise<string> {
  const dir = worktreePath(id);
  if (fs.existsSync(dir)) {
    throw new Error(`worktree for ${id} already exists at ${dir} — never allocate a second`);
  }
  if (!fs.existsSync(repo.path)) {
    if (!repo.origin) throw new Error(`repo path ${repo.path} missing and no origin configured`);
    await run('git', ['clone', repo.origin, repo.path], { env: process.env });
  }
  await fetchShared(repo.path, 'origin', fromRemoteBranch);
  await oneAtATime(repo.path, async () => {
    await gitShared(repo.path, 'worktree', 'add', '--no-track', dir, '-b', `lobstah/${id}`, `origin/${fromRemoteBranch}`);
  });
  await runSetup(repo, dir);
  return dir;
}

export interface RestoredWorktree {
  dir: string;
  branch: string;
  createdBranch: boolean;
  upstream?: string;
  rewrittenRevision?: { recorded: string; current: string };
  heldBranch?: { branch: string; holder: string; reason: string };
}

export interface RestoreWorktreeOptions {
  branch: string;
  ref: string;
  releaseBranchHolder?: (dir: string) => void;
  fallbackBranch?: string;
}

async function branchHolderDir(repoPath: string, branchRef: string): Promise<string | undefined> {
  const worktrees = await git(repoPath, 'worktree', 'list', '--porcelain', '-z');
  const holder = worktrees.split('\0\0').find((record) => record.split('\0').includes(`branch ${branchRef}`));
  return holder?.split('\0').find((field) => field.startsWith('worktree '))?.slice('worktree '.length);
}

async function liveBranchHolderDir(repoPath: string, branchRef: string): Promise<string | undefined> {
  const holderDir = await branchHolderDir(repoPath, branchRef);
  if (!holderDir || fs.existsSync(holderDir)) return holderDir;
  await git(repoPath, 'worktree', 'prune');
  return branchHolderDir(repoPath, branchRef);
}

async function addOnFallbackBranch(repoPath: string, dir: string, fallback: string, commit: string, held: Error): Promise<{ createdBranch: boolean }> {
  const fallbackRef = `refs/heads/${fallback}`;
  const tip = await tryGit(repoPath, 'rev-parse', '--verify', '-q', `${fallbackRef}^{commit}`);
  if (!tip.ok) {
    await gitShared(repoPath, 'worktree', 'add', '--no-track', '-b', fallback, dir, commit);
    return { createdBranch: true };
  }
  if (await liveBranchHolderDir(repoPath, fallbackRef)) throw held;
  if ((await tryGit(repoPath, 'merge-base', '--is-ancestor', commit, tip.out)).ok) {
    await gitShared(repoPath, 'worktree', 'add', dir, fallback);
  } else if ((await tryGit(repoPath, 'merge-base', '--is-ancestor', tip.out, commit)).ok) {
    await gitShared(repoPath, 'worktree', 'add', '-B', fallback, dir, commit);
  } else {
    throw held;
  }
  return { createdBranch: false };
}

async function branchContainsPatches(cwd: string, branch: string, recorded: string): Promise<boolean> {
  const merges = await git(cwd, 'rev-list', '--merges', `${branch}..${recorded}`);
  if (merges) return false;
  const patches = (await git(cwd, 'cherry', branch, recorded)).split('\n').filter(Boolean);
  return patches.length > 0 && patches.every((patch) => patch.startsWith('- '));
}

export async function restoreWorktree(repo: RepoConfig, dir: string, opts: RestoreWorktreeOptions): Promise<RestoredWorktree> {
  if (fs.existsSync(dir)) throw new Error(`${dir} already exists — a restore never writes over a checkout`);
  let createdBranch = false;
  let branch = opts.branch;
  let rewrittenRevision: RestoredWorktree['rewrittenRevision'];
  let heldBranch: RestoredWorktree['heldBranch'];
  await oneAtATime(repo.path, async () => {
    const commit = await git(repo.path, 'rev-parse', '--verify', '-q', `${opts.ref}^{commit}`);
    const branchRef = `refs/heads/${opts.branch}`;
    const local = await tryGit(repo.path, 'rev-parse', '--verify', '-q', `${branchRef}^{commit}`);
    if (local.ok) {
      const contains = await tryGit(repo.path, 'merge-base', '--is-ancestor', commit, local.out);
      if (!contains.ok) {
        if (!(await branchContainsPatches(repo.path, local.out, commit))) {
          throw new Error(`branch ${opts.branch} at ${local.out} no longer contains the trap's revision ${commit} or its patches — inspect both revisions before retrying`);
        }
        rewrittenRevision = { recorded: commit, current: local.out };
      }
      const holderDir = await liveBranchHolderDir(repo.path, branchRef);
      if (holderDir) {
        try {
          if (!opts.releaseBranchHolder) throw new Error(`branch ${opts.branch} is held at ${holderDir} (dispatch ${path.basename(holderDir)}) — release that checkout before retrying`);
          opts.releaseBranchHolder(holderDir);
        } catch (err) {
          const held = err instanceof Error ? err : new Error(String(err));
          if (!opts.fallbackBranch || opts.fallbackBranch === opts.branch) throw held;
          ({ createdBranch } = await addOnFallbackBranch(repo.path, dir, opts.fallbackBranch, commit, held));
          branch = opts.fallbackBranch;
          rewrittenRevision = undefined;
          heldBranch = { branch: opts.branch, holder: holderDir, reason: held.message };
          return;
        }
      }
      await gitShared(repo.path, 'worktree', 'add', dir, opts.branch);
      if (rewrittenRevision) await git(repo.path, 'update-ref', opts.ref, local.out, commit);
    } else {
      await gitShared(repo.path, 'worktree', 'add', '--no-track', '-b', opts.branch, dir, commit);
      createdBranch = true;
    }
  });
  let upstream: string | undefined;
  if ((await tryGit(dir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}')).ok === false) {
    const remote = await tryGit(repo.path, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`);
    if (remote.ok && (await tryGit(dir, 'branch', '--set-upstream-to', `origin/${branch}`)).ok) upstream = `origin/${branch}`;
  }
  await runSetup(repo, dir);
  return {
    dir, branch, createdBranch,
    ...(upstream ? { upstream } : {}),
    ...(rewrittenRevision ? { rewrittenRevision } : {}),
    ...(heldBranch ? { heldBranch } : {}),
  };
}

export async function recoverWorktree(repo: RepoConfig, id: string): Promise<string> {
  const dir = worktreePath(id);
  try {
    if (fs.statSync(path.join(dir, '.git')).isFile()) {
      const branch = await git(dir, 'symbolic-ref', '--quiet', 'HEAD');
      const root = await git(dir, 'rev-parse', '--show-toplevel');
      const common = await git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
      const mine = await git(repo.path, 'rev-parse', '--path-format=absolute', '--git-common-dir');
      if (branch === `refs/heads/lobstah/${id}` && realpath(root) === realpath(dir) && realpath(common) === realpath(mine)) return dir;
    }
  } catch { }
  throw new Error(
    `unrecorded worktree at ${dir} for ${id} — ownership not proven (expected lobstah/${id} in ${repo.path}); ` +
    'inspect and preserve it, then relocate the conflicting checkout before retrying',
  );
}

const NO_PERSON_AT_THE_TERMINAL_SO_NEVER_PROMPT = { CI: 'true', npm_config_confirm_modules_purge: 'false' };

export function setupEnv(repo: RepoConfig): NodeJS.ProcessEnv {
  return { ...process.env, ...NO_PERSON_AT_THE_TERMINAL_SO_NEVER_PROMPT, ...(repo.env ?? {}) };
}

export class SetupCommandError extends Error {
  constructor(
    readonly command: string,
    readonly exitCode: number | undefined,
    readonly outputTail: string,
  ) {
    super(`setup command \`${command}\` failed${exitCode !== undefined ? ` (exit ${exitCode})` : ''}${outputTail ? `: ${outputTail}` : ''}`);
    this.name = 'SetupCommandError';
  }
}

function outputTail(stdout: string, stderr: string): string {
  const last = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3);
  const tail = [...last(stdout), ...last(stderr)].join(' / ');
  return tail.length > 600 ? `…${tail.slice(-600)}` : tail;
}

export async function runSetup(repo: RepoConfig, dir: string): Promise<void> {
  applyHeavyHooks(dir);
  for (const cmd of repo.setup ?? []) {
    const child = shell(cmd, { cwd: dir, env: setupEnv(repo) });
    child.child.stdin?.end();
    try {
      await child;
    } catch (err) {
      const e = err as { code?: unknown; stdout?: string; stderr?: string };
      throw new SetupCommandError(cmd, typeof e.code === 'number' ? e.code : undefined, outputTail(e.stdout ?? '', e.stderr ?? ''));
    }
  }
  recordSetup(repo, dir);
}

export const LOCKFILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'go.sum',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'Gemfile.lock',
  'composer.lock',
  'Package.resolved',
];

export function setupHash(repo: RepoConfig, dir: string): string {
  const h = createHash('sha256');
  h.update(JSON.stringify(repo.setup ?? []));
  for (const name of LOCKFILES) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    h.update(`\0${name}\0`);
    h.update(fs.readFileSync(file));
  }
  return h.digest('hex');
}

function setupRecordFile(dir: string): string | undefined {
  const gitDir = worktreeGitDir(dir);
  return gitDir ? path.join(gitDir, 'lobstah-setup.json') : undefined;
}

function recordSetup(repo: RepoConfig, dir: string): void {
  const file = setupRecordFile(dir);
  if (file) fs.writeFileSync(file, JSON.stringify({ hash: setupHash(repo, dir), at: new Date().toISOString() }, null, 2));
}

function recordedSetupHash(dir: string): string | undefined {
  const file = setupRecordFile(dir);
  try {
    return file ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { hash?: string }).hash : undefined;
  } catch {
    return undefined;
  }
}

export type WorktreeChoice =
  | {
      reuse: true;
      path: string;
      owner: string;
      from: string;
    }
  | { reuse: false; reason: string };

export interface ChooseInput {
  id: string;
  lane: Lane;
  repoKey: string;
  repo: RepoConfig;
  followUp: string;
}

const short = (s: string) => s.slice(0, 8);

function poolReused(slot: { pool: string; slot: number }, by: string | undefined): string {
  const label = poolSlotLabel(slot.pool, slot.slot);
  return by ? `origin pool worktree ${label} was reused by ${short(by)}` : `origin pool worktree ${label} cannot be traced to it`;
}

function realpath(p: string): string {
  let r: string;
  try {
    r = fs.realpathSync.native(p);
  } catch {
    r = path.resolve(p);
  }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function norm(p: string): string {
  return p
    .replace(/^"(.*)"$/, '$1')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

export function onlyScratch(porcelain: string, scratch: string[] | undefined): boolean {
  const lines = porcelain.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return true;
  const roots = (scratch ?? []).map(norm).filter(Boolean);
  if (roots.length === 0) return false;
  return lines.every((line) => {
    if (!line.startsWith('?? ')) return false;
    const p = norm(line.slice(3));
    return roots.some((r) => p === r || p.startsWith(`${r}/`));
  });
}

export async function chooseWorktree(input: ChooseInput): Promise<WorktreeChoice> {
  const { id, lane, repoKey, repo, followUp } = input;
  const found = chainWorktree(followUp);
  if (!found) return { reuse: false, reason: 'origin worktree is gone' };
  const ownerRepo = storedDescriptor(found.owner, laneOf(found.owner) ?? lane)?.repo ?? storedDescriptor(found.from, laneOf(found.from) ?? lane)?.repo;
  if (ownerRepo !== undefined && ownerRepo !== repoKey) {
    return { reuse: false, reason: `origin worktree belongs to repo ${ownerRepo}` };
  }
  try {
    const common = await git(found.path, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const mine = await git(repo.path, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (realpath(common) !== realpath(mine)) return { reuse: false, reason: 'origin worktree belongs to another repo' };
  } catch {
    return { reuse: false, reason: 'origin worktree is not a readable git checkout' };
  }
  const slot = poolSlotOf(found.path);
  if (slot) {
    const claim = readSlotClaim(slot.pool, slot.slot);
    const chainStillHoldsPoolSlot = claim?.id === found.from || claim?.id === id;
    if (!chainStillHoldsPoolSlot) return { reuse: false, reason: poolReused(slot, claim?.id) };
  }
  const here = realpath(found.path);
  for (const trap of listTraps()) {
    if (typeof trap.worktree !== 'string') continue;
    const rel = path.relative(here, realpath(trap.worktree));
    const trapAnchoredInsideOriginWorktree = !rel.startsWith('..') && !path.isAbsolute(rel);
    if (trapAnchoredInsideOriginWorktree) return { reuse: false, reason: 'origin worktree is a trap’s' };
  }
  for (const l of ['work', 'chore'] as Lane[]) {
    for (const other of activeIds(l)) {
      if (other === id) continue;
      if (realpath(dispatchWorktree(other, l).path) === here) {
        return { reuse: false, reason: `origin worktree is in use by ${short(other)}` };
      }
    }
  }
  const holder = worktreeHolder(found.path);
  if (holder && holder.id !== id) return { reuse: false, reason: `origin worktree is in use by ${short(holder.id)}` };
  let porcelain: string;
  try {
    porcelain = await git(found.path, 'status', '--porcelain');
  } catch {
    return { reuse: false, reason: 'origin worktree is not a readable git checkout' };
  }
  if (!onlyScratch(porcelain, repo.scratch)) {
    return { reuse: false, reason: 'origin worktree has uncommitted changes; allocated a fresh one' };
  }
  const held = acquireWorktreeLock(found.path, id, lane);
  if (held) return { reuse: false, reason: `origin worktree is in use by ${short(held.id)}` };
  if (slot) {
    const claim = readSlotClaim(slot.pool, slot.slot);
    const poolDispatchClaimedItWhileWeLocked = claim?.id !== found.from && claim?.id !== id;
    if (poolDispatchClaimedItWhileWeLocked) {
      releaseWorktreeLock(found.path, id);
      return { reuse: false, reason: poolReused(slot, claim?.id) };
    }
    writeSlotClaim(slot.pool, slot.slot, { id, lane, at: new Date().toISOString() });
  }
  return { reuse: true, path: found.path, owner: found.owner, from: found.from };
}

export async function prepareReuse(repo: RepoConfig, dir: string): Promise<{ setupRan: boolean }> {
  applyHeavyHooks(dir);
  await fetchShared(dir, 'origin', repo.trunk);
  if (!(repo.setup?.length)) return { setupRan: false };
  if (recordedSetupHash(dir) === setupHash(repo, dir)) return { setupRan: false };
  await runSetup(repo, dir);
  return { setupRan: true };
}

export async function collectEvidence(repo: RepoConfig, dir: string): Promise<{ branch: string; commits: string[] }> {
  const branch = await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  const log = await git(dir, 'log', '--oneline', `origin/${repo.trunk}..HEAD`);
  return { branch, commits: log ? log.split('\n') : [] };
}

export async function remove(repo: RepoConfig, id: string): Promise<void> {
  const dir = worktreePath(id);
  if (!fs.existsSync(dir)) return;
  await git(repo.path, 'worktree', 'remove', '--force', dir);
}

export async function tryGit(cwd: string, ...args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  try {
    const { stdout, stderr } = await run('git', args, { cwd, env: process.env });
    return { ok: true, out: stdout.trimEnd(), err: stderr.trim() };
  } catch (e) {
    return { ok: false, out: ((e as { stdout?: string }).stdout ?? '').trim(), err: gitStderr(e) };
  }
}

export async function discard(repo: RepoConfig, dir: string, branch: string): Promise<void> {
  await tryGit(repo.path, 'worktree', 'remove', '--force', dir);
  fs.rmSync(dir, { recursive: true, force: true });
  await tryGit(repo.path, 'worktree', 'prune');
  await tryGit(repo.path, 'branch', '-D', branch);
}

export type SafeRemoval =
  | {
      removed: true;
      primary: string;
      deletedBranches: string[];
      keptBranches: Array<{ branch: string; reason: string }>;
    }
  | { removed: false; reason: string; primary?: string };

async function uniqueCommits(cwd: string, ref: string, exclude?: string): Promise<number | undefined> {
  const res = exclude
    ? await tryGit(cwd, 'rev-list', '--count', ref, '--not', exclude)
    : await tryGit(cwd, 'rev-list', '--count', ref, '--not', '--remotes');
  return res.ok ? Number(res.out) : undefined;
}

export async function removeIfSafe(dir: string, opts: { ignore?: string[]; branches?: string[]; force?: boolean } = {}): Promise<SafeRemoval> {
  if (!fs.existsSync(dir)) return { removed: false, reason: 'the worktree is already gone' };
  const common = await tryGit(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!common.ok || !common.out) return { removed: false, reason: 'not a readable git checkout' };
  const commonDir = path.resolve(common.out);
  const primary = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : commonDir;
  const ignore = new Set((opts.ignore ?? []).map((p) => p.replace(/\\/g, '/')));

  const status = await tryGit(dir, 'status', '--porcelain', '--untracked-files=all');
  if (!status.ok) return { removed: false, reason: `git status failed: ${status.err}`, primary };
  const lines = status.out.split('\n').filter((l) => l.trim() !== '');
  const untracked = lines.filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).replace(/^"(.*)"$/, '$1'));
  const changed = lines.filter((l) => !l.startsWith('?? '));
  const strayUntracked = untracked.filter((p) => !ignore.has(p));
  const list = (paths: string[]) => paths.slice(0, 3).join(', ') + (paths.length > 3 ? `, and ${paths.length - 3} more` : '');
  if (!opts.force && changed.length > 0) {
    const paths = changed.map((l) => l.slice(3));
    return { removed: false, reason: `uncommitted changes in ${changed.length} file(s): ${list(paths)}`, primary };
  }
  if (!opts.force && strayUntracked.length > 0) {
    return { removed: false, reason: `${strayUntracked.length} untracked file(s) that are not ignored: ${list(strayUntracked)}`, primary };
  }
  const unpushed = await uniqueCommits(dir, 'HEAD');
  if (!opts.force && unpushed === undefined) return { removed: false, reason: 'cannot tell which commits are on a remote', primary };
  if (!opts.force && unpushed! > 0) return { removed: false, reason: `${unpushed} commit(s) on no remote branch`, primary };
  if (!opts.force) {
    const safety = inspectTrapWorktree(dir);
    if (safety.reason) return { removed: false, reason: safety.reason, primary };
  }

  const head = await tryGit(dir, 'symbolic-ref', '--short', '-q', 'HEAD');
  const branches = [...new Set([...(head.ok && head.out ? [head.out] : []), ...(opts.branches ?? [])])];

  const ownFilesSetAsideUntilRemoved = new Map<string, Buffer>();
  for (const rel of ignore) {
    const file = path.join(dir, rel);
    try {
      ownFilesSetAsideUntilRemoved.set(file, fs.readFileSync(file));
      fs.rmSync(file, { force: true });
    } catch {
    }
  }
  const real = (p: string) => {
    try {
      const r = fs.realpathSync.native(p);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    } catch {
      return path.resolve(p);
    }
  };
  const cwdRelativeToWorktree = path.relative(real(dir), real(process.cwd()));
  const processStandsInsideWorktree = cwdRelativeToWorktree === ''
    || (!cwdRelativeToWorktree.startsWith('..') && !path.isAbsolute(cwdRelativeToWorktree));
  if (processStandsInsideWorktree) process.chdir(primary);
  const removal = removeLinkedWorktree(dir, path.basename(dir));
  if (!removal.removed) {
    if (fs.existsSync(dir)) for (const [file, content] of ownFilesSetAsideUntilRemoved) fs.writeFileSync(file, content);
    return { removed: false, reason: removal.reason, primary };
  }

  const deletedBranches: string[] = [];
  const keptBranches: Array<{ branch: string; reason: string }> = [];
  for (const branch of branches) {
    const exists = await tryGit(primary, '--git-dir', commonDir, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`);
    if (!exists.ok) continue;
    const upstream = await tryGit(primary, '--git-dir', commonDir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`);
    const unique = await uniqueCommits(primary, `refs/heads/${branch}`, upstream.ok && upstream.out ? upstream.out : undefined);
    if (unique === undefined) {
      keptBranches.push({ branch, reason: 'cannot tell which commits are unique' });
    } else if (unique > 0) {
      keptBranches.push({ branch, reason: `${unique} commit(s) not on ${upstream.ok && upstream.out ? upstream.out : 'any remote branch'}` });
    } else {
      const del = await tryGit(primary, '--git-dir', commonDir, 'branch', '-D', branch);
      if (del.ok) deletedBranches.push(branch);
      else keptBranches.push({ branch, reason: del.err });
    }
  }
  return { removed: true, primary, deletedBranches, keptBranches };
}

export * from './pool.js';
export {
  releaseChoreWorktree, releaseAwaitingChoreWorktrees, markChoreWorktreeForRelease, choreWorktreesAwaitingRelease, otherProcessWorkingDirectories,
} from './chore-worktree.js';
export type { ChoreWorktreeRelease, WorkingDirectoryLister } from './chore-worktree.js';
