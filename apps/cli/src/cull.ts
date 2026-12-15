import { inspectRepoCaches, trimRepoCaches } from './repo-caches.js';
import { archiveWorktree } from '@lobstah/core';
import { configuredFolderOverlaps } from '@lobstah/core';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  acquireWorktreeLock,
  archiveRecords,
  releaseWorktreeLock,
  worktreeGitDir,
  dispatchWorktree,
  followUpAncestors,
  formatGB,
  laneDirs,
  listReleases,
  listReports,
  listDecisions,
  readDecisionAnswer,
  removeAnsweredDecision,
  decisionDir,
  listTraps,
  loadConfig,
  lobstahHome,
  parsePrRef,
  prRecordFile,
  readEvidence,
  reviewDispatchIds,
  readPr,
  readPrs,
  removeHelmReport,
  removeRelease,
  removePr,
  reportDir,
  statfsFreeBytes,
  storedDescriptor,
  toonKV,
  toonTable,
  worktreesDir,
  readTrapAnchor,
  inspectTrapWorktree,
  classifyCheckoutChanges,
  cleanupModifiedFiles,
  removeGhostWorktree,
  foldCatches,
  recordRosterRevision,
  planTrapCaches,
  recoverTrapCaches,
  planReviewWaitCaches,
  reviewWaitWorktrees,
  requestsDir,
  requestFilesDir,
  releaseFile,
  decisionsRoot,
  readArchivedDecision,
  readRunAttempt,
  commitsOnNoRemote,
  DEFAULT_RELEASED_REF_DAYS,
  dropReleasedRevision,
  expiredReleasedRevisions,
  finishedChoreRelease,
  finishedPrHeadsForBranch,
  headPublication,
  keepReleasedRevision,
  readReleasedRevisions,
} from '@lobstah/core';
import type { CatchRef, FinishedChoreRelease, FreeBytesReader, Lane } from '@lobstah/core';
import { ackFile, ackItemExists, listAcks, removeAck } from './acks.js';
import { mergedCullProofs, mergedWorktreeUnsafe } from './merged-worktree-safety.js';
import { runServerCull, type ServerCullOptions } from './cull-servers.js';
import { processWorkingDirectories, type ServerRuntime } from './cull-server-inventory.js';
import { outputBytes, rebuildOutputDirs, stripRebuildOutput } from './rebuild-output.js';

export interface CullItem {
  kind: 'done' | 'worktree' | 'state' | 'ack' | 'pr' | 'report' | 'decision' | 'withdrawn' | 'release' | 'released-ref';
  id: string;
  target: string;
  ageDays: number;
  bytes: number;
  ageFrom?: number;
  reviewWait?: boolean;
}

export interface PlanOptions {
  worktrees?: boolean;
  recordRetentionDays?: number;
  measure?: boolean;
  keepOpenPrs?: boolean;
  verdicts?: WorktreeVerdict[];
}

const DAY = 86_400_000;

function walkBytes(target: string): number {
  const stat = fs.lstatSync(target);
  if (stat.isDirectory()) return fs.readdirSync(target).reduce((sum, name) => sum + walkBytes(path.join(target, name)), 0);
  return stat.isFile() ? stat.size : 0;
}

export const sizing = {
  walk(target: string): number {
    return walkBytes(target);
  },
  worktree(target: string, platform: NodeJS.Platform = process.platform): number {
    if (platform !== 'win32') {
      try {
        const out = execFileSync('du', ['-sk', target], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        const kb = Number(out.trim().split(/\s+/)[0]);
        if (Number.isFinite(kb)) return kb * 1024;
      } catch {
      }
    }
    return walkBytes(target);
  },
};

function idsIn(dir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(dir).filter((f) => !f.startsWith('.')).map((f) => f.replace(/\.json$/, '')));
  } catch {
    return new Set();
  }
}

export type WorktreeVerdictReason =
  | 'live-trap'
  | 'active-dispatch'
  | 'open-pr'
  | 'within-retention'
  | 'configured-folder'
  | 'dirty'
  | 'unpushed-work'
  | 'no-upstream'
  | 'unknown-git-state'
  | 'on-remote'
  | 'merged-pr-head'
  | 'finished-dispatch'
  | FinishedChoreRelease;

export interface WorktreeVerdict {
  id: string;
  outcome: 'freed' | 'kept';
  reason: WorktreeVerdictReason;
}

function currentBranch(dir: string): string | undefined {
  try {
    return execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim() || undefined;
  } catch { return undefined; }
}

function publishedHeads(dir: string, heads: readonly string[]): string[] {
  return [...heads.filter((head) => /^[a-f0-9]{40,64}$/i.test(head)), ...finishedPrHeadsForBranch(currentBranch(dir))];
}

function worktreeSafetyReason(dir: string, heads: readonly string[] = []): 'dirty' | 'unpushed' | 'unknown Git state' | undefined {
  try {
    if (cleanupModifiedFiles(dir)) return 'dirty';
    return commitsOnNoRemote(dir, publishedHeads(dir, heads)) === 0 ? undefined : 'unpushed';
  } catch { return 'unknown Git state'; }
}

function orphanWorktreeSafe(dir: string): boolean { return worktreeSafetyReason(dir) === undefined; }

function safetyVerdict(reason: string): WorktreeVerdictReason {
  if (reason.startsWith('dirty')) return 'dirty';
  if (reason === 'unpushed' || reason.startsWith('ahead of PR head')) return 'unpushed-work';
  return 'unknown-git-state';
}

function trapVerdict(dir: string): { reason?: WorktreeVerdictReason; freed: WorktreeVerdictReason } {
  const safety = inspectTrapWorktree(dir);
  const freed = safety.publishedAsFinishedPrHead ? 'merged-pr-head' : 'on-remote';
  if (!safety.reason) return { freed };
  if ((safety.modifiedFiles ?? 0) > 0) return { reason: 'dirty', freed };
  if ((safety.unpushedCommits ?? 0) > 0) return { reason: 'unpushed-work', freed };
  return { reason: safety.reason === 'branch has no upstream' ? 'no-upstream' : 'unknown-git-state', freed };
}

function freedVerdict(dir: string, heads: readonly string[], localOnly: WorktreeVerdictReason): WorktreeVerdictReason {
  try {
    const publication = headPublication(dir, publishedHeads(dir, heads));
    return publication === 'on-remote' ? 'on-remote' : publication === 'finished-pr-head' ? 'merged-pr-head' : localOnly;
  } catch { return localOnly; }
}

function reviewWorktreeUsers(): Map<string, Set<string>> {
  const users = new Map<string, Set<string>>();
  const reviews = reviewDispatchIds();
  for (const id of idsIn(laneDirs('chore').done)) {
    if (!storedDescriptor(id, 'chore')?.readOnly && !reviews.has(id)) continue;
    const owner = dispatchWorktree(id, 'chore').owner;
    if (!users.has(owner)) users.set(owner, new Set());
    users.get(owner)!.add(id);
  }
  return users;
}

export function planCull(olderThanDays: number, now = Date.now(), opts: PlanOptions = {}): CullItem[] {
  const measure = opts.measure ?? true;
  const size = (target: string) => (measure ? sizing.walk(target) : 0);
  const worktreeCutoff = opts.worktrees === false ? -Infinity : now - olderThanDays * DAY;
  const recordDays = opts.recordRetentionDays ?? loadConfig().limits.recordRetentionDays;
  const cutoff = recordDays > 0 ? now - recordDays * DAY : -Infinity;
  const items: CullItem[] = [];
  const live = new Set<string>();
  const doneMtimes = new Map<string, number>();
  const referencedAttachmentState = new Set<string>();

  const retainReferences = (id: string, lane: Lane) => {
    for (const attachment of storedDescriptor(id, lane)?.attachments ?? []) {
      referencedAttachmentState.add(path.dirname(path.dirname(attachment.path)));
    }
  };

  const openPr = opts.keepOpenPrs ? openPrDispatches() : new Set<string>();

  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    for (const id of idsIn(d.queue)) { live.add(id); retainReferences(id, lane); }
    for (const id of idsIn(d.active)) { live.add(id); retainReferences(id, lane); }
    for (const id of idsIn(d.done)) {
      const p = path.join(d.done, id);
      if (openPr.has(id)) { live.add(id); retainReferences(id, lane); continue; }
      const m = fs.statSync(p).mtimeMs;
      doneMtimes.set(id, m);
      if (m >= cutoff) retainReferences(id, lane);
      if (m < cutoff) items.push({ kind: 'done', id, target: p, ageDays: Math.floor((now - m) / DAY), bytes: size(p), ageFrom: m });
    }
  }

  const wtRoot = path.join(lobstahHome(), 'worktrees');
  const trapped = trapWorktreeIds(wtRoot);
  const usage = worktreeUsage(opts.keepOpenPrs ? openPr : undefined);
  const reviews = reviewWorktreeUsers();
  const proofs = mergedCullProofs();
  const fetched = new Map<string, boolean>();
  const keptUsers = new Set<string>();
  const keptPrs = new Set<string>();
  for (const [owner, proof] of proofs) if (fs.existsSync(path.join(wtRoot, owner))) for (const key of proof.keys) keptPrs.add(key);
  const verdicts = opts.verdicts;
  const inFlight = verdicts ? worktreeUsage().live : new Set<string>();
  const decide = (id: string, outcome: WorktreeVerdict['outcome'], reason: () => WorktreeVerdictReason) => {
    verdicts?.push({ id, outcome, reason: reason() });
  };
  const inUseReason = (id: string): WorktreeVerdictReason => {
    if (inFlight.has(id)) return 'active-dispatch';
    return keptUsers.has(id) ? 'unpushed-work' : 'open-pr';
  };
  for (const id of idsIn(wtRoot)) {
    if (trapped.has(id)) { decide(id, 'kept', () => 'live-trap'); continue; }
    if (live.has(id) || usage.live.has(id)) { decide(id, 'kept', () => inUseReason(id)); continue; }
    const newestUserDoneAt = usage.newest.get(id) ?? doneMtimes.get(id);
    const p = path.join(wtRoot, id);
    const from = newestUserDoneAt ?? fs.statSync(p).mtimeMs;
    if (from >= worktreeCutoff) { decide(id, 'kept', () => 'within-retention'); continue; }
    if (configuredFolderOverlaps(p)) { decide(id, 'kept', () => 'configured-folder'); continue; }
    const reviewUsers = reviews.get(id);
    const reviewUnsafe = reviewUsers ? worktreeSafetyReason(p) : undefined;
    if (reviewUsers && reviewUnsafe) {
      for (const user of reviewUsers) { live.add(user); keptUsers.add(user); retainReferences(user, 'chore'); }
      decide(id, 'kept', () => safetyVerdict(reviewUnsafe));
      continue;
    }
    const proof = proofs.get(id);
    const mergedUnsafe = proof ? mergedWorktreeUnsafe(p, proof.heads, proof.trunk, fetched, proof.choreRelease !== undefined) : undefined;
    if (proof && mergedUnsafe) {
      for (const user of proof.users) { live.add(user); keptUsers.add(user); retainReferences(user, 'work'); retainReferences(user, 'chore'); }
      for (const key of proof.keys) keptPrs.add(key);
      decide(id, 'kept', () => safetyVerdict(mergedUnsafe));
      continue;
    }
    let freed: () => WorktreeVerdictReason;
    if (readTrapAnchor(p)?.createdBy === 'soak') {
      const trap = trapVerdict(p);
      if (trap.reason) { decide(id, 'kept', () => trap.reason!); continue; }
      freed = () => trap.freed;
    } else if (newestUserDoneAt === undefined) {
      const orphanUnsafe = worktreeSafetyReason(p);
      if (orphanUnsafe) { decide(id, 'kept', () => safetyVerdict(orphanUnsafe)); continue; }
      freed = () => freedVerdict(p, [], 'on-remote');
    } else {
      freed = () => freedVerdict(p, proof?.heads ?? [], proof?.choreRelease ?? finishedChoreRelease(id, 'chore') ?? 'finished-dispatch');
    }
    decide(id, 'freed', freed);
    items.push({ kind: 'worktree', id, target: p, ageDays: Math.floor((now - from) / DAY), bytes: measure ? sizing.worktree(p) : 0, ageFrom: from });
  }
  const releasedRefDays = loadConfig().cull?.releasedRefDays ?? DEFAULT_RELEASED_REF_DAYS;
  for (const revision of expiredReleasedRevisions(now, releasedRefDays)) {
    const releasedAt = Date.parse(revision.releasedAt) || now;
    items.push({ kind: 'released-ref', id: revision.worktree, target: revision.ref, ageDays: Math.floor((now - releasedAt) / DAY), bytes: 0, ageFrom: releasedAt });
  }
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.kind === 'done' && keptUsers.has(items[i]!.id)) items.splice(i, 1);

  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    const groups = new Map<string, { mtime: number; bytes: number }>();
    for (const f of fs.readdirSync(d.state)) {
      const target = path.join(d.state, f);
      const directory = fs.statSync(target).isDirectory();
      if (directory && !fs.existsSync(path.join(target, 'attachments')) && !fs.existsSync(path.join(target, 'report.json'))) continue;
      const id = directory ? f : f.replace(/\.(status|events|evidence|catch-context|attn|notified|runner\.log|notes|activity)$/, '');
      if (id === f && !directory) continue;
      if (live.has(id) || (doneMtimes.get(id) ?? 0) >= cutoff || referencedAttachmentState.has(path.join(d.state, id))) continue;
      const previous = groups.get(id);
      groups.set(id, {
        mtime: Math.max(previous?.mtime ?? 0, fs.statSync(target).mtimeMs),
        bytes: (previous?.bytes ?? 0) + size(target),
      });
    }
    for (const [id, group] of groups) {
      const ageFrom = doneMtimes.get(id) ?? group.mtime;
      if (ageFrom >= cutoff) continue;
      items.push({ kind: 'state', id, target: path.join(d.state, `${id}.*`), ageDays: Math.floor((now - ageFrom) / DAY), bytes: group.bytes, ageFrom });
    }
  }

  for (const r of readPrs()) {
    if (r.state === 'OPEN' || keptPrs.has(r.key)) continue;
    const seen = Date.parse(r.observedAt) || now;
    if (seen < cutoff) items.push({ kind: 'pr', id: r.key, target: r.key, ageDays: Math.floor((now - seen) / DAY), bytes: size(prRecordFile(r.key)), ageFrom: seen });
  }

  for (const r of listReports()) {
    if (!r.key.startsWith('report:helm:')) continue;
    const filed = Date.parse(r.filedAt) || now;
    const dir = reportDir(r.key)!;
    if (filed < cutoff) items.push({ kind: 'report', id: r.key, target: dir, ageDays: Math.floor((now - filed) / DAY), bytes: size(dir), ageFrom: filed });
  }

  for (const d of listDecisions()) {
    if (readRunAttempt(d.key)?.state === 'running') continue;
    const answer = readDecisionAnswer(d.key);
    if (!answer) continue;
    const at = Date.parse(answer.answeredAt) || now;
    const dir = decisionDir(d.key)!;
    if (at < cutoff) items.push({ kind: 'decision', id: d.key, target: dir, ageDays: Math.floor((now - at) / DAY), bytes: size(dir), ageFrom: at });
  }
  const withdrawn = path.join(decisionsRoot(), '.withdrawn');
  for (const entry of idsIn(withdrawn)) {
    const key = `decision:${entry}`;
    const meta = readArchivedDecision(key);
    if (!meta || meta.run) continue;
    const target = path.join(withdrawn, entry);
    const at = fs.statSync(target).mtimeMs;
    if (at < cutoff) items.push({ kind: 'withdrawn', id: key, target, ageDays: Math.floor((now - at) / DAY), bytes: size(target), ageFrom: at });
  }

  const culling = new Set(items.filter((i) => i.kind === 'done' || i.kind === 'state' || i.kind === 'report').map((i) => i.id));
  for (const a of listAcks()) {
    if (ackItemExists(a.key, culling)) continue;
    const at = Date.parse(a.at) || now;
    if (at >= cutoff) continue;
    items.push({ kind: 'ack', id: a.key, target: a.key, ageDays: Math.floor((now - at) / DAY), bytes: size(ackFile(a.key)), ageFrom: at });
  }
  for (const r of listReleases()) {
    if (ackItemExists(r.key, culling)) continue;
    const at = Date.parse(r.releasedAt) || now;
    if (at >= cutoff) continue;
    items.push({ kind: 'release', id: r.key, target: r.key, ageDays: Math.floor((now - at) / DAY), bytes: 0, ageFrom: at });
  }
  return items;
}

export function openPrDispatches(): Set<string> {
  const open = new Set<string>();
  for (const r of readPrs()) if (r.state === 'OPEN') for (const id of r.dispatches ?? []) open.add(id);
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of idsIn(laneDirs(lane).done)) {
      if (open.has(id)) continue;
      const ev = readEvidence(id, lane);
      const url = ev.pr?.url ?? ev.prUrl;
      const ref = url ? parsePrRef(url) : undefined;
      const record = ref ? readPr(ref.key) : undefined;
      if ((record ? record.state : ev.pr?.state) === 'OPEN') open.add(id);
    }
  }
  return open;
}

export function worktreeUsage(openPr?: Set<string>): { live: Set<string>; newest: Map<string, number> } {
  const live = new Set<string>();
  const newest = new Map<string, number>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    const inFlight = [...idsIn(d.queue), ...idsIn(d.active)];
    for (const id of inFlight) {
      live.add(dispatchWorktree(id, lane).owner);
      for (const up of followUpAncestors(id, lane)) live.add(dispatchWorktree(up).owner);
    }
    for (const id of idsIn(d.done)) {
      const owner = dispatchWorktree(id, lane).owner;
      if (openPr?.has(id)) live.add(owner);
      let m: number;
      try {
        m = fs.statSync(path.join(d.done, id)).mtimeMs;
      } catch {
        continue;
      }
      newest.set(owner, Math.max(newest.get(owner) ?? 0, m));
    }
  }
  return { live, newest };
}

export function trapWorktreeIds(wtRoot: string): Set<string> {
  const ids = new Set<string>();
  const asRegistered = (p: string) => {
    let expanded: string;
    try {
      expanded = fs.realpathSync.native(p);
    } catch {
      expanded = path.resolve(p);
    }
    return process.platform === 'win32' ? expanded.toLowerCase() : expanded;
  };
  const root = asRegistered(wtRoot);
  for (const t of listTraps()) {
    if (typeof t.worktree !== 'string') continue;
    const rel = path.relative(root, asRegistered(t.worktree));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) ids.add(rel.split(path.sep)[0]!);
  }
  return ids;
}

function groupOf(item: CullItem): string {
  if (item.kind === 'ack') return /^(?:work|chore):(.+)$/.exec(item.id)?.[1] ?? item.id;
  return item.id;
}

export function orderCull(items: CullItem[]): CullItem[] {
  const oldest = new Map<string, number>();
  const worktrees = new Set<string>();
  for (const item of items) {
    const g = groupOf(item);
    if (item.kind === 'worktree') worktrees.add(g);
    oldest.set(g, Math.min(oldest.get(g) ?? Infinity, item.ageFrom ?? Infinity));
  }
  const order = [...oldest.entries()].sort((a, b) =>
    Number(worktrees.has(b[0])) - Number(worktrees.has(a[0])) || a[1] - b[1] || a[0].localeCompare(b[0]),
  ).map(([g]) => g);
  const ranks = new Map(order.map((g, i) => [g, i]));
  return [...items].sort((a, b) => ranks.get(groupOf(a))! - ranks.get(groupOf(b))!);
}

export function planPressureCull(now = Date.now()): CullItem[] {
  const proofs = mergedCullProofs();
  const fetched = new Map<string, boolean>();
  const live = new Set<string>();
  const doneMtimes = new Map<string, number>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    for (const id of idsIn(d.queue)) live.add(id);
    for (const id of idsIn(d.active)) live.add(id);
    for (const id of idsIn(d.done)) doneMtimes.set(id, fs.statSync(path.join(d.done, id)).mtimeMs);
  }
  const openPr = openPrDispatches();
  for (const id of openPr) live.add(id);
  const wtRoot = path.join(lobstahHome(), 'worktrees');
  for (const id of trapWorktreeIds(wtRoot)) live.add(id);
  const usage = worktreeUsage(openPr);
  const waiting = new Map(reviewWaitWorktrees().map((item) => [item.owner, item]));
  const reviews = reviewWorktreeUsers();
  for (const id of usage.live) live.add(id);
  for (const owner of waiting.keys()) live.delete(owner);
  const items: CullItem[] = [];
  for (const id of idsIn(wtRoot)) {
    if (live.has(id)) continue;
    const p = path.join(wtRoot, id);
    if (configuredFolderOverlaps(p)) continue;
    const reviewWait = waiting.get(id);
    if (reviewWait && worktreeSafetyReason(p, reviewWait.heads)) continue;
    if (reviews.has(id) && !orphanWorktreeSafe(p)) continue;
    const proof = proofs.get(id);
    if (proof && mergedWorktreeUnsafe(p, proof.heads, proof.trunk, fetched, proof.choreRelease !== undefined)) continue;
    const newestUserDoneAt = usage.newest.get(id) ?? doneMtimes.get(id);
    if (readTrapAnchor(p)?.createdBy === 'soak') {
      if (inspectTrapWorktree(p).reason) continue;
    } else if (newestUserDoneAt === undefined && !orphanWorktreeSafe(p)) continue;
    const from = newestUserDoneAt ?? fs.statSync(p).mtimeMs;
    items.push({ kind: 'worktree', id, target: p, ageDays: Math.floor((now - from) / DAY), bytes: 0, ageFrom: from, ...(reviewWait ? { reviewWait: true } : {}) });
  }
  return items.sort((a, b) => a.ageFrom! - b.ageFrom! || a.id.localeCompare(b.id));
}

export function removeWorktree(id: string, dir: string, reviewWait = false): void {
  if (configuredFolderOverlaps(dir)) throw new Error(`configured working folder is never culled: ${dir}`);
  const anchor = readTrapAnchor(dir);
  if (anchor?.createdBy === 'soak') {
    recordRosterRevision(anchor.trapId, removeGhostWorktree(dir).revision);
    return;
  }
  if (!archiveWorktree(dir, id).saved) return;
  if (reviewWait || reviewWorktreeUsers().has(id) || !worktreeUsage().newest.has(id)) {
    try {
      const waiting = reviewWait ? reviewWaitWorktrees().find((item) => item.owner === id) : undefined;
      if (reviewWait && !waiting) return;
      if (worktreeSafetyReason(dir, waiting?.heads)) return;
      if (!keepReleasedRevision(dir, id)) return;
      const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      execFileSync('git', ['--git-dir', common, 'worktree', 'remove', '--force', dir], { stdio: 'ignore' });
    } catch { }
    return;
  }
  if (!keepReleasedRevision(dir, id)) return;
  for (const lane of ['work', 'chore'] as Lane[]) {
    const descFile = path.join(laneDirs(lane).done, id, 'descriptor.json');
    try {
      const desc = JSON.parse(fs.readFileSync(descFile, 'utf8')) as { repo: string };
      const repo = loadConfig().repos[desc.repo];
      if (repo) {
        execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: repo.path, stdio: 'ignore' });
        return;
      }
    } catch {
    }
  }
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (common) {
      execFileSync('git', ['--git-dir', common, 'worktree', 'remove', '--force', dir], { stdio: 'ignore' });
      return;
    }
  } catch {
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

export function releaseFinishedBranchHolder(dir: string): void {
  const id = path.basename(dir);
  const refuse = (reason: string): never => {
    throw new Error(`branch is held at ${dir} (dispatch ${id}): ${reason} — release that checkout before retrying`);
  };
  const canonical = (target: string): string => {
    const real = fs.existsSync(target) ? fs.realpathSync.native(target) : path.resolve(target);
    return process.platform === 'win32' ? real.toLowerCase() : real;
  };
  if (canonical(path.dirname(dir)) !== canonical(worktreesDir()) || readTrapAnchor(dir) || configuredFolderOverlaps(dir)) {
    refuse('not a dispatch worktree');
  }
  const lockId = `throw-${process.pid}-${id}`;
  const holder = acquireWorktreeLock(dir, lockId, 'work', 'warm');
  if (holder) refuse(`in use by ${holder.id}`);
  try {
    const usage = worktreeUsage();
    if (!usage.newest.has(id) || usage.live.has(id)) refuse('dispatch work is still active or has no finished record');
    if (listTraps().some((trap) => canonical(trap.worktree) === canonical(dir))) refuse('a live trap uses this checkout');
    let modifiedFiles: number;
    let head: string;
    let upstream: string;
    let unpublishedCommits: number;
    try {
      modifiedFiles = cleanupModifiedFiles(dir);
      head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 }).trim();
      upstream = execFileSync('git', ['rev-parse', '@{upstream}'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 }).trim();
      unpublishedCommits = commitsOnNoRemote(dir);
    } catch {
      return refuse('cannot verify a clean checkout at its upstream');
    }
    if (modifiedFiles) refuse('checkout has uncommitted changes');
    if (head !== upstream) refuse('HEAD differs from its upstream');
    if (unpublishedCommits > 0) refuse('HEAD has commits on no remote branch');
    if (!archiveWorktree(dir, id).saved || !keepReleasedRevision(dir, id)) refuse('cannot preserve the checkout');
    try {
      const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      execFileSync('git', ['--git-dir', common, 'worktree', 'remove', '--force', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      refuse('checkout removal failed');
    }
  } finally {
    releaseWorktreeLock(dir, lockId);
  }
}

function culledState(items: CullItem[]): CatchRef[] {
  const lanes = new Map((['work', 'chore'] as Lane[]).map((lane) => [path.resolve(laneDirs(lane).state), lane]));
  return items.flatMap((item) => {
    const lane = item.kind === 'state' ? lanes.get(path.resolve(path.dirname(item.target))) : undefined;
    return lane ? [{ id: item.id, lane }] : [];
  });
}

function archiveCull(items: CullItem[]): void {
  const allTargets: string[] = [];
  const keys = new Set<string>();
  for (const item of items) {
    if (item.kind === 'worktree' || item.kind === 'released-ref') continue;
    let targets = [item.target];
    let key = item.id;
    if (item.kind === 'done' || item.kind === 'state') {
      const lane = (['work', 'chore'] as Lane[]).find((lane) =>
        path.resolve(item.kind === 'done' ? laneDirs(lane).done : laneDirs(lane).state) === path.resolve(path.dirname(item.target)))!;
      key = `${lane}:${item.id}`;
      if (item.kind === 'state') targets = fs.readdirSync(path.dirname(item.target))
        .filter((f) => f === item.id || f.startsWith(`${item.id}.`)).map((f) => path.join(path.dirname(item.target), f));
    } else if (item.kind === 'ack') targets = [ackFile(item.id)];
    else if (item.kind === 'pr') targets = [prRecordFile(item.id)];
    else if (item.kind === 'release') targets = [releaseFile(item.id)];
    else if (item.kind === 'decision') {
      const answer = readDecisionAnswer(item.id);
      if (answer && /^[0-9a-f-]{36}$/.test(answer.request)) targets.push(path.join(requestsDir(), `${answer.request}.json`), requestFilesDir(answer.request));
    }
    keys.add(key);
    allTargets.push(...targets);
  }
  archiveRecords([...keys], allTargets);
}

export function applyCull(items: CullItem[]): CullItem[] {
  const blocked = new Set<string>();
  for (const item of items.filter((i) => i.kind === 'worktree')) {
    if (!fs.existsSync(item.target)) continue;
    const lockId = `cull-${process.pid}-${item.id}`;
    const locked = worktreeGitDir(item.target) !== undefined;
    if (locked && acquireWorktreeLock(item.target, lockId, 'work', 'warm')) { blocked.add(item.id); continue; }
    try {
      const reviewWait = item.reviewWait && reviewWaitWorktrees().some((worktree) => worktree.owner === item.id);
      if (trapWorktreeIds(worktreesDir()).has(item.id) ||
          worktreeUsage(reviewWait ? undefined : openPrDispatches()).live.has(item.id) || (item.reviewWait && !reviewWait)) {
        blocked.add(item.id);
        continue;
      }
      removeWorktree(item.id, item.target, reviewWait);
      if (fs.existsSync(item.target)) blocked.add(item.id);
    } finally {
      if (locked) releaseWorktreeLock(item.target, lockId);
    }
  }
  items = items.filter((i) => !blocked.has(groupOf(i)));
  const protectedIds = new Set(openPrDispatches());
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of [...idsIn(laneDirs(lane).queue), ...idsIn(laneDirs(lane).active)]) {
      protectedIds.add(id);
      for (const ancestor of followUpAncestors(id, lane)) protectedIds.add(ancestor);
    }
  }
  items = items.filter((item) => item.kind === 'worktree' || item.kind === 'released-ref' || !protectedIds.has(groupOf(item)) &&
    !(item.kind === 'pr' && readPr(item.id)?.state === 'OPEN') &&
    !(item.kind === 'decision' && (!readDecisionAnswer(item.id) || readRunAttempt(item.id)?.state === 'running')));
  archiveCull(items);
  foldCatches(culledState(items));
  for (const item of items.filter((i) => i.kind === 'done')) fs.rmSync(item.target, { recursive: true, force: true });
  for (const item of items.filter((i) => i.kind === 'ack')) removeAck(item.target);
  for (const item of items.filter((i) => i.kind === 'pr')) removePr(item.target);
  for (const item of items.filter((i) => i.kind === 'report')) removeHelmReport(item.id);
  for (const item of items.filter((i) => i.kind === 'decision')) removeAnsweredDecision(item.id);
  for (const item of items.filter((i) => i.kind === 'withdrawn')) fs.rmSync(item.target, { recursive: true, force: true });
  for (const item of items.filter((i) => i.kind === 'release')) removeRelease(item.id);
  const releasedRevisions = readReleasedRevisions();
  for (const item of items.filter((i) => i.kind === 'released-ref')) {
    for (const revision of releasedRevisions.filter((r) => r.worktree === item.id && r.ref === item.target)) dropReleasedRevision(revision);
  }
  for (const item of items.filter((i) => i.kind === 'state')) {
    const dir = path.dirname(item.target);
    for (const f of fs.readdirSync(dir)) {
      if (f === item.id || f.startsWith(`${item.id}.`)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    }
  }
  return items;
}

export function keptWorktreeSummary(removing: ReadonlySet<string> = new Set()): string[] {
  const inUse = worktreeUsage().live;
  const open = worktreeUsage(openPrDispatches()).live;
  const trapped = trapWorktreeIds(worktreesDir());
  const groups = new Map<string, { count: number; bytes: number }>();
  for (const id of idsIn(worktreesDir())) {
    if (removing.has(id)) continue;
    const directory = path.join(worktreesDir(), id);
    const reason = trapped.has(id) ? 'kept for live traps' : inUse.has(id) ? 'kept for queued or active dispatches'
      : worktreeSafetyReason(directory) ?? (open.has(id) ? 'kept for open PRs' : 'kept by retention or checkout protection');
    const group = groups.get(reason) ?? { count: 0, bytes: 0 };
    group.count++;
    group.bytes += sizing.worktree(directory);
    groups.set(reason, group);
  }
  return [...groups].map(([reason, group]) => `${group.count} ${reason}, ${formatGB(group.bytes)}`);
}

export interface RebuildOutputItem {
  id: string;
  worktree: string;
  targets: string[];
  bytes: number;
}

function holdsProcess(dir: string, workingDirectories: readonly string[]): boolean {
  let root: string;
  try { root = fs.realpathSync.native(dir); } catch { return true; }
  return workingDirectories.some((directory) => {
    const relative = path.relative(root, directory);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
}

function idleRebuildOutput(id: string, worktree: string, owned: ReadonlySet<string>, workingDirectories: readonly string[]): string[] {
  if (owned.has(id) || configuredFolderOverlaps(worktree) || holdsProcess(worktree, workingDirectories)) return [];
  try { return rebuildOutputDirs(worktree); } catch { return []; }
}

function ownedWorktreeIds(): Set<string> {
  return new Set([...trapWorktreeIds(worktreesDir()), ...worktreeUsage().live]);
}

export function planRebuildOutput(removing: ReadonlySet<string> = new Set(), measure = true, workingDirectories = processWorkingDirectories()): RebuildOutputItem[] {
  if (!workingDirectories) return [];
  const owned = ownedWorktreeIds();
  return [...idsIn(worktreesDir())].flatMap((id) => {
    const worktree = path.join(worktreesDir(), id);
    if (removing.has(id)) return [];
    const targets = idleRebuildOutput(id, worktree, owned, workingDirectories);
    return targets.length ? [{ id, worktree, targets, bytes: measure ? outputBytes(targets) : 0 }] : [];
  });
}

export function applyRebuildOutput(items: readonly RebuildOutputItem[], workingDirectories = processWorkingDirectories()): number {
  if (!workingDirectories) return 0;
  let stripped = 0;
  for (const item of items) {
    const lockId = `rebuild-${process.pid}-${item.id}`;
    const locked = worktreeGitDir(item.worktree) !== undefined;
    if (!locked || acquireWorktreeLock(item.worktree, lockId, 'work', 'warm')) continue;
    try {
      const targets = idleRebuildOutput(item.id, item.worktree, ownedWorktreeIds(), workingDirectories);
      if (!targets.length) continue;
      stripRebuildOutput(item.worktree, targets);
      stripped++;
    } finally {
      releaseWorktreeLock(item.worktree, lockId);
    }
  }
  return stripped;
}

function generatedOnly(item: CullItem): boolean {
  try { return item.kind === 'worktree' && classifyCheckoutChanges(item.target).generated > 0; }
  catch { return false; }
}

export function runCull(days: number, apply: boolean, freeBytes: FreeBytesReader = statfsFreeBytes, now = Date.now()): string {
  const lines: string[] = [];
  const cfg = loadConfig();
  let cacheTrimBytes = 0;
  if (apply) trimRepoCaches(cfg, now, false, (message) => lines.push(message));
  else {
    const usages = inspectRepoCaches(cfg, now);
    for (const repo of new Set(usages.map((usage) => usage.repo))) {
      const caches = usages.filter((usage) => usage.repo === repo);
      const bytes = caches.reduce((total, cache) => total + cache.bytes, 0);
      const trimBytes = caches.filter((cache) => !cache.skipped).reduce((total, cache) => total + cache.trimBytes, 0);
      cacheTrimBytes += trimBytes;
      lines.push(`repo caches: ${repo}, ${bytes} bytes (${formatGB(bytes)}), ${trimBytes} bytes trimmable, ${caches.filter((cache) => cache.skipped).length} skipped`);
      for (const cache of caches) if (cache.error) lines.push(`cache ${repo}: ${cache.error}`);
    }
  }
  if (apply) recoverTrapCaches(loadConfig(), worktreesDir(), freeBytes, (message) => lines.push(message));
  const verdicts: WorktreeVerdict[] = [];
  const plan = planCull(days, now, { measure: !apply, keepOpenPrs: true, recordRetentionDays: loadConfig().limits.recordRetentionDays, ...(apply ? {} : { verdicts }) });
  const removing = new Set(plan.filter((item) => item.kind === 'worktree').map((item) => item.id));
  const rebuildOutput = planRebuildOutput(removing, !apply);
  if (!apply) {
    const generated = plan.filter(generatedOnly);
    if (generated.length > 0) lines.push(`generated-only changes: ${formatGB(generated.reduce((bytes, item) => bytes + item.bytes, 0))} cullable in ${generated.length} worktree(s); their patches are saved before removal`);
    const rebuildBytes = rebuildOutput.reduce((bytes, item) => bytes + item.bytes, 0);
    if (rebuildOutput.length > 0) lines.push(`rebuildable output: ${formatGB(rebuildBytes)} strippable in ${rebuildOutput.length} idle worktree(s)`);
    const caches = planTrapCaches();
    if (caches.length > 0) lines.push(`caches: ${formatGB(caches.reduce((bytes, cache) => bytes + cache.bytes, 0))} clearable in ${caches.length} idle trap(s)`);
    const reviewCaches = planReviewWaitCaches();
    if (reviewCaches.length > 0) lines.push(`review caches: ${formatGB(reviewCaches.reduce((bytes, cache) => bytes + cache.bytes, 0))} clearable in ${reviewCaches.length} checkout(s) waiting for review`);
    lines.push(toonTable('cull', plan.map((i) => ({ kind: i.kind, id: i.id, ageDays: i.ageDays, bytes: i.bytes })), ['kind', 'id', 'ageDays', 'bytes']));
    lines.push(toonTable('worktrees', verdicts.map((v) => ({ id: v.id, outcome: v.outcome, reason: v.reason })), ['id', 'outcome', 'reason']));
    lines.push(...keptWorktreeSummary(new Set(plan.filter((item) => item.kind === 'worktree').map((item) => item.id))));
    const total = plan.reduce((sum, item) => sum + item.bytes, rebuildBytes + cacheTrimBytes);
    lines.push(toonKV({ totalBytes: total, total: formatGB(total) }));
    if (plan.length > 0 || rebuildOutput.length > 0 || cacheTrimBytes > 0) lines.push('dry run — pass --apply to remove');
    return lines.join('\n');
  }
  lines.push(toonTable('cull', plan.map((i) => ({ kind: i.kind, id: i.id, ageDays: i.ageDays })), ['kind', 'id', 'ageDays']));
  if (plan.length === 0 && rebuildOutput.length === 0) return lines.join('\n');
  const read = (): number | undefined => {
    try {
      return freeBytes(worktreesDir());
    } catch {
      return undefined;
    }
  };
  const before = read();
  const applied = applyCull(plan);
  const stripped = applyRebuildOutput(rebuildOutput);
  const after = read();
  const freed = before !== undefined && after !== undefined ? Math.max(0, after - before) : undefined;
  lines.push(`applied: ${applied.length} removed` + (stripped > 0 ? `, rebuildable output stripped from ${stripped} idle worktree(s)` : '') +
    (freed !== undefined ? `, ${formatGB(freed)} freed (free-space change on the worktrees volume)` : ''));
  return lines.join('\n');
}

export async function runCullWithServers(days: number, apply: boolean, options: ServerCullOptions = {}, runtime?: ServerRuntime): Promise<string> {
  const servers = await runServerCull(apply, options, runtime);
  return `${servers}\n${runCull(days, apply)}`;
}
