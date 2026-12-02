import * as fs from 'node:fs';
import * as path from 'node:path';
import { laneDirs, storedDescriptor, storageGrounds, listNotices, loadConfig, repoKey, readEvidence, readHelm, wakeFloorMs, readStatusLog, reviewDispatchIds, toonKV, toonTable, TERMINAL_VERBS, QUIET_NOTICE_KINDS } from '@lobstah/core';
import type { Descriptor, Lane } from '@lobstah/core';
import { buildTendReport, repoOf } from './tend.js';
import type { TendReport } from './tend.js';
import { lastReportedAt, reportedThroughMs } from './reported.js';

export interface DigestLanding {
  id: string;
  lane: Lane;
  verb: string;
  at: string;
  repo?: string;
  note?: string;
  prUrl?: string;
}

export interface DigestTrapEvent {
  kind: string;
  at: string;
  trap?: string;
  repo?: string;
  text: string;
}

export interface DigestAttention {
  id: string;
  verb: string;
  ageSecs: number;
  at?: string;
  note?: string;
}

export interface Digest {
  since: string;
  now: string;
  changed: boolean;
  landed: DigestLanding[];
  arisen: DigestAttention[];
  standing: DigestAttention[];
  stacks: string[];
  traps: DigestTrapEvent[];
  verdict: TendReport['verdict'];
  counts: TendReport['counts'];
}

export { advanceCursor, lastReportedAt } from './reported.js';

function doneIds(lane: Lane): string[] {
  try {
    return fs.readdirSync(laneDirs(lane).done).filter((f) => !f.startsWith('.'));
  } catch {
    return [];
  }
}

export { repoOf } from './tend.js';

export interface DigestOptions {
  cursor?: string;
  repos?: Set<string>;
  grounds?: string;
  now?: number;
}

export function buildDigest(opts: DigestOptions = {}): Digest {
  const now = opts.now ?? Date.now();
  const name = opts.cursor ?? 'fleet';
  const sinceMs = Math.max(reportedThroughMs(name, now), wakeFloorMs(readHelm(name)));
  const since = new Date(sinceMs).toISOString();
  const config = loadConfig();
  const inGrounds = (repo: string | undefined, grounds?: string): boolean =>
    (!opts.grounds || !grounds || storageGrounds(grounds, config) === storageGrounds(opts.grounds, config)) && (opts.repos === undefined || repo === undefined || opts.repos.has(repo));

  const landed: DigestLanding[] = [];
  const reviewJobs = reviewDispatchIds();
  for (const lane of ['work', 'chore'] as Lane[]) {
    for (const id of doneIds(lane)) {
      const last = readStatusLog(id, lane).at(-1);
      if (!last || !TERMINAL_VERBS.includes(last.verb)) continue;
      if (lane === 'chore' && last.verb === 'done' && reviewJobs.has(id)) continue;
      const at = Date.parse(last.at) || 0;
      if (at <= sinceMs || at > now) continue;
      const repo = repoOf(id, lane);
      if (!inGrounds(repo, storedDescriptor(id, lane)?.target?.grounds)) continue;
      landed.push({
        id,
        lane,
        verb: last.verb,
        at: last.at,
        repo,
        note: last.note,
        prUrl: readEvidence(id, lane).prUrl,
      });
    }
  }
  landed.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const tend = buildTendReport(now);
  const blocksWork = (a: TendReport['attention'][number]): boolean => a.kind === 'question' || a.kind === 'watch';
  const attention = tend.attention.filter(
    (a) => blocksWork(a) && (a.verb === 'watch' || inGrounds(repoOf(a.id, a.lane), storedDescriptor(a.id, a.lane)?.target?.grounds)),
  );
  const standing: DigestAttention[] = attention.map((a) => ({
    id: a.id,
    verb: a.verb,
    ageSecs: a.ageSecs,
    at: a.at,
    note: a.note,
  }));
  const arisen = standing.filter((a) => a.at !== undefined && (Date.parse(a.at) || 0) > sinceMs);
  const traps: DigestTrapEvent[] = listNotices(500)
    .filter((n) => (n.kind === 'trap-stowed' || n.kind === 'trap-ghosted') && (n.quiet || QUIET_NOTICE_KINDS.includes(n.kind)))
    .filter((n) => {
      const at = Date.parse(n.at) || 0;
      return at > sinceMs && at <= now && inGrounds(n.repo, n.grounds);
    })
    .map((n) => ({ kind: n.kind, at: n.at, ...(n.refId ? { trap: n.refId } : {}), ...(n.repo ? { repo: n.repo } : {}), text: n.text }));

  return {
    since,
    now: new Date(now).toISOString(),
    changed: landed.length > 0 || arisen.length > 0 || traps.length > 0,
    landed,
    arisen,
    standing,
    stacks: tend.stacks.filter((s) => inGrounds(repoKey(loadConfig(), s.repo)) && s.readiness).map((s) => `${s.readiness!.text} ${s.readiness!.url}`),
    traps,
    verdict: tend.verdict,
    counts: tend.counts,
  };
}

export function dueHelmDigest(
  helm: { grounds: string; repos: string[] },
  reportSecs: number,
  now = Date.now(),
): Digest | undefined {
  const last = lastReportedAt(helm.grounds);
  if (last !== undefined && now - last < reportSecs * 1000) return undefined;
  const d = buildDigest({ cursor: helm.grounds, grounds: helm.grounds, repos: new Set(helm.repos), now });
  return d.changed ? d : undefined;
}

export function renderDigest(d: Digest): string {
  const lines: string[] = [toonKV({ digest: `${d.since} -> ${d.now}` })];
  lines.push(...(d.stacks ?? []));
  if (d.landed.length > 0) {
    lines.push(
      toonTable(
        'landed',
        d.landed.map((l) => ({
          id: l.id.slice(0, 8),
          verb: l.verb,
          repo: l.repo ?? '',
          note: l.note ?? '',
          pr: l.prUrl ?? '',
        })),
        ['id', 'verb', 'repo', 'note', 'pr'],
      ),
    );
  }
  if (d.arisen.length > 0) {
    lines.push(
      toonTable(
        'arisen',
        d.arisen.map((a) => ({ id: a.id.slice(0, 8), verb: a.verb, note: a.note ?? '' })),
        ['id', 'verb', 'note'],
      ),
    );
  }
  if (d.traps.length > 0) {
    lines.push(toonTable('traps', d.traps.map((t) => ({ kind: t.kind, at: t.at, note: t.text })), ['kind', 'at', 'note']));
  }
  const quiet = d.standing.filter((s) => !d.arisen.includes(s));
  if (quiet.length > 0) {
    lines.push(
      toonTable(
        'still-waiting',
        quiet.map((s) => ({ id: s.id.slice(0, 8), verb: s.verb, waitingMins: Math.round(s.ageSecs / 60), note: s.note ?? '' })),
        ['id', 'verb', 'waitingMins', 'note'],
      ),
    );
  }
  lines.push(
    toonKV({
      fleet: `${d.verdict} (${d.counts.queued} queued, ${d.counts.active} active, ${d.counts.done24h} done / ${d.counts.failed24h} failed in 24h)`,
    }),
  );
  return lines.join('\n');
}
