import type {
  Attachment,
  GlassDecision,
  GlassDispatch,
  GlassDispatchSummary,
  GlassReport,
  GlassReview,
  GlassSnapshot,
  GlassTrap,
  GlassViewer,
  LandedCatch,
  StatusEntry,
  TendAttention,
} from '@lobstah/core';
import { LANDED_WINDOW_MS } from '../src/glass-diff.js';
import { briefFirstLine } from '../../core/src/brief-title.js';
import { attachCommand } from './wharf-model.js';
import type { DispatchView, WharfDetail, WharfDocument, WharfFile, WharfGlass, Worker } from './wharf-model.js';

const LANE = 'work';

export const WHARF_ATTENTION_KINDS = ['decision', 'question', 'landed', 'report'];

export interface WharfAttachment extends Attachment {
  url: string;
}

export const wharfFileUrl = (kind: 'documents' | 'dispatches', id: string, file: string): string =>
  `/api/glass/${kind}/${encodeURIComponent(id)}/files/${encodeURIComponent(file)}`;

export const documentKey = (doc: Pick<WharfDocument, 'id'>): string => doc.id;

const titleOf = (job: Pick<DispatchView, 'brief' | 'id'>): string => briefFirstLine(job.brief) || job.id;

const bucketOf = (state: DispatchView['state']): GlassDispatchSummary['bucket'] =>
  state === 'queued' ? 'queued' : state === 'active' ? 'active' : 'done';

function verbOf(job: DispatchView): GlassDispatchSummary['verb'] {
  if (job.status?.verb) return job.status.verb as GlassDispatchSummary['verb'];
  return job.state === 'queued' ? 'queued' : 'unknown';
}

const attachments = (kind: 'documents' | 'dispatches', id: string, files: readonly WharfFile[]): WharfAttachment[] =>
  files.map((f) => ({ name: f.name, path: '', bytes: f.size, type: '', url: wharfFileUrl(kind, id, f.id) }));

export function dispatchSummary(job: DispatchView): GlassDispatchSummary {
  const at = job.status?.at;
  const prUrls = job.status?.evidence?.prUrls ?? [];
  return {
    id: job.id,
    lane: LANE,
    bucket: bucketOf(job.state),
    ...(job.repo ? { repo: job.repo } : {}),
    ...(job.target ? { target: job.target } : {}),
    title: titleOf(job),
    verb: verbOf(job),
    ...((job.status?.note ?? job.unservable?.note) ? { note: job.status?.note ?? job.unservable?.note } : {}),
    ...(at ? { verbAt: at } : {}),
    ...(job.workerId ? { claimedBy: job.workerId } : {}),
    ...prEvidence(prUrls),
    sort: at ? Date.parse(at) : 0,
  };
}

function prEvidence(urls: readonly string[]): Pick<GlassDispatchSummary, 'evidence' | 'prList'> {
  if (!urls.length) return {};
  return {
    evidence: { prUrl: urls[0], prUrls: [...urls] },
    ...(urls.length > 1 ? { prList: urls.map((url) => ({ url, number: prNumber(url) })) } : {}),
  };
}

const prNumber = (url: string): number => Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0);

export function dispatchDetail(detail: WharfDetail): GlassDispatch {
  const log: StatusEntry[] = detail.reports.map((r) => ({
    at: r.at,
    verb: r.verb as StatusEntry['verb'],
    ...(r.note ? { note: r.note } : {}),
    ...(r.waitingOn ? { waitingOn: r.waitingOn as StatusEntry['waitingOn'] } : {}),
    ...(r.until ? { until: r.until } : {}),
  }));
  const prUrls = [...new Set(detail.reports.flatMap((r) => r.evidence?.prUrls ?? []))];
  const { evidence: _summary, ...summary } = dispatchSummary(detail);
  const prs = prEvidence(prUrls);
  return {
    ...summary,
    ...(prs.prList ? { prList: prs.prList } : {}),
    ...(prUrls.length ? { evidence: { prUrl: prUrls[0], prUrls } } : {}),
    brief: detail.brief,
    attachments: attachments('dispatches', detail.id, detail.files),
    messageAttachments: [],
    log,
    inbox: detail.messages.map((m) => m.text),
    messages: detail.messages.map((message) => ({
      file: message.id,
      text: message.text,
      from: 'unknown',
      at: '',
      state: message.received ? 'delivered' : 'pending',
    })),
  };
}

export function trapOf(worker: Worker): GlassTrap {
  const command = attachCommand(worker);
  return {
    trapId: worker.id,
    live: worker.live,
    ...(worker.harness ? { harness: worker.harness as GlassTrap['harness'] } : {}),
    ...(worker.session ? { sessionId: worker.session } : {}),
    ...(worker.repoRemote ? { repo: worker.repoRemote.split('/').pop() } : {}),
    heartbeatAt: worker.lastCheckIn,
    boat: worker.boatName,
    ...(command ? { attachCommand: command } : {}),
    messages: [],
    notices: [],
    catches: [],
  };
}

export function decisionOf(doc: WharfDocument, detail: string | undefined): GlassDecision {
  return {
    key: documentKey(doc),
    ...(doc.withdrawn
      ? { readOnly: true, withdrawal: doc.withdrawal ?? { reason: 'the card was withdrawn' } }
      : doc.answer
        ? { readOnly: true }
        : {}),
    title: doc.title,
    detail: detail ?? '',
    options: doc.options ?? [],
    ...(doc.thread ? { thread: doc.thread } : {}),
    ...(doc.references?.length ? { references: doc.references } : {}),
    attachments: attachments('documents', doc.id, doc.attachments),
    ...(doc.dispatch ? { dispatch: doc.dispatch, lane: LANE } : {}),
    askedBy: doc.author,
    askedAt: doc.at,
    ...(doc.ack ? { viewedAt: doc.ack.at } : {}),
    stateHash: `${doc.id}:${doc.answer?.at ?? ''}:${doc.withdrawn ? 'withdrawn' : ''}`,
  };
}

export function reportOf(doc: WharfDocument): GlassReport {
  return {
    key: documentKey(doc),
    title: doc.title,
    author: doc.author,
    filedAt: doc.at,
    stateHash: `${doc.id}:${doc.ack?.at ?? ''}`,
    ...(doc.ack ? { acked: doc.ack } : {}),
    ...(doc.dispatch ? { dispatch: doc.dispatch, lane: LANE } : {}),
    bytes: doc.markdown?.size ?? 0,
    attachments: attachments('documents', doc.id, doc.attachments),
  };
}

export function reviewOf(doc: WharfDocument): GlassReview | undefined {
  const r = doc.review;
  if (!r) return undefined;
  return {
    key: documentKey(doc),
    url: r.pr,
    reviewUrl: r.open ?? r.pr,
    repo: /github\.com\/([^/]+\/[^/]+)\/pull/.exec(r.pr)?.[1] ?? '',
    number: prNumber(r.pr),
    title: doc.title,
    author: doc.author,
    ...(r.requestedBy ? { requestedBy: r.requestedBy } : {}),
    requestedAt: doc.at,
    state: r.state as GlassReview['state'],
    stands: !!r.stands,
    ...(r.reason ? { reason: r.reason } : {}),
    headSha: r.headSha ?? '',
    prHeadSha: r.headSha ?? '',
  };
}

function attentionOf(glass: WharfGlass, jobs: readonly DispatchView[], now: number): TendAttention[] {
  const age = (at: string | undefined) => (at ? Math.max(0, Math.round((now - Date.parse(at)) / 1000)) : 0);
  const decisions = glass.documents
    .filter((d) => d.kind === 'decision' && d.published && !d.withdrawn && !d.answer)
    .map((d): TendAttention => ({
      kind: 'decision',
      key: documentKey(d),
      stateHash: decisionOf(d, undefined).stateHash,
      id: d.dispatch ?? d.id,
      lane: LANE,
      verb: 'needs-decision',
      ageSecs: age(d.at),
      at: d.at,
      note: d.title,
      ...(d.ack ? { acked: d.ack } : {}),
    }));
  const questions = jobs
    .filter((j) => j.state === 'active' && (j.status?.verb === 'needs-decision' || j.status?.verb === 'blocked'))
    .map((j): TendAttention => ({
      kind: 'question',
      key: `${LANE}:${j.id}`,
      stateHash: `${j.id}:${j.status!.at}`,
      id: j.id,
      lane: LANE,
      verb: j.status!.verb,
      ageSecs: age(j.status!.at),
      at: j.status!.at,
      ...(j.status!.note ? { note: j.status!.note } : {}),
      ...(j.repo ? { repo: j.repo } : {}),
      ...(j.ack?.status === j.status!.at ? { acked: { at: j.ack.at, by: j.ack.by } } : {}),
    }));
  return [...decisions, ...questions];
}

function landedOf(jobs: readonly DispatchView[], now: number): LandedCatch[] {
  return jobs
    .filter((j) => j.state === 'done' && j.status && (j.status.verb === 'done' || j.status.verb === 'failed'))
    .filter((j) => now - Date.parse(j.status!.at) <= LANDED_WINDOW_MS)
    .sort((a, b) => b.status!.at.localeCompare(a.status!.at))
    .map((j) => ({
      key: `${LANE}:${j.id}`,
      id: j.id,
      lane: LANE,
      verb: j.status!.verb as LandedCatch['verb'],
      at: j.status!.at,
      ...(j.status!.note ? { note: j.status!.note } : {}),
      ...(j.repo ? { repo: j.repo } : {}),
      ...(j.status!.evidence?.prUrls?.[0] ? { prUrl: j.status!.evidence.prUrls[0] } : {}),
      unreported: false,
    }));
}

export function wharfSnapshot(
  glass: WharfGlass,
  jobs: readonly DispatchView[],
  now: number,
  details: ReadonlyMap<string, string>,
  token: string,
  device: GlassViewer['device'] = 'unknown',
): GlassSnapshot {
  const docs = glass.documents.filter((d) => d.published);
  return {
    now: new Date(now).toISOString(),
    version: '',
    repoUrl: 'https://github.com/aequitas-labs/lobstah',
    focusToken: token,
    viewer: { onMachine: false, windowFocus: false, machine: '', device },
    helms: [],
    threads: glass.threads ?? [],
    backends: (glass.threadGrounds ?? []).map((grounds) => ({ grounds, kind: 'wharf' as const })),
    answerLimits: glass.messageLimits,
    traps: glass.workers.map(trapOf),
    notices: [],
    watches: [],
    dispatches: jobs.map(dispatchSummary).sort((a, b) => b.sort - a.sort),
    prs: [],
    stacks: [],
    attention: attentionOf(glass, jobs, now),
    landed: landedOf(jobs, now),
    decisions: docs
      .filter((d) => d.kind === 'decision' && !d.withdrawn)
      .map((d) => decisionOf(d, d.markdown ? details.get(d.markdown.id) : undefined)),
    reports: docs.filter((d) => d.kind === 'report').map(reportOf),
    reviews: docs.flatMap((d) => (d.kind === 'review' ? (reviewOf(d) ?? []) : [])),
    attentionKinds: WHARF_ATTENTION_KINDS,
  };
}
