import * as fs from 'node:fs';
import {
  dispatchPrUrls,
  dispatchWorktree,
  laneDirs,
  loadConfig,
  mergeEvidence,
  parsePrRef,
  readEvidence,
  readKeptWorktrees,
  readPr,
  readPrs,
  readStatusLog,
  storedDescriptor,
  worktreePath,
  worktreesDir,
  writeKeptWorktrees,
} from '@lobstah/core';
import type { Evidence, KeptWorktree, Lane } from '@lobstah/core';
import { choreReleaseForUsers, mergedWorktreeUnsafe } from './merged-worktree-safety.js';
import { applyCull, trapWorktreeIds, worktreeUsage } from './cull.js';
import type { CullItem } from './cull.js';

const DAY = 86_400_000;

interface Known {
  id: string;
  lane: Lane;
  bucket: 'queue' | 'active' | 'done';
}

function listIds(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => !f.startsWith('.')).map((f) => f.replace(/\.json$/, ''));
  } catch {
    return [];
  }
}

function allDispatches(): Map<string, Known> {
  const out = new Map<string, Known>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    for (const id of listIds(d.queue)) out.set(id, { id, lane, bucket: 'queue' });
    for (const id of listIds(d.active)) out.set(id, { id, lane, bucket: 'active' });
    for (const id of listIds(d.done)) out.set(id, { id, lane, bucket: 'done' });
  }
  return out;
}

function chainComponents(all: Map<string, Known>): Map<string, Set<string>> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const k of all.values()) {
    if (!parent.has(k.id)) parent.set(k.id, k.id);
    const up = storedDescriptor(k.id, k.lane)?.followUp;
    if (!up) continue;
    if (!parent.has(up)) parent.set(up, up);
    parent.set(find(k.id), find(up));
  }
  const groups = new Map<string, Set<string>>();
  for (const id of parent.keys()) {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, new Set());
    groups.get(r)!.add(id);
  }
  const out = new Map<string, Set<string>>();
  for (const g of groups.values()) for (const id of g) out.set(id, g);
  return out;
}

function finished(k: Known | undefined): boolean {
  if (!k) return true;
  if (k.bucket !== 'done') return false;
  const verb = readStatusLog(k.id, k.lane).at(-1)?.verb;
  return verb === 'done' || verb === 'failed' || verb === undefined;
}

function prUrlOf(ev: Evidence): string | undefined {
  return ev.pr?.url ?? ev.prUrl;
}

interface MergedPr {
  url: string;
  key: string;
  headRef?: string;
  owners: Set<string>;
  heads: string[];
}

function mergedPrs(all: Map<string, Known>): Map<string, MergedPr> {
  const merged = new Map<string, MergedPr>();
  const add = (url: string, key: string, headRef: string | undefined, id: string, heads: string[]) => {
    const m = merged.get(key) ?? { url, key, headRef, owners: new Set<string>(), heads: [] };
    m.heads = [...new Set([...m.heads, ...heads])];
    m.headRef ??= headRef;
    m.owners.add(id);
    merged.set(key, m);
  };
  for (const r of readPrs()) {
    if (r.state !== 'MERGED') continue;
    for (const id of r.dispatches ?? []) if (all.has(id)) add(r.url, r.key, r.headRefName, id, [...(r.observedHeadShas ?? []), r.headSha]);
  }
  for (const k of all.values()) {
    if (k.bucket !== 'done') continue;
    const ev = readEvidence(k.id, k.lane);
    const url = prUrlOf(ev);
    const ref = url ? parsePrRef(url) : undefined;
    if (!ref) continue;
    const record = readPr(ref.key);
    const state = record?.state ?? ev.pr?.state;
    if (state === 'MERGED') add(ref.url, ref.key, record?.headRefName ?? ev.pr?.headRefName, k.id, record ? [...(record.observedHeadShas ?? []), record.headSha] : ev.pr?.headSha ? [ev.pr.headSha] : []);
  }
  return merged;
}

export interface ReleasePlan {
  items: CullItem[];
  users: Map<string, Known[]>;
  kept: KeptWorktree[];
}

export function planMergeRelease(now = Date.now()): ReleasePlan {
  const plan: ReleasePlan = { items: [], users: new Map(), kept: [] };
  if (!loadConfig().limits.releaseOnMerge) return plan;
  const all = allDispatches();
  const merged = mergedPrs(all);
  if (merged.size === 0) return plan;
  const chains = chainComponents(all);
  const trapped = trapWorktreeIds(worktreesDir());
  const usage = worktreeUsage();
  const ownerOf = new Map<string, string>();
  const owner = (id: string) => {
    if (!ownerOf.has(id)) ownerOf.set(id, dispatchWorktree(id, all.get(id)?.lane).owner);
    return ownerOf.get(id)!;
  };

  const candidates = new Map<string, { pr: MergedPr; chain: Set<string> }>();
  const openSibling = (id: string): boolean => {
    const k = all.get(id);
    const urls = k ? dispatchPrUrls(readEvidence(id, k.lane)) : [];
    return urls.length > 1 && urls.some((u) => readPr(parsePrRef(u)!.key)?.state === 'OPEN');
  };
  for (const pr of merged.values()) {
    for (const id of pr.owners) {
      if (openSibling(id)) continue;
      const chain = chains.get(id) ?? new Set([id]);
      const home = owner(id);
      const add = (o: string) => {
        const previous = candidates.get(o);
        if (previous) {
          previous.pr.heads = [...new Set([...previous.pr.heads, ...pr.heads])];
          previous.chain = new Set([...previous.chain, ...chain]);
        } else candidates.set(o, { pr: { ...pr, heads: [...pr.heads] }, chain });
      };
      add(home);
      for (const m of chain) {
        const k = all.get(m);
        if (!k) continue;
        const ev = readEvidence(m, k.lane);
        const url = prUrlOf(ev);
        const samePr = url !== undefined && parsePrRef(url)?.key === pr.key;
        const sameBranch = pr.headRef !== undefined && ev.branch === pr.headRef;
        if (owner(m) === home || samePr || sameBranch) add(owner(m));
      }
    }
  }

  const ordered = [...candidates.entries()]
    .filter(([o]) => fs.existsSync(worktreePath(o)) && !trapped.has(o))
    .map(([o, c]) => ({ o, c, from: usage.newest.get(o) ?? now }))
    .sort((a, b) => a.from - b.from || a.o.localeCompare(b.o));

  const fetched = new Map<string, boolean>();
  for (const { o, c, from } of ordered) {
    const users = [...all.values()].filter((k) => k.id === o || owner(k.id) === o);
    if (usage.live.has(o)) continue;
    if (![...c.chain].every((id) => finished(all.get(id))) || !users.every((k) => finished(k))) continue;
    const dir = worktreePath(o);
    const repoKey = users.map((k) => storedDescriptor(k.id, k.lane)?.repo).find(Boolean);
    const why = mergedWorktreeUnsafe(dir, c.pr.heads, loadConfig().repos[repoKey ?? '']?.trunk ?? 'main', fetched, choreReleaseForUsers(users) !== undefined);
    if (why) {
      plan.kept.push({ id: o, reason: why, pr: c.pr.key, at: new Date(now).toISOString() });
      continue;
    }
    plan.items.push({ kind: 'worktree', id: o, target: dir, ageDays: Math.floor((now - from) / DAY), bytes: 0, ageFrom: from });
    plan.users.set(o, users);
  }
  return plan;
}

export function runMergeRelease(now = Date.now(), log: (line: string) => void = () => {}): { released: string[]; kept: KeptWorktree[] } {
  const plan = planMergeRelease(now);
  const at = new Date(now).toISOString();
  const released: string[] = [];
  for (const item of plan.items) {
    applyCull([item], log);
    if (fs.existsSync(item.target)) continue;
    released.push(item.id);
    for (const k of plan.users.get(item.id) ?? []) mergeEvidence(k.id, k.lane, { worktreeReleased: at });
  }
  const checked = new Set([...plan.kept.map((k) => k.id), ...released]);
  const kept = [...readKeptWorktrees().filter((k) => !checked.has(k.id)), ...plan.kept];
  writeKeptWorktrees(kept);
  return { released, kept: plan.kept };
}
