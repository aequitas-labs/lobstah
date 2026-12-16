import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { cutPrTitle, parsePrRef, prBadge, prStandingKinds } from './pr.js';
import type { PrEvidence } from './pr.js';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import { listNotices, postNotice, removeNotice, rewriteNotice } from './notices.js';
import { readPrs, withPrLock } from './prs.js';
import { storedDescriptor } from './queue.js';
import { prStackSnapshotCurrent } from './pr-poll.js';

export interface PrStack {
  id: string;
  repo: string;
  members: PrEvidence[];
  ready: number;
  allReady: boolean;
  title?: string;
  text: string;
  state: string;
  legacy?: boolean;
}

export function stackReadyEnabled(cfg: Pick<Config, 'attentionKinds'>): boolean {
  return cfg.attentionKinds.includes('pr:ready') || cfg.attentionKinds.includes('stack-ready');
}

type StackMember = Pick<PrEvidence, 'url' | 'title' | 'state'> & { dispatches?: readonly string[] };

const STACK_TITLE_MAX = 60;

function briefName(brief: string): string | undefined {
  const first = brief.split(/\r?\n/).find((line) => line.trim());
  return first ? /^#\s+(.+?)\s*#*\s*$/.exec(first)?.[1] : undefined;
}

function followUpChain(id: string): Array<{ id: string; brief: string }> {
  const chain: Array<{ id: string; brief: string }> = [];
  const seen = new Set<string>();
  for (let at: string | undefined = id; at && !seen.has(at); ) {
    seen.add(at);
    const descriptor = storedDescriptor(at, 'work');
    if (!descriptor) break;
    chain.push({ id: at, brief: descriptor.brief });
    at = descriptor.followUp;
  }
  return chain;
}

function dispatchStackName(members: readonly StackMember[], all: readonly StackMember[]): string | undefined {
  const chains = new Map<string, Array<{ id: string; brief: string }>>();
  const chainOf = (p: StackMember): Array<{ id: string; brief: string }> => {
    const first = p.dispatches?.[0];
    if (!first) return [];
    const known = chains.get(first);
    if (known) return known;
    const chain = followUpChain(first);
    chains.set(first, chain);
    return chain;
  };
  const rootOf = (p: StackMember): string | undefined => chainOf(p).at(-1)?.id;
  const root = rootOf(members[0]!);
  if (!root || members.some((p) => rootOf(p) !== root)) return undefined;
  const urls = new Set(members.map((p) => p.url));
  if (all.some((p) => p.state === 'OPEN' && !urls.has(p.url) && rootOf(p) === root)) return undefined;
  for (const { brief } of chainOf(members[0]!)) {
    const name = briefName(brief);
    if (name) return name;
  }
  return undefined;
}

export function prStackTitle(members: readonly StackMember[], all: readonly StackMember[]): string | undefined {
  return cutPrTitle(dispatchStackName(members, all) ?? members[0]?.title, STACK_TITLE_MAX) || undefined;
}

export function derivePrStacks(
  records: readonly PrEvidence[],
  opts: { readySettleSecs?: number; now?: number } = {},
): PrStack[] {
  const now = opts.now ?? Date.now();
  const valid = records.filter((p) => !p.isCrossRepository && p.headRefName && p.baseRefName && parsePrRef(p.url));
  const repo = (p: PrEvidence) => { const r = parsePrRef(p.url)!; return `${r.owner}/${r.repo}`; };
  const inRepo = (p: PrEvidence, q: PrEvidence) => repo(p).toLowerCase() === repo(q).toLowerCase();
  const openChildren = (p: PrEvidence): PrEvidence[] =>
    valid.filter((q) => q.state === 'OPEN' && inRepo(q, p) && q.baseRefName === p.headRefName);
  const longLived = (p: PrEvidence): boolean =>
    valid.filter((q) => q.state !== 'CLOSED' && inRepo(q, p) && q.baseRefName === p.headRefName).length > 1;
  const continuesParent = (p: PrEvidence): boolean =>
    valid.some((q) => q.state === 'OPEN' && inRepo(q, p) && q.headRefName === p.baseRefName && !longLived(q));
  const out: PrStack[] = [];
  for (const bottom of valid.filter((p) => p.state === 'OPEN' && !continuesParent(p))) {
    const members = [bottom];
    for (;;) {
      const top = members.at(-1)!;
      if (longLived(top)) break;
      const children = openChildren(top);
      if (children.length !== 1 || members.some((p) => p.url === children[0]!.url)) break;
      members.push(children[0]!);
    }
    if (members.length < 2) continue;
    const settleSecs = opts.readySettleSecs ?? 0;
    const isReady = (p: PrEvidence) => prStandingKinds(p, { readySettleSecs: settleSecs, now }).includes('pr:ready');
    const ready = members.filter(isReady).length;
    const allReady = ready === members.length;
    const order = members.map((p) => `#${p.number}`).join(' → ');
    const range = `#${bottom.number} → #${members.at(-1)!.number}`;
    const waiting = members.filter((p) => !isReady(p)).map((p) => `#${p.number} ${waitingReason(p, settleSecs, now)}`).join('; ');
    const title = prStackTitle(members, valid);
    const count = `${members.length} PRs`;
    const text = allReady
      ? title
        ? `stack ready to merge: ${title} (${range}, ${count}, all green)`
        : `stack ready to merge: ${repo(bottom)} ${order} (${count}, all green) — merge in this order, bottom first`
      : title
        ? `stack waiting: ${title} (${range}, ${ready} of ${members.length} ready) — ${waiting}`
        : `stack waiting: ${ready} of ${members.length} ready: ${repo(bottom)} ${order} — ${waiting}`;
    out.push({ id: parsePrRef(bottom.url)!.key, repo: repo(bottom), members, ready, allReady,
      ...(title ? { title } : {}), text,
      state: allReady ? `${count}, all green` : `${ready} of ${members.length} ready — ${waiting}` });
  }
  return out;
}

function waitingReason(p: PrEvidence, settleSecs: number, now: number): string {
  if (p.discoveryPending) return 'awaiting watch check';
  if (!prStandingKinds(p).includes('pr:ready')) return prBadge(p).text;
  const since = Date.parse(p.standingSince?.['pr:ready'] ?? p.observedAt);
  const left = Math.max(1, Math.ceil((since + settleSecs * 1000 - now) / 60_000));
  return `ready, confirming for ${left} more min`;
}

export function prStackTrunk(cfg: Config, forgeRepo: string): string {
  const matches = Object.values(cfg.repos).filter((r) =>
    r.origin?.replace(/\.git$/, '').replace(/\/$/, '').endsWith(`/${forgeRepo}`) ||
    r.origin?.replace(/\.git$/, '') === `git@github.com:${forgeRepo}`);
  return matches[0]?.trunk ?? 'main';
}

interface StackEpoch {
  version?: 2;
  heads: Record<string, string>;
  ready: boolean;
  epoch: number;
  at: string;
  notified?: boolean;
  silent?: boolean;
  announced?: string[];
  priorMembers?: string[];
}
const stateFile = () => path.join(lobstahHome(), 'pr-stacks.json');
export function readStackEpochs(): Record<string, StackEpoch> {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}
const headsOf = (s: PrStack) => Object.fromEntries(s.members.map((p) => [parsePrRef(p.url)!.key, p.headSha]));
export function stackText(s: Pick<PrStack, 'members' | 'allReady' | 'text'>, epoch?: Pick<StackEpoch, 'priorMembers'>): string {
  const change = stackChange(s, epoch);
  return change ? `${change} — ${s.text}` : s.text;
}

function stackChange(s: Pick<PrStack, 'members' | 'allReady'>, epoch?: Pick<StackEpoch, 'priorMembers'>): string | undefined {
  if (!s.allReady || !epoch?.priorMembers) return undefined;
  const added = s.members.filter((p) => !epoch.priorMembers!.includes(parsePrRef(p.url)!.key)).map((p) => `#${p.number}`);
  return `Stack updated · ${added.length ? `${added.join(', ')} added` : `#${s.members[0]!.number}–#${s.members.at(-1)!.number}`}`;
}
export const stackStateHash = (s: Pick<PrStack, 'id'>, epoch = 0) => createHash('sha1').update(JSON.stringify([s.id, epoch])).digest('hex').slice(0, 16);

export function identifyPrStacks(stacks: PrStack[], state = readStackEpochs()): PrStack[] {
  const used = new Set<string>();
  return stacks.map((s) => {
    const keys = Object.keys(headsOf(s));
    const matches = Object.entries(state).filter(([id]) => !used.has(id)).map(([id, old]) => ({
      id, old, overlap: keys.filter((key) => key in old.heads).length,
    })).filter((x) => x.overlap > 0).sort((a, b) => b.overlap - a.overlap || a.old.at.localeCompare(b.old.at) || a.id.localeCompare(b.id));
    const id = matches[0]?.old.version === 2 ? matches[0].id : s.id;
    used.add(id);
    const change = stackChange(s, state[id]);
    return { ...s, id, text: stackText(s, state[id]), state: change ? `${change} — ${s.state}` : s.state, legacy: matches.some((m) => m.old.version !== 2) };
  });
}

export function syncStackReadiness(cfg = loadConfig(), now = Date.now()): void {
  const records = readPrs();
  withPrLock('pr:lobstah/stack-state#0', () => {
    const state = readStackEpochs();
    const derived = derivePrStacks(records, { readySettleSecs: cfg.readySettleSecs, now })
      .filter((stack) => prStackSnapshotCurrent(stack.members));
    const stacks = identifyPrStacks(derived, state).map((s, i) => ({ ...s, text: derived[i]!.text }));
    const notices = listNotices(Number.MAX_SAFE_INTEGER).filter((n) => n.kind === 'stack-ready');
    const kept = new Set<string>();
    for (const s of stacks) {
      const heads = headsOf(s);
      const aliases = Object.keys(state).filter((id) => Object.keys(heads).some((key) => key in state[id]!.heads));
      const old = state[s.id] ?? aliases.map((id) => state[id]!).sort((a, b) => b.at.localeCompare(a.at))[0];
      const previous = notices.filter((n) => n.refId === s.id || aliases.includes(n.refId ?? '') || n.refId! in heads);
      const migrating = (!!old && old.version !== 2) || (!old && previous.length > 0);
      const removed = old ? Object.keys(old.heads).filter((key) => !(key in heads)) : [];
      const partialMerge = !!old && Object.entries(heads).every(([key, sha]) => old.heads[key] === sha) &&
        removed.every((key) => records.find((p) => p.key === key)?.state === 'MERGED');
      const changed = !!old && !partialMerge && JSON.stringify(heads) !== JSON.stringify(old.heads);
      const settlingOnly = !!old?.notified && !changed && s.members.every((p) => prStandingKinds(p).includes('pr:ready'));
      const epoch = (old?.epoch ?? 0) + Number(changed || (!!old?.ready && !s.allReady && !settlingOnly));
      const next: StackEpoch = { version: 2, heads, ready: s.allReady, epoch,
        at: !old || changed || old.ready !== s.allReady ? new Date(now).toISOString() : old.at,
        notified: migrating ? s.allReady : changed || (!s.allReady && !settlingOnly) ? false : old?.notified,
        silent: migrating || (!changed && (s.allReady || settlingOnly) && !!old?.silent) };
      const wake = s.allReady && !next.notified && !migrating;
      next.priorMembers = wake ? old?.announced : old?.priorMembers;
      if (s.allReady) next.announced = Object.keys(heads);
      else if (old?.announced) next.announced = old.announced;
      const current = previous.at(-1);
      const fields = { kind: 'stack-ready' as const, text: stackText(s, next), refId: s.id, url: s.members.at(-1)!.url,
        stateHash: stackStateHash(s, epoch), repo: repoKey(cfg, s.repo),
        quiet: migrating || !s.allReady || !stackReadyEnabled(cfg) || (!wake && (!current || !!current.quiet)) };
      const notice = wake || !current ? postNotice(fields)! : { ...current, ...fields };
      if (current && !wake) rewriteNotice(notice);
      kept.add(notice.seq);
      if (s.allReady) next.notified = true;
      for (const alias of aliases) if (alias !== s.id) delete state[alias];
      state[s.id] = next;
    }
    for (const n of notices) if (!kept.has(n.seq)) removeNotice(n.seq);
    for (const [id, old] of Object.entries(state)) {
      if (stacks.some((s) => s.id === id)) continue;
      const surviving = records.filter((p) => p.state === 'OPEN' && p.key in old.heads);
      if (old.ready && (surviving.length === 0 || surviving.length >= 2 || records.some((p) => p.key in old.heads && p.state === 'CLOSED') ||
        surviving.some((p) => p.headSha !== old.heads[p.key] ||
        !prStandingKinds(p, { readySettleSecs: cfg.readySettleSecs, now }).includes('pr:ready')))) {
        old.ready = false; old.notified = false; old.epoch++; old.at = new Date(now).toISOString();
      }
    }
    const file = stateFile(), tmp = uniqueTempPath(file);
    fs.writeFileSync(tmp, JSON.stringify(state)); atomicRenameSync(tmp, file);
  });
}

export function repoKey(cfg: Config, forgeRepo: string): string {
  return Object.entries(cfg.repos).find(([, r]) =>
    r.origin?.replace(/\.git$/, '').endsWith(`/${forgeRepo}`) ||
    r.origin?.replace(/\.git$/, '') === `git@github.com:${forgeRepo}`)?.[0] ?? forgeRepo;
}
