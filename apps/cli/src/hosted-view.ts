import { createHash } from 'node:crypto';
import { backendScopes, briefFirstLine, displayGrounds, loadConfig, readHostedViews } from '@lobstah/core';
import type { Config, DispatchView, HostedView, GlassDispatch, TendAttention, WharfDocumentSummary } from '@lobstah/core';

export function hostedId(view: HostedView, id: string): string {
  return `srv-${createHash('sha256').update(JSON.stringify([view.wharf, view.url, view.account, view.grounds, id])).digest('hex').slice(0, 40)}`;
}
export function backendViews(config: Config) {
  const views = readHostedViews(config);
  return backendScopes(config).map((s) => ({ grounds: displayGrounds(s.grounds, config), kind: s.kind, wharf: s.wharf,
    ...(s.kind === 'wharf' ? { url: s.location.url, unavailable: views.find((v) => v.grounds === s.grounds)?.unavailable } : {}) }));
}
export function hostedDispatch(view: HostedView, d: DispatchView): GlassDispatch {
  const id = hostedId(view, d.id); const at = d.status?.at ?? view.observedAt;
  const label = `${view.grounds}@${view.wharf}`;
  return {
    id, lane: d.lane ?? 'work', bucket: d.state === 'cancelled' ? 'done' : d.state,
    repo: d.repo ? `${label} · ${d.repo}` : undefined, ...(d.target ? { target: d.target, for: `trap:${d.target.profile}` } : {}), title: `[${label}] ${briefFirstLine(d.brief).slice(0, 200)}`,
    verb: view.unavailable ? 'unknown' : d.status?.verb ?? (d.state === 'queued' ? 'queued' : 'unknown'),
    note: view.unavailable ?? d.status?.note, verbAt: d.status?.at, updated: at, sort: Date.parse(at) || 0,
    brief: d.brief, attachments: [], messageAttachments: [], inbox: [], log: d.status ? [d.status] : [],
    evidence: { prUrls: d.status?.evidence?.prUrls },
    backend: { grounds: view.grounds, wharf: view.wharf, dispatch: d.id, unavailable: view.unavailable },
  };
}
export function hostedDispatches(config: Config): GlassDispatch[] {
  return readHostedViews(config).flatMap((view) => view.dispatches.map((d) => hostedDispatch(view, d)));
}
export function hostedGlassLink(view: Pick<HostedView, 'glass'>, kind: 'job' | 'decision' | 'report', id: string): string | undefined {
  return view.glass && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? `${view.glass}/#${kind}/${id}` : undefined;
}
function hostedDocuments(views: HostedView[]): Array<{ view: HostedView; doc: WharfDocumentSummary; key: string; id: string }> {
  const seen = new Set<string>();
  return views.flatMap((view) => (view.documents ?? []).flatMap((doc) => {
    const account = JSON.stringify([view.url, view.account, doc.id]);
    if (seen.has(account)) return [];
    seen.add(account);
    const id = hostedId(view, `document:${doc.id}`);
    return [{ view, doc, id, key: `${doc.kind}:${id}` }];
  }));
}
export function hostedDecisionFrames(config: Config): Array<{ dispatch: string; lane: 'work' | 'chore'; askedAt: string }> {
  return hostedDocuments(readHostedViews(config)).flatMap(({ view, doc }) => {
    const job = doc.kind === 'decision' && doc.dispatch ? view.dispatches.find((d) => d.id === doc.dispatch) : undefined;
    return job ? [{ dispatch: hostedId(view, job.id), lane: job.lane ?? 'work', askedAt: doc.at }] : [];
  });
}
function hostedDocumentAttention(views: HostedView[], now: number): TendAttention[] {
  return hostedDocuments(views).flatMap(({ view, doc, key, id }): TendAttention[] => {
    if (doc.kind === 'decision' && doc.answered) return [];
    const job = doc.dispatch ? view.dispatches.find((d) => d.id === doc.dispatch) : undefined;
    const glass = hostedGlassLink(view, doc.kind, doc.id);
    return [{ key, id: job ? hostedId(view, job.id) : id, lane: job?.lane ?? 'work', kind: doc.kind, ...(doc.ack ? { acked: doc.ack } : {}),
      stateHash: `${doc.id}:${doc.at}`, verb: doc.kind, at: doc.at, standingSince: doc.at,
      ageSecs: Math.max(0, Math.floor((now - Date.parse(doc.at)) / 1000)), quiet: !!view.unavailable,
      note: `[${view.grounds}@${view.wharf}] ${view.unavailable ?? doc.title}`, ...(job ? { repo: job.repo } : {}),
      grounds: view.grounds, wharf: view.wharf, ...(glass ? { glass } : {}),
    }];
  });
}
export const isHostedKey = (key: string) => /:srv-[0-9a-f]{40}$/.test(key);
export function hostedItem(config: Config, key: string): { view: HostedView; kind: string; stateHash: string } & ({ document: string } | { dispatch: string; statusAt?: string }) | undefined {
  const views = readHostedViews(config);
  const found = hostedDocuments(views).find((d) => d.key === key);
  if (found) return { view: found.view, kind: found.doc.kind, stateHash: `${found.doc.id}:${found.doc.at}`, document: found.doc.id };
  for (const view of views) for (const d of view.dispatches) {
    if (`${d.lane ?? 'work'}:${hostedId(view, d.id)}` !== key) continue;
    const landed = d.status?.verb === 'done' || d.status?.verb === 'failed';
    return { view, kind: landed ? 'landed' : 'question', stateHash: `${d.status?.at}:${d.status?.verb}`, dispatch: d.id, ...(d.status ? { statusAt: d.status.at } : {}) };
  }
  return undefined;
}
export function hostedItemExists(key: string, config: Config = loadConfig()): boolean {
  const views = readHostedViews(config);
  if (views.some((v) => v.unavailable)) return true;
  return views.some((view) => view.dispatches.some((d) => `${d.lane ?? 'work'}:${hostedId(view, d.id)}` === key))
    || hostedDocuments(views).some((d) => d.key === key && !(d.doc.kind === 'decision' && d.doc.answered));
}
export function hostedAttention(config: Config, now: number): TendAttention[] {
  const views = readHostedViews(config);
  return [...hostedDocumentAttention(views, now), ...views.flatMap((view) => view.dispatches.flatMap((d): TendAttention[] => {
    const status = d.status;
    if (!status || !['needs-decision', 'blocked', 'done', 'failed'].includes(status.verb) || d.state === 'cancelled') return [];
    const id = hostedId(view, d.id); const lane = d.lane ?? 'work';
    const glass = hostedGlassLink(view, 'job', d.id);
    return [{ key: `${lane}:${id}`, id, lane, kind: status.verb === 'done' || status.verb === 'failed' ? 'landed' : 'question',
      ...(d.ack?.status === status.at ? { acked: { at: d.ack.at, by: d.ack.by } } : {}),
      stateHash: `${status.at}:${status.verb}`, verb: status.verb, at: status.at, standingSince: status.at,
      ageSecs: Math.max(0, Math.floor((now - Date.parse(status.at)) / 1000)), quiet: !!view.unavailable,
      note: `[${view.grounds}@${view.wharf}] ${view.unavailable ?? status.note ?? status.verb}`, repo: d.repo,
      grounds: view.grounds, wharf: view.wharf, ...(glass ? { glass } : {}),
    }];
  }))];
}
