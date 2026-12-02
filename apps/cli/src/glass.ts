import { trapAvailability, withProcessTable } from '@lobstah/core';
import { questionParkNote } from '@lobstah/core';
import { ChecklistError, readChecklist, setChecklistTick } from './checklists.js';
import { requestHelmPass, resolveGrounds } from '@lobstah/core';
import { readArchivedDecision, readDecision, readDecisionAnswer, readMirrorStatus, reconcilePermissionCards } from '@lobstah/core';
import { configuredTrapViews, recentRuns, runCardSettled } from '@lobstah/core';
import * as fs from 'node:fs';
import { dispatchUsageLimit, trapUsageLimit, usageLimitGroups } from '@lobstah/core';
import { reviewTools } from './review-tools.js';
import { takeSlackRequest } from './slack-threads.js';
import { readPrDetails } from './pr-details.js';
import { glassSettings } from './glass-settings.js';
import { readStats, readStatsPage } from './stats.js';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  awaitingReply,
  progressNotice,
  listGrants,
  revokeGrant,
  latestRound,
  readReview,
  acknowledgeReview,
  markReviewSeen,
  answerReviewDecision,
  displayGrounds,
  codexDesktopThread,
  activeIds,
  activityView,
  waitingView,
  DEFAULT_LIMITS,
  readActivity,
  executorPath,
  helmLabel,
  helmChat,
  laneDirs,
  listHelms,
  listNotices,
  listTraps,
  listReservations,
  listRequests,
  liveHelms,
  readReservationTicket,
  listRoster,
  readRoster,
  sessionClaimedElsewhere,
  trapRequestError,
  trapStartCommands,
  writeRequest,
  trapLastSeen,
  claudeTranscriptFile,
  processRemoteLink,
  readClaudeProcesses,
  transcriptRemoteLink,
  validRemoteLink,
  validSessionLink,
  viewerDevice,
  linkMismatch,
  trapLabel,
  trapRepoLabel,
  trapNamer,
  trapIdForName,
  TRAP_ADDRESS_RE,
  listWatches,
  watchErrorCell,
  loadConfig,
  lobstahVersion,
  pendingIds,
  dispatchPrUrls,
  prBadge,
  readEvidence,
  dispatchWorktree,
  readSessionClaim,
  readStatusLog,
  queuedAt,
  holdReason,
  readHold,
  slotUsage,
  readPrs,
  listReports,
  readReportMarkdown,
  resolveReportFile,
  resolveDecisionFile,
  dispatchAttachmentsDir,
  trapAttachmentsDir,
  DecisionError,
  ANSWER_EXTENSIONS,
  ANSWER_FILES_MAX,
  ANSWER_TEXT_MAX,
  formatTodoTime,
  parseTodoUntil,
  snoozeTodo,
  TodoError,
  heavyGlassView,
} from '@lobstah/core';
import type { AnswerSource, Attachment, ClaudeProcess, Descriptor, GlassDispatch, GlassFullSnapshot, GlassViewer, GlassMessage, GlassOlderKind, GlassReport, GlassTrap, Lane } from '@lobstah/core';
import { ackWalkingItem } from './attention-ack.js';
import { compareByLastUpdate, dispatchUpdateTimes, lastRealUpdateMs } from './dispatch-order.js';
import type { WalkingAck } from './attention-ack.js';
import { reportAck, viewReport } from './report-file.js';
import { glassDecisions } from './decisions.js';
import { visibleGoals } from './goals.js';
import { helmPassViews } from './helm-pass.js';
import { answerKey, viewKey } from './decision-answer.js';
import { markThreadResponsesSeen, dismissThreadNotice, threadSubscriberNotices, startThread, postThread, reopenThread, readThread, threadView, threadSummaries, resolveThreadFile, ThreadError } from '@lobstah/core';
import { answerPermissionsProposal, previewPermissionsProposal } from './permission-proposals.js';
import type { TendAttention } from './tend.js';
import { dismissReviewRound, postReview, draftReviewOnDemand, requestNewReview, readMergeView, redraftReviewRound, reviewFailureLogText } from '@lobstah/pick';
import type { PostResult } from '@lobstah/pick';
import { muteReview, unmuteReview } from '@lobstah/core';
import { glassReviews } from './reviews.js';
import { reviewSetupView } from './reviews-setup.js';
import { buildTendReport, landedCatches, walkingAttention } from './tend.js';
import { helmTimezone, todoStaleLine, todoViews } from './todo.js';
import type { LandedCatch } from './tend.js';
import { GLASS_PAGE, GLASS_APP_ICONS } from './glass-page.generated.js';
import { attachmentContentType, attachmentDownloadDisposition, attachmentPreviewKind } from '@lobstah/glass-ui';
import { deriveGlassPrs, dispatchPrHead, dispatchPrList } from './glass-prs.js';
import { githubViewer } from './pr-ownership.js';
import { PrMergeRefused, cancelPrMerge, cancelStackMerge, prMergeMethod, requestPrMerge, requestStackMerge } from './pr-merge.js';
import { refreshMissingDispatchPrs } from './pr-watch.js';
import { worktreeView } from './worktree-view.js';
import { livenessView } from './liveness-view.js';
import { startSnapshotThread } from './glass-snapshot-thread.js';
import { briefTitle, olderPage, pollBody } from './glass-poll.js';
import { GlassPresence, PAGE_ID_RE, showSecretMatches, validShowHash } from './glass-presence.js';
import type { PollBody } from './glass-poll.js';
import { focusRegistration, liveTrap, machineName, tmuxAttachCommand } from './focus.js';
import type { FocusResult } from './focus.js';
import type { TrapRegistration } from '@lobstah/core';
import { backendViews, hostedDispatches } from './hosted-view.js';
import { handleRunRequest, isRunRequestKind } from './run-routes.js';
import { RunChallenges, hostedPasskeysFile, macPasswordGate, runPasskeyStatus } from './run-passkey.js';
import { RunWindows } from './run-window.js';
import { RunRegistry } from './run-exec.js';
import { SUBMISSION_ID, SUBMISSION_KINDS, SubmissionRefused, attachmentLimit, checkSubmission, decisionAnswerRequest, pendingSubmissions, pruneSettledSubmissions, readSubmissionStatus, recordSubmission } from './glass-submissions.js';
import type { SubmissionKind, SubmissionStatus } from './glass-submissions.js';

/** The HTTP answer for a submission's state: 202 while it waits for delivery, 200 once applied, its refusal's status once failed. */
export function submissionReply(status: SubmissionStatus): [number, { ok: boolean; submission: string; state: SubmissionStatus['state']; reason?: string; result?: SubmissionStatus['result'] }] {
  const body = { submission: status.id, state: status.state };
  if (status.state === 'pending') return [202, { ok: true, ...body }];
  if (status.state === 'applied') return [200, { ok: true, ...body, ...(status.result ? { result: status.result } : {}) }];
  return [status.status ?? 500, { ok: false, ...body, reason: status.reason ?? 'The request failed.' }];
}
import { startSubmissionDelivery } from './glass-delivery.js';
import type { DeliveryRunner } from './glass-delivery.js';

/**
 * The spyglass: a localhost dashboard over ~/.lobstah — the same
 * observational stance as `man tend`, with room for detail a terminal
 * can't afford. It binds 127.0.0.1 only; /data registers no watch, never
 * advances a cursor, and never consumes attention.
 * Look freely, steer only from the helm. The glass writes only through
 * same-origin, token-gated POSTs: focus a live trap, and file a request
 * (`/requests`) that wakes the helm. It runs nothing itself. Its pages report
 * their presence (`/api/presence`), and the local pet or CLI may ask an open
 * page to show an item (`/api/show`, glass-presence.ts). The
 * ⚙ settings keeps view/lobs in browser localStorage; helm chat writes only
 * the selected grounds' seat through a token-gated request.
 */

const REPO_URL = 'https://github.com/aequitas-labs/lobstah';

/**
 * The /requests body cap: room for the largest kind, an answer's files as
 * base64 with its text. Each kind's own limit applies after parsing.
 */
export function requestBodyCap(): number {
  return Math.ceil((attachmentLimit() * 4) / 3) * ANSWER_FILES_MAX + ANSWER_TEXT_MAX * 4 + 64 * 1024;
}

/** Per-kind body limits, checked once the kind is known. A kind not listed has only the shared cap. */
export const REQUEST_KIND_MAX_BYTES: ReadonlyMap<string, number> = new Map([
  ['trap-request', 4096],
  ['helm-request', 80 * 1024],
  ['todo-schedule', 1024],
  ['helm-pass-request', 1024],
  ['decision-viewed', 1024],
  ['checklist-tick', 1024],
  ['permissions-proposal-preview', 8192],
  ['permissions-proposal-answer', 8192],
  ['report-viewed', 1024],
  ['grant-revoke', 1024],
  ['review-dismiss', 1024],
  ...['review-skip', 'review-seen', 'review-approve', 'review-approve-anyway', 'review-request-changes', 'review-comment'].map(k => [k, 1024] as [string, number]),
  ['review-decision-answer', 12 * 1024],
  ['review-new', 1024],
  ['review-redraft', 1024],
  ['review-draft', 1024],
  ['pr-ack', 256 * 1024],
  ['pr-merge', 1024],
  ['stack-merge', 1024],
  ['attention-ack', 1024],
]);

const readJson = <T>(f: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) as T;
  } catch {
    return undefined;
  }
};
const listDir = (d: string): string[] => {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
};
const mtime = (f: string): number => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * A docs/assets file: installed package layout first (dist/ → ../docs), then
 * the workspace (apps/cli/dist/ → ../../../docs). The workspace path was one
 * level too deep, so every workspace-built glass served its HTML for
 * /lob-sprite.png and /star.png: the sprite probe failed and the pixel lob
 * fell back to the waddling emoji.
 */
function assetPath(name: string): string | undefined {
  for (const rel of [`../docs/assets/${name}`, `../../../docs/assets/${name}`]) {
    try {
      const p = fileURLToPath(new URL(rel, import.meta.url));
      if (fs.existsSync(p)) return p;
    } catch {
      // keep looking
    }
  }
  return undefined;
}

/**
 * A live Claude trap's link, found per trap: its own running process, in
 * Claude's record of it, shows whether Remote Control is connected right now.
 * Two processes on the session would take a phone's message to two writers,
 * so the page says so instead of offering the link. No process means nothing
 * can open. Only a Claude that keeps no such records falls back on the URL it
 * wrote to the transcript of a run started with --remote-control.
 */
function trapLiveView(t: GlassTrap, processes: ClaudeProcess[] | undefined): Pick<GlassTrap, 'liveLink' | 'sessionWriters'> {
  if (!t.sessionId) return {};
  const manual = validRemoteLink(t.remoteLink) ? t.remoteLink : undefined;
  if (processes) {
    const mine = processes.filter((p) => p.sessionId === t.sessionId);
    if (mine.length > 1) return { sessionWriters: mine.map((p) => p.pid) };
    const link = mine[0] ? (processRemoteLink(mine[0]) ?? manual) : undefined;
    return link ? { liveLink: link } : {};
  }
  if (manual) return { liveLink: manual };
  const since = t.remoteControlSince ? Date.parse(t.remoteControlSince) : NaN;
  if (!Number.isFinite(since)) return {};
  const file = claudeTranscriptFile(t.sessionId, [t.cwd, t.worktree].filter((c): c is string => !!c));
  const liveLink = file ? transcriptRemoteLink(file, since) : undefined;
  return liveLink ? { liveLink } : {};
}

/** Claude Code transcript: the cwd munged to '-' under ~/.claude/projects. */
function transcriptPath(harness?: string, cwd?: string, sessionId?: string): string | undefined {
  if (harness !== 'claude' || !cwd || !sessionId) return undefined;
  const p = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9-]/g, '-'), `${sessionId}.jsonl`);
  return fs.existsSync(p) ? p : undefined;
}

function messageAttachments(dir: string): Attachment[] {
  return [dir, path.join(dir, 'handled')].flatMap((folder) =>
    listDir(folder)
      .filter((file) => file.endsWith('.meta.json'))
      .flatMap((file) => readJson<{ attachments?: Attachment[] }>(path.join(folder, file))?.attachments ?? []),
  );
}

/**
 * A trap's full mail history. Core's unhandledTrapMessages reads only what
 * still waits; the glass also wants what was already delivered, which lives
 * as the same envelopes under handled/.
 */
function trapMessages(trapId: string): GlassMessage[] {
  const dir = path.join(laneDirs('work').inbox, `trap-${trapId}`);
  const parse = (file: string, state: GlassMessage['state']): GlassMessage | undefined => {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
    const attachments = readJson<{ attachments?: Attachment[] }>(file.replace(/\.msg$/, '.meta.json'))?.attachments;
    try {
      const p = JSON.parse(raw) as { from?: string; at?: string; text?: string };
      return { file: path.basename(file), state, from: p.from ?? 'unknown', at: p.at ?? '', text: p.text ?? '', attachments };
    } catch {
      return { file: path.basename(file), state, from: 'unknown', at: '', text: raw, attachments };
    }
  };
  const rows = [
    ...listDir(dir).filter((f) => f.endsWith('.msg')).map((f) => parse(path.join(dir, f), 'pending')),
    ...listDir(path.join(dir, 'handled')).filter((f) => f.endsWith('.msg')).map((f) => parse(path.join(dir, 'handled', f), 'delivered')),
  ];
  return rows.filter((m): m is GlassMessage => m !== undefined).sort((a, b) => a.file.localeCompare(b.file));
}

/** A dispatch's existing mail and sidecars, including delivered envelopes, read with its detail. */
function dispatchMessages(dir: string): GlassMessage[] {
  const rows: GlassMessage[] = [];
  for (const [folder, state] of [[dir, 'pending'], [path.join(dir, 'handled'), 'delivered']] as const) {
    for (const file of listDir(folder).filter(file => file.endsWith('.msg'))) {
      try {
        const meta = readJson<{from?: string; at?: string; attachments?: Attachment[]}>(path.join(folder, file.replace(/\.msg$/, '.meta.json')));
        rows.push({file, state, from: meta?.from ?? 'unknown', at: meta?.at ?? '', text: fs.readFileSync(path.join(folder, file), 'utf8').trim(), attachments: meta?.attachments});
      } catch { /* A message moved to handled while this detail was read. The next read sees it. */ }
    }
  }
  return rows.sort((a,b) => a.file.localeCompare(b.file));
}

/** Activity older than this shows stale. A config error falls back to the default. */
function wedgeSecs(): number {
  try {
    return loadConfig().limits.wedgeThresholdSecs;
  } catch {
    return DEFAULT_LIMITS.wedgeThresholdSecs;
  }
}

/** A dispatch on disk: its lane, where it sits, its descriptor, and its sort time. */
interface DispatchOnDisk {
  lane: Lane;
  bucket: 'queued' | 'active' | 'done';
  d: Descriptor;
  /** Its record's mtime: the order's fallback when no real update is known (dispatch-order.ts). */
  sort: number;
}

function dispatchesOnDisk(): DispatchOnDisk[] {
  const rows: DispatchOnDisk[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    const dirs = laneDirs(lane);
    for (const id of pendingIds(lane)) {
      const d = readJson<Descriptor>(path.join(dirs.queue, `${id}.json`));
      if (d) rows.push({ lane, bucket: 'queued', d, sort: mtime(path.join(dirs.queue, `${id}.json`)) });
    }
    for (const id of activeIds(lane)) {
      const d = readJson<Descriptor>(path.join(dirs.active, id, 'descriptor.json'));
      if (d) rows.push({ lane, bucket: 'active', d, sort: mtime(path.join(dirs.active, id)) });
    }
    const done = listDir(dirs.done)
      .filter((f) => !f.startsWith('.'))
      .map((id) => ({ id, at: mtime(path.join(dirs.done, id)) }))
      .sort((a, b) => b.at - a.at);
    for (const { id, at } of done) {
      const d = readJson<Descriptor>(path.join(dirs.done, id, 'descriptor.json'));
      if (d) rows.push({ lane, bucket: 'done', d, sort: at });
    }
  }
  return rows;
}

/** One dispatch on disk, by id, in either lane. */
function dispatchOnDisk(id: string): DispatchOnDisk | undefined {
  for (const lane of ['work', 'chore'] as Lane[]) {
    const dirs = laneDirs(lane);
    const queued = path.join(dirs.queue, `${id}.json`);
    const q = readJson<Descriptor>(queued);
    if (q) return { lane, bucket: 'queued', d: q, sort: mtime(queued) };
    const a = readJson<Descriptor>(path.join(dirs.active, id, 'descriptor.json'));
    if (a) return { lane, bucket: 'active', d: a, sort: mtime(path.join(dirs.active, id)) };
    const d = readJson<Descriptor>(path.join(dirs.done, id, 'descriptor.json'));
    if (d) return { lane, bucket: 'done', d, sort: mtime(path.join(dirs.done, id)) };
  }
  return undefined;
}

function dispatchRow(r: DispatchOnDisk, hold: ReturnType<typeof readHold>, staleSecs: number, withMessages = false): Omit<GlassDispatch, 'prBadge' | 'prGate'> {
  const id = r.d.id;
  const log = readStatusLog(id, r.lane);
  const last = log.at(-1);
  const claim = r.bucket === 'active' ? readSessionClaim(id, r.lane) : undefined;
  const usageLimit = dispatchUsageLimit(id, r.lane);
  const evidence = readEvidence(id, r.lane);
  const inboxDir = path.join(laneDirs(r.lane).inbox, id);
  return {
    id,
    lane: r.lane,
    bucket: r.bucket,
    repo: r.d.repo,
    target: r.d.target,
    for: r.d.for,
    followUp: r.d.followUp,
    title: briefTitle(r.d.brief),
    brief: r.d.brief,
    attachments: r.d.attachments ?? [],
    messageAttachments: messageAttachments(inboxDir),
    ...(withMessages ? { messages: dispatchMessages(inboxDir) } : {}),
    // A queued descriptor with no log is waiting, not unknown; its time
    // is the queue time.
    // An active dispatch a trap claimed, with no log, is working since
    // the claim.
    verb: usageLimit ? 'limited' :
      r.bucket === 'queued' && log.length === 0
        ? ('queued' as const)
        : (last?.verb ?? (claim ? ('working' as const) : ('unknown' as const))),
    ...(last?.verb === 'failed' && last.note?.startsWith('budget:') ? { outOfTimeWorkSaved: true } : {}),
    // Held for free space: the note carries the reason.
    note: (usageLimit ? `Waiting on ${usageLimit.account} usage limit${usageLimit.resetAt ? ` · resets ${usageLimit.resetAt}` : ''}` : undefined) ?? (r.bucket === 'queued' && r.d.systemRepair?.trapWaitUntil && r.d.for
      ? `repair chore waits for ${r.d.for} until ${r.d.systemRepair.trapWaitUntil}` : undefined) ??
      (r.bucket === 'queued' && hold && r.d.for === undefined ? holdReason(hold) : undefined) ?? questionParkNote(id, r.lane, last) ?? last?.note,
    verbAt: last?.at ?? (r.bucket === 'queued' ? queuedAt(id, r.lane) : claim?.at),
    activity: r.bucket === 'active' ? activityView(readActivity(id, r.lane), staleSecs) : undefined,
    waiting: r.bucket === 'active' ? waitingView(last) : undefined,
    claimedBy: claim?.by,
    worker: evidence.worker,
    log,
    inbox: listDir(inboxDir)
      .filter((f) => f.endsWith('.msg'))
      .sort()
      .map((f) => fs.readFileSync(path.join(inboxDir, f), 'utf8').trim()),
    ...awaitingOf(id),
    evidence: Object.keys(evidence).length > 0 ? evidence : undefined,
    ...(r.bucket === 'queued' ? {} : worktreeView(id, r.lane)),
    ...(r.bucket === 'queued' ? {} : livenessView(id, r.lane)),
    // A trap's catch: the trap's own checkout. A headless dispatch: the
    // worktree it ran in, the origin's for a follow-up that reused it.
    transcript: claim
      ? transcriptPath(claim.harness, claim.worktree, claim.sessionId)
      : transcriptPath(evidence.harness, evidence.sessionId ? dispatchWorktree(id, r.lane).path : undefined, evidence.sessionId),
    // The last real update, never the directory's mtime: activity and liveness writes bump that every tick.
    sort: lastRealUpdateMs(dispatchUpdateTimes(id, r.lane, r.bucket, log), r.sort),
  };
}

function dispatchRows(): Array<Omit<GlassDispatch, 'prBadge' | 'prGate'>> {
  const hold = readHold();
  const staleSecs = wedgeSecs();
  return dispatchesOnDisk()
    .map((r) => dispatchRow(r, hold, staleSecs))
    .sort(compareByLastUpdate);
}

/**
 * One dispatch with everything its modal shows: `/data/dispatch/<id>`. Its
 * PR badges and gate are in its summary.
 */
export function dispatchDetail(id: string): Omit<GlassDispatch, 'prBadge' | 'prGate'> | undefined {
  const r = dispatchOnDisk(id);
  return r && dispatchRow(r, readHold(), wedgeSecs(), true);
}

function awaitingOf(id: string): Pick<GlassDispatch, 'awaitingReply'> {
  const e = awaitingReply(id);
  return e ? { awaitingReply: { sentAt: e.sentAt, from: e.from, line: e.line } } : {};
}

/**
 * Attention exactly as `man tend` derives it (the one place kinds are
 * decided), as the pet walks it (walkingAttention), plus the active
 * attentionKinds for the read-only line under the heading. A config error
 * surfaces on the page instead of failing /data.
 */
function attentionSnapshot(): { attention: TendAttention[]; landed: LandedCatch[]; attentionKinds: string[]; attentionError?: string } {
  try {
    const cfg = loadConfig();
    return { attention: walkingAttention(buildTendReport()), landed: landedCatches(cfg), attentionKinds: cfg.attentionKinds };
  } catch (err) {
    return { attention: [], landed: [], attentionKinds: [], attentionError: err instanceof Error ? err.message : String(err) };
  }
}

/** Every filed report, newest first, with its ack. Never its markdown: the modal fetches that. */
/** One report's row, as the Reports tab and the report page show it. */
export function reportRow(key: string): GlassReport | undefined {
  return reportRows().find((r) => r.key === key);
}

function reportRows(): GlassReport[] {
  const cfg = loadConfig();
  return listReports().map((r) => {
    const acked = reportAck(r);
    return {
      key: r.key,
      title: r.title,
      author: r.author,
      filedAt: r.filedAt,
      stateHash: r.stateHash,
      ...(acked ? { acked } : {}),
      ...(r.dispatch ? { dispatch: r.dispatch } : {}),
      ...(r.lane ? { lane: r.lane } : {}),
      ...(r.trap ? { trap: r.trap } : {}),
      ...(r.grounds ? { grounds: displayGrounds(r.grounds, cfg) } : {}),
      ...(r.repo ? { repo: r.repo } : {}),
      bytes: r.bytes,
      attachments: r.attachments,
      ...(r.renamed ? { renamed: r.renamed } : {}),
    };
  });
}

/** `/report/<key>` (the report's page) and `/report/<key>/meta` (its row as JSON). */
const REPORT_PAGE_RE = /^\/report\/([^/?#]+)(\/meta)?\/?$/;

/** Image types a report may serve. Anything else (an SVG, a script, HTML) is not served. */
const REPORT_IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * `/report/<key>/md` and `/report/<key>/files/<name>`: a report's markdown as
 * text, and an image from that report's own attachments by basename.
 * `/decision/<key>/files/<name>` serves any file from a decision's own
 * attachments directory (see serveDecisionFile). The key names a report or a
 * decision, never a path; a name with any path part is refused.
 */
export function serveReport(url: string, res: http.ServerResponse): boolean {
  const m = /^\/(report|decision)\/([^/?#]+)\/(md|files\/([^/?#]+))$/.exec(url.split('?')[0] ?? '');
  if (!m) return false;
  const headers = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-store' };
  const notFound = () => {
    res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  };
  let key: string, name: string | undefined;
  try {
    key = decodeURIComponent(m[2]!);
    name = m[4] !== undefined ? decodeURIComponent(m[4]) : undefined;
  } catch {
    notFound();
    return true;
  }
  const decision = m[1] === 'decision';
  // A decision's detail rides in the snapshot; only its images are served.
  if (decision && m[3] === 'md') return notFound(), true;
  if (m[3] === 'md') {
    const text = readReportMarkdown(key);
    if (text === undefined) return notFound(), true;
    res.writeHead(200, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    res.end(text);
    return true;
  }
  if (decision) return serveDecisionFile(key, name, res, headers), true;
  const file = name === undefined ? undefined : resolveReportFile(key, name);
  const type = file && REPORT_IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!file || !type) return notFound(), true;
  res.writeHead(200, { ...headers, 'content-type': type });
  res.end(fs.readFileSync(file));
  return true;
}

/**
 * One file from a decision card's own attachments directory, with the
 * content type its name gives. A file the card cannot preview (anything but
 * an image, text or Markdown) is sent as a download. An unknown key, an
 * unknown name, a path, or a symlink out of the directory is not found.
 */
function serveDecisionFile(key: string, name: string | undefined, res: http.ServerResponse, headers: Record<string, string>): void {
  const file = name === undefined ? undefined : resolveDecisionFile(key, name);
  let data: Buffer | undefined;
  try {
    // Read before sending headers, so a file culled meanwhile is not found too.
    if (file) data = fs.readFileSync(file);
  } catch {
    data = undefined;
  }
  if (!file || !data) {
    res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const stored = path.basename(file);
  res.writeHead(200, {
    ...headers,
    'content-type': attachmentContentType(stored),
    ...(attachmentPreviewKind(stored) ? {} : { 'content-disposition': attachmentDownloadDisposition(stored) }),
  });
  res.end(data);
}

/**
 * Trap id → name for every trap the page can show: each trap row, and every
 * `wt:<id>` a dispatch, a note, or a log line names. Ids with no known name
 * are left out.
 */
function trapNamesShown(
  traps: GlassTrap[],
  dispatches: GlassDispatch[],
  attention: { attention: TendAttention[]; landed: LandedCatch[] },
  names: (trapId: string) => string | undefined,
): Record<string, string> {
  const ids = new Set(traps.map((t) => t.trapId));
  const scan = (text: string | undefined) => {
    for (const m of (text ?? '').matchAll(TRAP_ADDRESS_RE)) ids.add(m[1]!);
  };
  for (const x of dispatches) {
    for (const v of [x.claimedBy, x.for, x.evidence?.deliveredTo, x.note]) scan(v);
    for (const e of x.log) scan(e.note);
  }
  for (const a of [...attention.attention, ...attention.landed]) scan(a.note);
  const out: Record<string, string> = {};
  for (const id of [...ids].sort()) {
    const name = traps.find((t) => t.trapId === id)?.name ?? names(id);
    if (name) out[id] = name;
  }
  return out;
}

/**
 * `/attachment/dispatch/<lane>/<id>/<name>` and `/attachment/trap/<id>/<name>`:
 * an image from a dispatch's or a trap's own attachments directory, by
 * basename. Nothing but an image in that directory is served.
 */
export function serveAttachment(url: string, res: http.ServerResponse): boolean {
  if (!url.startsWith('/attachment/')) return false;
  const m = /^\/attachment\/(?:dispatch\/(work|chore)\/([^/?#]+)|trap\/([^/?#]+))\/([^/?#]+)$/.exec(url.split('?')[0] ?? '');
  const headers = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-store' };
  if (!m) {
    res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return true;
  }
  let id: string, name: string;
  try {
    id = decodeURIComponent(m[2] ?? m[3]!);
    name = decodeURIComponent(m[4]!);
  } catch {
    id = '';
    name = '';
  }
  const dir = !/^[A-Za-z0-9-]{1,64}$/.test(id)
    ? undefined
    : m[1]
      ? dispatchAttachmentsDir(id, m[1] as Lane)
      : trapAttachmentsDir(id);
  const plain = name !== '' && !name.includes('\0') && name === path.basename(name) && name === path.win32.basename(name) && name !== '.' && name !== '..';
  const file = dir && plain ? path.join(dir, name) : undefined;
  const type = file && REPORT_IMAGE_TYPES[path.extname(file).toLowerCase()];
  let data: Buffer | undefined;
  try {
    // A symlink is not an attachment image. Read before sending headers so
    // a disappearing or unreadable file is a not-found response too.
    if (file && type && fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) data = fs.readFileSync(file);
  } catch {
    // The attachments may be culled while the glass is open.
  }
  if (!data || !type) {
    res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return true;
  }
  res.writeHead(200, { ...headers, 'content-type': type });
  res.end(data);
  return true;
}

/** Finished runs whose cards have left the glass; an unreadable run never fails /data. */
function glassRecentRuns(): Pick<GlassFullSnapshot, 'recentRuns'> {
  try {
    const runs = recentRuns();
    return runs.length ? { recentRuns: runs } : {};
  } catch {
    return {};
  }
}

/** The helms' open to-dos and their stale note; an unreadable file never fails /data. */
function glassTodos(): Pick<GlassFullSnapshot, 'todos' | 'todoNote'> {
  try {
    const todos = todoViews();
    const todoNote = todoStaleLine(todos);
    return { ...(todos.length > 0 ? { todos } : {}), ...(todoNote ? { todoNote } : {}) };
  } catch {
    return {};
  }
}

/** Everything the page renders; missing multi-PR records are refreshed once. */
/**
 * `local`: the snapshot goes to this machine's own glass page (a same-host
 * request), so starting cards may carry their start command and ticket.
 */
export function buildGlassSnapshot(options: { local?: boolean } = {}): GlassFullSnapshot {
  // Every trap's session lookup in this build shares one process table.
  return withProcessTable(() => buildSnapshot(options));
}
function buildSnapshot(options: { local?: boolean }): GlassFullSnapshot {
  reconcilePermissionCards();
  const cfg = loadConfig();
  refreshMissingDispatchPrs();
  const prRecords = readPrs();
  const recordsByUrl = new Map(prRecords.map((record) => [record.url, record]));
  const executor = readJson<{ heartbeat?: string; version?: string }>(executorPath());
  const workSlots = slotUsage('work');
  const helms = listHelms().map((h) => ({
    ...h,
    chat: helmChat(h, cfg),
    grounds: displayGrounds(h.grounds, cfg),
    session: h.sessionId.slice(0, 8),
    man: helmLabel(h),
    transcript: transcriptPath(h.harness, h.cwd, h.sessionId),
    desktopThread: (h.harness === 'codex' && !!codexDesktopThread(h.sessionId)) || undefined,
  }));
  const mergeView = readMergeView();
  // PR state per dispatch: the evidence badge (the shared derivation tend and
  // catch use) plus the merge view's gate verdict where pick has one.
  const dispatches: GlassDispatch[] = [...dispatchRows().map((x) => {
    const observation = recordsByUrl.get(x.evidence?.prUrl ?? x.evidence?.pr?.url ?? '') ??
      ((x.evidence?.prUrls?.length ?? 0) > 1 ? undefined : x.evidence?.pr);
    const pr = observation && ['OPEN', 'MERGED', 'CLOSED'].includes(observation.state) ? observation : undefined;
    const url = x.evidence?.prUrl ?? pr?.url;
    const open = mergeView?.open.find((p) => p.uuid === x.id || (url !== undefined && p.url === url));
    return {
      ...x,
      ...(x.evidence ? { evidence: { ...x.evidence, pr } } : {}),
      prBadge: pr ? { ...prBadge(pr), observedAt: pr.observedAt } : undefined,
      prGate: open?.gate,
    };
  }), ...hostedDispatches(cfg)];
  // The glass shows a failing watch's whole error cell (reason, exit code,
  // remedy, streak start) wherever it shows lastError — the same text as tend.
  const watches = listWatches().map((w) => (w.lastError ? { ...w, lastError: watchErrorCell(w) } : w));
  // PR records first (every observation, man-owned or not); evidence for PRs with none yet.
  const { prs, stacks } = deriveGlassPrs(
    dispatches.map((d) => ({ id: d.id, followUp: d.followUp, repoKey: d.repo, pr: d.evidence?.pr, prGate: d.prGate })),
    watches,
    prRecords,
    { readySettleSecs: cfg.readySettleSecs, now: Date.now() },
    () => githubViewer(),
  );
  // Your open PRs say how Merge when green would merge them, so its second tap can.
  for (const p of prs) if (p.mine && p.state === 'OPEN') p.mergeMethod = prMergeMethod(cfg, p.forgeRepo);
  // A dispatch with several PRs lists each, in stack order, with its state.
  for (const d of dispatches as GlassDispatch[]) {
    const urls = d.evidence?.prUrls;
    if (urls && urls.length > 1) d.prList = dispatchPrList(urls.filter((url) => recordsByUrl.get(url)?.state !== 'CLOSED'), prs, d.evidence?.prPositions);
    const ev = d.evidence;
    const head = ev && dispatchPrHead(dispatchPrUrls(ev), (url) => recordsByUrl.get(url) ?? (ev.pr?.url === url ? ev.pr : undefined), prs, d, ev.prPositions);
    if (head) d.prHead = head;
  }
  const allNotices = listNotices(Number.MAX_SAFE_INTEGER);
  const live = listTraps();
  // Historical traps: a stowed or ghosted registration is gone, but its mail
  // dir, notices, and delivery receipts survive — list those ids too so a
  // seat's story stays inspectable after sign-off.
  const reserved = listReservations();
  const requested = listRequests({ kind: 'trap-request', open: true });
  const liveIds = new Set([...live.map((t) => t.trapId), ...reserved.map((r) => r.trapId), ...requested.map((r) => r.id)]);
  const seenIds = new Set<string>();
  for (const f of listDir(laneDirs('work').inbox)) {
    const m = /^trap-(.+)$/.exec(f);
    if (m?.[1]) seenIds.add(m[1]);
  }
  for (const x of dispatches) {
    for (const v of [x.claimedBy, x.evidence?.deliveredTo, x.for]) {
      if (typeof v === 'string' && v.startsWith('wt:')) seenIds.add(v.slice(3));
    }
  }
  for (const n of allNotices) {
    if (n.kind.startsWith('trap-') && n.refId) seenIds.add(n.refId);
  }
  const names = trapNamer();
  const stats = readStats();
  for (const row of stats.perTrap) {
    const id = row.name.startsWith('wt:') ? row.name.slice(3) : trapIdForName(row.name);
    if (id) seenIds.add(id);
  }
  const catches = new Map(stats.perTrap.map((t) => [t.name, t.catches]));
  // Read once per snapshot, and only if a live Claude trap needs it.
  let claudeRead: { processes: ClaudeProcess[] | undefined } | undefined;
  const claudeProcesses = () => (claudeRead ??= { processes: readClaudeProcesses() }).processes;
  const rosterEntries = listRoster();
  const attach = (t: GlassTrap, registered: boolean, listening = false): GlassTrap => {
    const notices = allNotices.filter((n) => n.refId === t.trapId).reverse();
    const signed = notices.find((n) => n.kind === 'trap-signed-on');
    const roster = readRoster(t.trapId);
    // A departed registration retains the repo and folder already known to its roster.
    const repo = t.repo ?? roster?.repo;
    const name = t.name ?? names(t.trapId);
    const window = t.window ?? (!registered ? roster?.window : undefined);
    const link = t.link ?? (!registered ? roster?.link : undefined);
    const savedSession = t.sessionId ?? roster?.sessionId ?? signed?.by;
    // A trap that isn't live offers its session to resume, unless the session is another trap's.
    const sessionId = !registered && savedSession && sessionClaimedElsewhere(savedSession, t.trapId, { traps: live, roster: rosterEntries }) ? undefined : savedSession;
    const harness = t.harness ?? roster?.harness ?? (/\((claude|codex)(?:,| ·)/.exec(signed?.text ?? '')?.[1]);
    return {
      ...t,
      repo,
      worktree: t.worktree ?? roster?.worktree,
      rosterState: roster?.state,
      ...(roster?.configured ? { configured: roster.configured, cwd: roster.worktree } : {}),
      name,
      totalCatches: catches.get(name ?? `wt:${t.trapId}`) ?? 0,
      label: trapLabel({ trapId: t.trapId, name }),
      repoLabel: trapRepoLabel({ trapId: t.trapId, name, repo }),
      // A link that contradicts the trap's window (a vscode:// link on a
      // terminal session) is not shown; focus falls back to the window.
      window,
      attachCommand: registered ? tmuxAttachCommand(window, { onMachine: !!options.local, machine: machineName() }) : undefined,
      link: validSessionLink(link) && linkMismatch(link, window) === undefined ? link : undefined,
      ...(registered && harness === 'claude' ? trapLiveView(t, claudeProcesses()) : {}),
      sessionId,
      harness,
      usageLimit: harness ? trapUsageLimit({ harness, window, link, configured: roster?.configured }) : undefined,
      desktopThread: (harness === 'codex' && !!sessionId && !!codexDesktopThread(sessionId)) || undefined,
      live: registered,
      listening,
      messages: trapMessages(t.trapId),
      notices,
      catches: dispatches
        .filter((x) => x.claimedBy === `wt:${t.trapId}` || x.evidence?.deliveredTo === `wt:${t.trapId}` || x.for === `wt:${t.trapId}`)
        .map((x) => x.id),
    };
  };
  const traps = [
    ...live.map((t) => attach(t as GlassTrap, true, !!t.firstParkedAt && Date.now() - trapLastSeen(t) <= loadConfig().soak.ttlSecs * 1000)),
    ...reserved.map((r) =>
      attach(
        {
          trapId: r.trapId,
          name: r.name,
          repo: r.repo,
          harness: r.harness,
          starting: {
            reservedAt: r.reservedAt,
            deadline: r.deadline,
            ...(() => {
              const ticket = options.local ? readReservationTicket(r.trapId) : undefined;
              const repoPath = cfg.repos[r.repo]?.path;
              return ticket && repoPath ? { commands: trapStartCommands(repoPath, ticket, r.harness, r.remoteControlSince ? r.name : undefined) } : {};
            })(),
            ...(r.failedAt || Date.now() > (Date.parse(r.deadline) || 0)
              ? { failedAt: r.failedAt ?? r.deadline, reason: r.reason ?? `no session signed on by ${r.deadline}` }
              : {}),
          },
        } as GlassTrap,
        false,
      ),
    ),
    ...requested.map((r) => attach({ trapId: r.id, repo: String(r.payload.repo ?? ''), harness: String(r.payload.harness ?? ''), requested: { at: r.at } } as GlassTrap, false)),
    ...[...seenIds].filter((id) => !liveIds.has(id)).sort().map((id) => attach({ trapId: id } as GlassTrap, false)),
  ];
  const attention = attentionSnapshot();
  return {
    now: new Date().toISOString(),
    usageLimits: usageLimitGroups(),
    goals: visibleGoals(cfg),
    helmPasses: helmPassViews(cfg),
    version: lobstahVersion(),
    backends: backendViews(cfg),
    repoUrl: REPO_URL,
    reviewTools: reviewTools(cfg),
    daemon: executor ? { version: executor.version, heartbeat: executor.heartbeat } : undefined,
    slots: { headless: workSlots.headless, limit: loadConfig().limits.maxConcurrent, traps: workSlots.traps, parked: workSlots.parked },
    heavy: (() => {
      try {
        return heavyGlassView(Date.now(), cfg);
      } catch {
        return undefined;
      }
    })(),
    helms,
    traps,
    configuredTraps: configuredTrapViews(loadConfig()),
    stats: { catchesToday: stats.catchesToday, totalCatches: stats.totalCatches },
    trapNames: trapNamesShown(traps, dispatches, attention, names),
    // Dispatch progress is the helm's to act on; the glass lists it only when attentionKinds names it, as its attention walks.
    notices: (cfg.attentionKinds.includes('dispatch-progress') ? allNotices : allNotices.filter((n) => !progressNotice(n))).reverse(),
    repoKeys: Object.keys(cfg.repos),
    repoTraps: Object.keys(cfg.repos).map((repo) => {
      const inUse = [...new Map([...live, ...reserved].filter((trap) => trap.repo === repo).map((trap) => [trap.trapId, trap])).values()];
      const harnesses = new Map<string, number>();
      for (const trap of inUse) harnesses.set(trap.harness ?? '', (harnesses.get(trap.harness ?? '') ?? 0) + 1);
      return {
        repo,
        used: inUse.length,
        limit: cfg.repos[repo]!.traps,
        free: live.filter((trap) => trap.repo === repo && trapAvailability(trap).state === 'free').length,
        harnesses: [...harnesses].sort(([left], [right]) => left.localeCompare(right)).map(([harness, count]) => ({ harness, count })),
      };
    }),
    helmOn: liveHelms(cfg.helm.ttlSecs * 1000).length > 0,
    watches,
    dispatches,
    prs,
    stacks,
    ...attention,
    reports: reportRows(),
    reviews: glassReviews(reviewTools(cfg)),
    reviewSetup: reviewSetupView(),
    sessionGrants: listGrants().grants.filter(g => g.mode === 'session').map(({ callIds: _ids, ...g }) => g),
    standingGrants: listGrants().grants.filter(g => g.mode !== 'session').map(({ callIds: _ids, ...g }) => g),
    ...glassTodos(),
    mergeView,
    decisions: glassDecisions(),
    threads: threadSummaries(),
    ...glassRecentRuns(),
    runPasskeys: { ...runPasskeyStatus(), hosted: runPasskeyStatus(hostedPasskeysFile()).count },
    answerLimits: {
      maxBytes: attachmentLimit(),
      maxFiles: ANSWER_FILES_MAX,
      textMax: ANSWER_TEXT_MAX,
      extensions: [...ANSWER_EXTENSIONS],
    },
  };
}

/** The /data body: the snapshot slimmed for the poll (glass-poll.ts). */
export function glassPoll(local: boolean, snapshot: (o: { local?: boolean }) => GlassFullSnapshot = buildGlassSnapshot): PollBody {
  return pollBody(snapshot({ local }), Date.now());
}

/** A `/data/older` page as JSON. */
export function glassOlderJson(kind: GlassOlderKind, offset: number, limit: number, snapshot: (o: { local?: boolean }) => GlassFullSnapshot = buildGlassSnapshot): string {
  return JSON.stringify(olderPage(snapshot({ local: false }), kind, offset, limit, Date.now()));
}

/** A `/data/dispatch/<id>` body as JSON, or null when there is no such dispatch. */
export function glassDispatchJson(id: string, snapshot?: (o: { local?: boolean }) => GlassFullSnapshot): string | null {
  const x = snapshot ? snapshot({ local: false }).dispatches.find((d) => d.id === id) : dispatchDetail(id) ?? hostedDispatches(loadConfig()).find((d) => d.id === id);
  return x ? JSON.stringify(x) : null;
}

/** `/data/dispatch/<id>`: a dispatch id is a uuid or another short safe name. */
const DISPATCH_DETAIL_RE = /^\/data\/dispatch\/([A-Za-z0-9-]{1,64})$/;
const OLDER_KINDS: readonly GlassOlderKind[] = ['dispatches', 'notices', 'prs'];

/**
 * The page itself: built from apps/cli/glass (index.html and the TypeScript
 * under src/) and the shared packages/glass-ui (glass.css and the components
 * both glasses use) by scripts/build-glass.mjs into one self-contained
 * HTML string — CSS and JS inlined, nothing else to serve.
 */
const PAGE = GLASS_PAGE;

/**
 * The page's Content-Security-Policy. Its one inline script runs by hash;
 * its inline stylesheet and style attributes are allowed. Images load from
 * the glass, data and blob URLs (pasted files), and https (a card's remote
 * images). Fetches and the manifest stay on the glass itself.
 */
export function glassPageCsp(page: string): string {
  const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? '';
  const hash = createHash('sha256').update(script, 'utf8').digest('base64');
  return [
    "default-src 'none'",
    `script-src 'sha256-${hash}'`,
    "style-src 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

/** The headers the page is served with. */
const PAGE_HEADERS = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': glassPageCsp(PAGE) };

/** Serve the glass on 127.0.0.1. Returns the listening server. */
export function serveGlass(
  port: number,
  options: {
    focus?: (reg: TrapRegistration) => Promise<FocusResult>;
    snapshot?: (options?: { local?: boolean }) => GlassFullSnapshot;
    presence?: GlassPresence;
    /** Read a fresh PR description with this server's forge sign-in. */
    prDetails?: typeof readPrDetails;
    /** Run-card challenges this server issued (tests share one to sign them). */
    runChallenges?: RunChallenges;
    runWindows?: RunWindows;
    /** A phone's hosted-glass passkeys and the pending pairing (tests); ~/.lobstah/run by default. */
    hostedPasskeysFile?: string;
    pairingFile?: string;
    /** Chris's go-ahead to store a run passkey, asked outside the browser; resolves to a refusal reason. */
    confirmPasskeyRegistration?: () => Promise<string | undefined>;
    /** Where run passkeys are kept (tests). */
    passkeysFile?: string;
    /** The runs this server starts (tests read them). */
    runs?: RunRegistry;
    /** How recorded submissions are delivered: `lobstah glass deliver` by default (glass-delivery.ts). */
    deliver?: DeliveryRunner;
  } = {},
): http.Server {
  const runChallenges = options.runChallenges ?? new RunChallenges();
  const runWindows = options.runWindows ?? new RunWindows();
  const runs = options.runs ?? new RunRegistry();
  const confirmWithMacPassword = macPasswordGate();
  const presence = options.presence ?? new GlassPresence();
  const snapshot = options.snapshot ?? buildGlassSnapshot;
  // A caller's own snapshot function runs here; the default builds on the snapshot thread.
  const thread = options.snapshot ? undefined : startSnapshotThread();
  // A delivered answer or message shows on the next poll.
  const delivery = startSubmissionDelivery({ run: options.deliver, onSettled: () => thread?.invalidate() });
  pruneSettledSubmissions();
  // What an earlier glass recorded and did not deliver.
  if (pendingSubmissions().length > 0) delivery.kick();
  const logged = new Set<string>();
  const focusToken = randomBytes(32).toString('hex');
  // In every ETag: a restarted glass (a new page token) never matches an old one.
  const instance = randomBytes(6).toString('base64url');
  const icon = assetPath('favicon.png') ?? assetPath('lob-star.png');
  const lob = assetPath('lob.png');
  const sprite = assetPath('lob-sprite.png');
  const star = assetPath('star.png');
  // A compiled binary carries no asset files; the favicon degrades to the
  // emoji mark instead of a broken tab icon.
  const fallbackIcon = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>\u{1F99E}</text></svg>`;
  /** The port this server listens on. */
  const ownPort = () => {
    const address = server.address();
    return typeof address === 'object' && address ? address.port : port;
  };
  /** This server's canonical address. */
  const ownHost = () => `127.0.0.1:${ownPort()}`;
  /**
   * A Host header naming this server: 127.0.0.1 or localhost on its own port.
   * localhost is the WebAuthn relying party a run card's passkey needs (an IP
   * can't be one); any other name, a rebound domain included, is refused.
   */
  const isOwnHost = (host: string | undefined): host is string => host === ownHost() || host === `localhost:${ownPort()}`;
  /** Same host, same origin, and this server's page token: the only writes the glass accepts. */
  const authorized = (req: http.IncomingMessage, header: string): boolean => {
    const supplied = req.headers[header];
    const token = typeof supplied === 'string' ? supplied : '';
    return (
      isOwnHost(req.headers.host) &&
      req.headers.origin === `http://${req.headers.host}` &&
      token.length === focusToken.length &&
      timingSafeEqual(Buffer.from(token), Buffer.from(focusToken))
    );
  };
  /**
   * Record a page's answer, message or card view, and reply as soon as the
   * record is on disk. `lobstah glass deliver` applies it after the reply
   * (glass-submissions.ts); the page asks /api/submissions/<id> how it went.
   * The same id sent again answers with the first record's state.
   */
  const submit = (kind: SubmissionKind, id: string, payload: unknown, reply: (status: number, result: unknown) => void): void => {
    if (!SUBMISSION_ID.test(id)) return reply(400, { ok: false, reason: 'Reload the page and try again.' });
    const known = readSubmissionStatus(id);
    if (known) return reply(...submissionReply(known));
    let checked: Record<string, unknown>;
    try {
      checked = checkSubmission(kind, payload);
    } catch (error) {
      const refused = error instanceof SubmissionRefused ? error : new SubmissionRefused('The request was refused.', 400);
      return reply(refused.status, { ok: false, submission: id, state: 'failed', reason: refused.message });
    }
    recordSubmission({ id, kind, payload: checked, source: 'glass', at: new Date().toISOString() }).then(
      ({ status }) => {
        reply(...submissionReply(status));
        delivery.kick();
      },
      () => reply(500, { ok: false, submission: id, state: 'failed', reason: kind === 'decision-answer' ? 'The answer could not be stored.' : 'The message could not be saved' }),
    );
  };
  /** Same host, this page's token, and no other site's Origin: who may read a submission's state. */
  const pageReader = (req: http.IncomingMessage): boolean => {
    const supplied = req.headers['x-lobstah-token'];
    const token = typeof supplied === 'string' ? supplied : '';
    return (
      isOwnHost(req.headers.host) &&
      (req.headers.origin === undefined || req.headers.origin === `http://${req.headers.host}`) &&
      token.length === focusToken.length &&
      timingSafeEqual(Buffer.from(token), Buffer.from(focusToken))
    );
  };
  /** Raise one live trap's window: the local page's ↗ Open, and the hosted glass's when it runs on this machine. */
  const focusTrap = (trapId: string, reply: (status: number, result: unknown) => void): void => {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(trapId)) return reply(400, { focused: false, reason: 'Invalid trap id' });
    const reg = liveTrap(trapId);
    if (!reg) return reply(409, { focused: false, reason: 'Trap is not live' });
    void (options.focus ?? ((trap: TrapRegistration) => focusRegistration(trap, { openTerminal: true })))(reg)
      .then((result) => reply(result.focused ? 200 : 409, result))
      .catch(() => reply(500, { focused: false, reason: 'Window focus failed' }));
  };
  /**
   * The hosted glass's two loopback calls, for its one origin only (the one
   * the wharf named to this machine's mirror): the probe, which answers this
   * mirror's id and a focus-only token, and focus with that token. The token
   * opens nothing else: every other write here needs this page's own origin.
   */
  const mirrorFocusToken = randomBytes(32).toString('hex');
  const mirrorFocus = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('vary', 'Origin');
    const status = readMirrorStatus();
    let named: string | undefined;
    try { named = loadConfig().glass.mirror; } catch { named = undefined; } // a broken config mirrors nothing
    const mirrored = status && named === status.wharf ? status : undefined;
    const origin = req.headers.origin;
    if (!mirrored?.glass || !mirrored.id || origin !== mirrored.glass || req.headers.host !== ownHost()) {
      req.resume();
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Not this machine’s hosted glass.' }));
      return;
    }
    // A public page reaching a loopback address: the browser asks first (CORS and private network access).
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-headers', 'x-lobstah-focus-token');
    res.setHeader('access-control-allow-methods', 'GET, POST');
    res.setHeader('access-control-allow-private-network', 'true');
    res.setHeader('access-control-max-age', '600');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const reply = (code: number, result: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
    };
    if (req.url === '/api/mirror/probe') {
      if (req.method !== 'GET') return reply(405, { ok: false, reason: 'GET required' });
      return reply(200, { ok: true, mirror: mirrored.id, token: mirrorFocusToken, windowFocus: process.platform === 'darwin' });
    }
    if (req.method !== 'POST') return reply(405, { focused: false, reason: 'POST required' });
    const supplied = req.headers['x-lobstah-focus-token'];
    const token = typeof supplied === 'string' ? supplied : '';
    if (token.length !== mirrorFocusToken.length || !timingSafeEqual(Buffer.from(token), Buffer.from(mirrorFocusToken)) ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'] !== undefined) {
      req.resume();
      return reply(403, { focused: false, reason: 'Focus request was not authorized' });
    }
    return focusTrap(req.url!.slice('/api/mirror/focus/'.length), reply);
  };
  const handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    res.setHeader('Server', `lobstah-glass/${lobstahVersion()}`);
    if (req.url === '/requests') {
      res.setHeader('cache-control', 'no-store');
      const reply = (status: number, result: unknown) => {
        if (res.headersSent) return;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      };
      if (req.method !== 'POST') return reply(405, { ok: false, reason: 'POST required.' });
      if (!authorized(req, 'x-lobstah-token')) {
        req.resume();
        return reply(403, { ok: false, reason: 'Request was not authorized.' });
      }
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
        req.resume();
        return reply(415, { ok: false, reason: 'JSON required.' });
      }
      const cap = requestBodyCap();
      if (Number(req.headers['content-length'] ?? NaN) > cap) {
        req.resume();
        return reply(413, { ok: false, reason: 'The request is too large.' });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let refused = false;
      req.on('data', (chunk: Buffer) => {
        if (refused) return;
        size += chunk.length;
        if (size <= cap) return void chunks.push(chunk);
        refused = true;
        chunks.length = 0;
        reply(413, { ok: false, reason: 'The request is too large.' });
      });
      req.on('end', () => {
        if (refused) return;
        let body: { kind?: unknown; payload?: unknown };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof body;
        } catch {
          return reply(400, { ok: false, reason: 'Invalid JSON.' });
        }
        const kindMax = typeof body?.kind === 'string' ? REQUEST_KIND_MAX_BYTES.get(body.kind) : undefined;
        // A mirror boat's daemon carries out on this glass what a person did on the hosted glass, and says so.
        // The header counts only on a request this glass already authorized with its own page token.
        const source: AnswerSource = req.headers['x-lobstah-relay'] === 'wharf' ? 'wharf' : 'glass';
        if (kindMax !== undefined && size > kindMax) return reply(413, { ok: false, reason: 'The request is too large.' });
        // This glass's own page names its answers, messages and card views: they are recorded and delivered after the reply.
        const submission = (body.payload as { submission?: unknown } | null | undefined)?.submission;
        if (source === 'glass' && typeof submission === 'string' && (SUBMISSION_KINDS as readonly unknown[]).includes(body.kind)) {
          return submit(body.kind as SubmissionKind, submission, body.payload, reply);
        }
        // One switch per kind: each kind validates and stores its own payload.
        switch (body?.kind) {
          case 'thread-seen':
          case 'thread-notice-dismiss':
          case 'thread-start':
          case 'thread-post':
          case 'thread-reopen': {
            try {
              if (!body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) throw new ThreadError('Enter a message');
              const payload = body.payload as Record<string, unknown>;
              if (body.kind === 'thread-seen' || body.kind === 'thread-notice-dismiss') {
                if (typeof payload.id !== 'string') throw new ThreadError('Choose a conversation');
                const item = body.kind === 'thread-seen' ? markThreadResponsesSeen(payload.id, payload.through) : dismissThreadNotice(payload.id, payload.through);
                return reply(200, { ok: true, item: threadView(item) });
              }
              if (body.kind === 'thread-reopen') {
                if (typeof payload.id !== 'string') throw new ThreadError('Choose a conversation');
                return reply(200, { ok: true, item: threadView(reopenThread(payload.id)) });
              }
              const message = decisionAnswerRequest({ ...payload, key: 'decision:00000000' });
              if (body.kind === 'thread-post') {
                if (typeof payload.id !== 'string') throw new ThreadError('Choose a conversation');
                return reply(201, { ok: true, item: threadView(postThread(payload.id, { text: message.text, uploads: message.uploads, maxBytes: attachmentLimit() })) });
              }
              if (payload.grounds !== undefined && typeof payload.grounds !== 'string') throw new ThreadError('Choose a grounds');
              if (payload.about !== undefined && typeof payload.about !== 'string') throw new ThreadError('Choose a dispatch');
              const config = loadConfig();
              const grounds = displayGrounds(resolveGrounds(config, payload.grounds as string | undefined).name, config);
              return reply(201, { ok: true, item: threadView(startThread({ grounds, text: message.text, uploads: message.uploads, maxBytes: attachmentLimit(), about: payload.about as string | undefined })) });
            } catch (error) {
              return reply(error instanceof ThreadError || error instanceof DecisionError ? error.status : 400, { ok: false, reason: error instanceof Error ? error.message : 'The message could not be saved' });
            }
          }
          // Glass settings are read-only, including requests with a valid page token.
          case 'helm-chat':
          case 'review-mode':
            return reply(403, { ok: false, reason: 'Settings are read-only in glass.' });
          case 'helm-pass-request': {
            const { grounds } = (body.payload ?? {}) as { grounds?: unknown };
            if (typeof grounds !== 'string' || grounds.length > 200) return reply(400, { ok: false, reason: 'The request was refused.' });
            try {
              const scope = resolveGrounds(loadConfig(), grounds);
              const requested = requestHelmPass(scope.name);
              return reply(200, { ok: true, requestedAt: requested.at });
            } catch (error) {
              return reply(400, { ok: false, reason: error instanceof Error ? error.message : 'The request was refused.' });
            }
          }
          case 'todo-schedule': {
            // Set or move a todo's time from its row. No helm gate, the same as answering a card.
            const { grounds, id, until } = (body.payload ?? {}) as { grounds?: unknown; id?: unknown; until?: unknown };
            if (typeof grounds !== 'string' || grounds.length > 200 || !Number.isInteger(id) || (id as number) < 1 || typeof until !== 'string' || until.length > 200) {
              return reply(400, { ok: false, reason: 'A todo and a time are required.' });
            }
            try {
              const now = Date.now();
              const timezone = helmTimezone();
              const todo = snoozeTodo(grounds, id as number, parseTodoUntil(until, now, timezone), now);
              return reply(200, { ok: true, id: todo.id, dueAt: todo.dueAt, due: formatTodoTime(todo.dueAt!, timezone) });
            } catch (err) {
              if (err instanceof TodoError) return reply(400, { ok: false, reason: err.message });
              return reply(500, { ok: false, reason: 'The time could not be stored.' });
            }
          }
          case 'checklist-tick': {
            const payload = body.payload as { key?: unknown; item?: unknown; checked?: unknown } | undefined;
            if (!payload || typeof payload.key !== 'string' || payload.key.length > 200 || typeof payload.item !== 'string' || payload.item.length > 80 || typeof payload.checked !== 'boolean')
              return reply(400, { ok: false, reason: 'A document key, task identity and checked state are required.' });
            try { return reply(200, { ok: true, ...setChecklistTick(payload.key, payload.item, payload.checked) }); }
            catch (error) {
              return reply(error instanceof ChecklistError ? error.status : 500, { ok: false, reason: error instanceof ChecklistError ? error.message : 'The checklist could not be stored.' });
            }
          }
          case 'decision-answer': {
            try {
              const { key, ...answer } = decisionAnswerRequest(body.payload);
              const { decision, answer: stored } = answerKey(key, { ...answer, by: source });
              return reply(201, { ok: true, id: stored.request, key: decision.key });
            } catch (err) {
              if (err instanceof DecisionError) return reply(err.status, { ok: false, reason: err.message });
              return reply(500, { ok: false, reason: 'The answer could not be stored.' });
            }
          }
          case 'permissions-proposal-preview':
          case 'permissions-proposal-answer': {
            // A dedicated browser action under the existing glass Origin/page-token trust model.
            const payload = body.payload as { key?: unknown; selected?: unknown; option?: unknown; diffHash?: unknown } | undefined;
            if (!payload || typeof payload.key !== 'string' || !/^decision:[a-f0-9]{8}$/.test(payload.key))
              return reply(400, { ok: false, reason: 'A permissions proposal key is required.' });
            try {
              if (body.kind === 'permissions-proposal-preview')
                return reply(200, { ok: true, ...previewPermissionsProposal(payload.key, payload.selected) });
              return reply(201, { ok: true, ...answerPermissionsProposal(payload.key, payload.option, payload.selected, payload.diffHash) });
            } catch (error) {
              if (error instanceof DecisionError) return reply(error.status, { ok: false, reason: error.message });
              return reply(400, { ok: false, reason: error instanceof Error ? error.message : 'The permissions proposal could not be applied.' });
            }
          }
          case 'decision-viewed': {
            // The decision modal showed it: record the first view. No request, no wake.
            const key = (body.payload as { key?: unknown } | undefined)?.key;
            if (typeof key !== 'string' || key.length > 120) return reply(400, { ok: false, reason: 'A decision key is required.' });
            try {
              const viewed = viewKey(key);
              return reply(200, { ok: true, ...viewed });
            } catch (err) {
              if (err instanceof DecisionError) return reply(err.status, { ok: false, reason: err.message });
              return reply(500, { ok: false, reason: 'The view could not be stored.' });
            }
          }
          case 'report-viewed': {
            // The report page showed it: ack this filing. No request, no wake.
            const key = (body.payload as { key?: unknown } | undefined)?.key;
            if (typeof key !== 'string' || !key.startsWith('report:') || key.length > 200) return reply(400, { ok: false, reason: 'A report key is required.' });
            try {
              const viewed = viewReport(key);
              return viewed ? reply(200, { ok: true, ...viewed }) : reply(404, { ok: false, reason: `No report ${key}.` });
            } catch {
              return reply(500, { ok: false, reason: 'The view could not be stored.' });
            }
          }
          case 'grant-revoke': {
            const id = (body.payload as { id?: unknown } | undefined)?.id;
            if (typeof id !== 'string' || !/^g-[a-f0-9]+$/.test(id)) return reply(400, { ok: false, reason: 'A grant id is required.' });
            try { revokeGrant(id, 'glass'); return reply(200, { ok: true }); }
            catch (err) { return reply(400, { ok: false, reason: err instanceof Error ? err.message : String(err) }); }
          }
          case 'review-decision-answer': {
            const payload = body.payload as Record<string, unknown> | undefined;
            if (!payload || typeof payload.key !== 'string' || payload.key.length > 200 ||
                typeof payload.roundId !== 'string' || typeof payload.headSha !== 'string' || typeof payload.draftedAt !== 'string' || typeof payload.decisionId !== 'string' ||
                (payload.answer !== null && (typeof payload.answer !== 'object' || !payload.answer)))
              return reply(400, { ok: false, reason: 'Choose a decision in the current draft.' });
            const why = answerReviewDecision(payload.key, { roundId: payload.roundId, headSha: payload.headSha, draftedAt: payload.draftedAt }, payload.decisionId, payload.answer as import('@lobstah/core').ReviewDecisionAnswer | null);
            return why ? reply(409, { ok: false, reason: why }) : reply(200, { ok: true, key: payload.key });
          }
          case 'review-skip':
          case 'review-seen':
          case 'review-approve-anyway':
          case 'review-approve':
          case 'review-request-changes':
          case 'review-comment':
          case 'review-dismiss':
          case 'review-mute':
          case 'review-unmute':
          case 'review-draft':
          case 'review-new':
          case 'review-redraft': {
            // On-demand jobs follow the repo's current draft/publish setting.
            const key = (body.payload as { key?: unknown } | undefined)?.key;
            if (typeof key !== 'string' || !key.startsWith('review:') || key.length > 200) return reply(400, { ok: false, reason: 'A review key is required.' });
            if (body.kind === 'review-seen') { const ok = markReviewSeen(key); return reply(ok ? 200 : 404, { ok }); }
            if (body.kind !== 'review-mute' && body.kind !== 'review-unmute') acknowledgeReview(key);
            const current = readReview(key);
            if (body.kind === 'review-skip' && current && latestRound(current)?.state === 'posted') return reply(200, { ok: true });
            const event = body.kind === 'review-approve' ? 'APPROVE' : body.kind === 'review-request-changes' ? 'REQUEST_CHANGES' : body.kind === 'review-comment' ? 'COMMENT' : undefined;
            // glass.log keeps why a post did not go out, with the network cause when GitHub gave no response.
            const posted = (out: PostResult): string | undefined => {
              if (out.posted) return undefined;
              console.error(`lobstah glass: ${body.kind} ${key} not posted: ${reviewFailureLogText(out)}`);
              return out.why;
            };
            const act = body.kind === 'review-approve-anyway' ? postReview(key, { by: 'glass', approveAnyway: true }).then(posted)
              : event ? postReview(key, { by: 'glass', event }).then(posted)
              : body.kind === 'review-mute' ? Promise.resolve(muteReview(key)).then((out) => typeof out === 'string' ? out : undefined)
              : body.kind === 'review-unmute' ? Promise.resolve(unmuteReview(key)).then((out) => typeof out === 'string' ? out : undefined)
              : body.kind === 'review-new' ? Promise.resolve().then(() => requestNewReview(key))
              : ['review-dismiss', 'review-skip'].includes(body.kind) ? dismissReviewRound(key, 'glass') : body.kind === 'review-draft' ? draftReviewOnDemand(key) : redraftReviewRound(key);
            void act.then(
              (why) => (why ? reply(409, { ok: false, reason: why }) : reply(200, { ok: true, key })),
              (err: unknown) => {
                console.error(`lobstah glass: ${body.kind} ${key} failed: ${err instanceof Error ? err.message : String(err)}`);
                reply(500, { ok: false, reason: 'The review could not be changed.' });
              },
            );
            return;
          }
          case 'pr-merge': {
            const payload = body.payload as { key?: unknown; cancel?: unknown } | undefined;
            const key = payload?.key;
            if (typeof key !== 'string' || !/^pr:[^\s]{1,300}$/.test(key)) return reply(400, { ok: false, reason: 'A PR key is required.' });
            if (payload?.cancel === true) return reply(200, { ok: true, key, cancelled: cancelPrMerge(key) });
            try {
              // The decision cards it answered, so the page shows them answered without waiting for a poll.
              let answered: string[] = [];
              const request = requestPrMerge(key, req.headers['x-lobstah-relay'] === 'wharf' ? 'wharf' : 'glass', {
                onAnswered: (answers) => { answered = answers.map((answer) => answer.key); },
              });
              return reply(200, { ok: true, key, method: request.method, ...(answered.length ? { answered } : {}) });
            } catch (error) {
              if (error instanceof PrMergeRefused) return reply(error.status, { ok: false, reason: error.message });
              return reply(500, { ok: false, reason: 'The merge request could not be stored.' });
            }
          }
          case 'stack-merge': {
            const payload = body.payload as { stack?: unknown; cancel?: unknown } | undefined;
            const stack = payload?.stack;
            if (typeof stack !== 'string' || !/^pr:[^\s]{1,300}$/.test(stack)) return reply(400, { ok: false, reason: 'A stack is required.' });
            if (payload?.cancel === true) {
              const cancelled = cancelStackMerge(stack);
              return cancelled === 'merging'
                ? reply(409, { ok: false, reason: "GitHub is already merging it, so it can't be cancelled." })
                : reply(200, { ok: true, stack, cancelled: cancelled === 'cancelled' });
            }
            try {
              const request = requestStackMerge(stack, req.headers['x-lobstah-relay'] === 'wharf' ? 'wharf' : 'glass');
              return reply(200, { ok: true, stack, method: request.method });
            } catch (error) {
              if (error instanceof PrMergeRefused) return reply(error.status, { ok: false, reason: error.message });
              return reply(500, { ok: false, reason: 'The stack merge request could not be stored.' });
            }
          }
          case 'pr-ack':
          case 'attention-ack': {
            // Ack only the states this page showed, never a newer state. A PR group's
            // ack (pr-ack) names PR and stack items only; a lob click (attention-ack)
            // names the one item it walked, of any kind the pet walks.
            const prOnly = body.kind === 'pr-ack';
            const items = (body.payload as { items?: unknown } | undefined)?.items;
            if (!Array.isArray(items) || items.length > (prOnly ? 1000 : 1) || items.some((i) =>
              !i || typeof i.key !== 'string' || (prOnly && !/^(pr:|stack:)/.test(i.key)) || i.key.length > 300 ||
              typeof i.stateHash !== 'string' || i.stateHash.length > 200))
              return reply(400, { ok: false, reason: prOnly ? 'PR or stack attention states are required.' : 'One attention item and its state are required.' });
            void (async () => {
              const standing = walkingAttention(buildTendReport());
              const acked: WalkingAck[] = [];
              for (const item of items as Array<{ key: string; stateHash: string }>) {
                const a = standing.find((a) => a.key === item.key && a.stateHash === item.stateHash && (!prOnly || a.kind.startsWith('pr:') || a.kind === 'stack-ready'));
                if (a) acked.push(await ackWalkingItem(a, 'glass'));
              }
              return acked;
            })().then(
              (acked) => reply(200, { ok: true, acked }),
              () => reply(500, { ok: false, reason: 'The acknowledgments could not be stored.' }),
            );
            return;
          }
          case 'run-passkey-challenge':
          case 'run-passkey-register':
          case 'run-challenge':
          case 'run':
          case 'run-output':
          case 'run-stop':
          case 'run-dismiss':
          case 'run-line':
          case 'run-pair-challenge':
          case 'run-pair-register': {
            if (!isRunRequestKind(body.kind)) return reply(400, { ok: false, reason: 'Unknown run request.' });
            void handleRunRequest(body.kind, body.payload, {
              origin: `http://${req.headers.host}`,
              challenges: runChallenges,
              windows: runWindows,
              relayed: req.headers['x-lobstah-relay'] === 'wharf',
              confirmRegistration: options.confirmPasskeyRegistration ?? confirmWithMacPassword,
              ...(options.passkeysFile ? { passkeysFile: options.passkeysFile } : {}),
              ...(options.hostedPasskeysFile ? { hostedPasskeysFile: options.hostedPasskeysFile } : {}),
              ...(options.pairingFile ? { pairingFile: options.pairingFile } : {}),
              runs,
              maxBytes: attachmentLimit(),
            }).then(
              (r) => reply(r.status, r.body),
              () => reply(500, { ok: false, reason: 'The run request failed.' }),
            );
            return;
          }
          case 'helm-request': {
            // Only the mirror relays a Slack message from its wharf; this glass's own page never makes one.
            if (source !== 'wharf') return reply(403, { ok: false, reason: 'Only the wharf relays helm requests.' });
            const taken = takeSlackRequest(loadConfig(), body.payload);
            return reply(taken.status, taken.body);
          }
          case 'trap-request': {
            const error = trapRequestError(body.payload, Object.keys(loadConfig().repos));
            if (error) return reply(400, { ok: false, reason: `Invalid trap request: ${error}.` });
            const { repo, harness } = body.payload as { repo: string; harness: string };
            const request = writeRequest('trap-request', { repo, harness }, 'glass');
            return reply(201, { ok: true, id: request.id });
          }
          default:
            return reply(400, { ok: false, reason: 'Unknown request kind.' });
        }
      });
      req.on('error', () => reply(400, { ok: false, reason: 'The request failed.' }));
      return;
    }
    if (req.url?.startsWith('/api/submissions/')) {
      // A page asks how its answer, message or card view went. `?wait=<ms>` (up to 10 s) answers once it settles.
      res.setHeader('cache-control', 'no-store');
      req.resume();
      const reply = (status: number, result: unknown) => {
        if (res.headersSent) return;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      };
      if (req.method !== 'GET') return reply(405, { ok: false, reason: 'GET required.' });
      if (!pageReader(req)) return reply(403, { ok: false, reason: 'Request was not authorized.' });
      const url = new URL(req.url, 'http://glass');
      const id = url.pathname.slice('/api/submissions/'.length);
      if (!SUBMISSION_ID.test(id)) return reply(404, { ok: false, reason: 'No such submission.' });
      const waitMs = Math.max(0, Math.min(10_000, Number(url.searchParams.get('wait') ?? 0) || 0));
      void delivery.settled(id, waitMs).then((status) => (status ? reply(...submissionReply(status)) : reply(404, { ok: false, reason: 'No such submission.' })));
      return;
    }
    if (req.url?.split('?')[0] === '/api/presence') {
      // A glass page's poll or heartbeat, and its pagehide beacon. Same host
      // and same origin only: another site can neither fake a page nor read
      // what is queued for one.
      res.setHeader('cache-control', 'no-store');
      req.resume();
      const reply = (status: number, result: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      };
      if (req.method !== 'POST') return reply(405, { ok: false, reason: 'POST required.' });
      if (!isOwnHost(req.headers.host) || req.headers.origin !== `http://${req.headers.host}`) {
        return reply(403, { ok: false, reason: 'Presence was not authorized.' });
      }
      const q = new URL(req.url, 'http://glass').searchParams;
      const page = q.get('page') ?? '';
      const vis = q.get('vis');
      if (!PAGE_ID_RE.test(page) || (vis !== 'visible' && vis !== 'hidden' && vis !== 'gone')) {
        return reply(400, { ok: false, reason: 'Invalid presence.' });
      }
      if (vis === 'gone') {
        presence.gone(page);
        return reply(200, { ok: true, show: null });
      }
      return reply(200, { ok: true, show: presence.seen(page, vis === 'visible', req.headers['user-agent'] ?? '', q.get('app') === '1') });
    }
    if (req.url === '/api/show') {
      // Local only: the pet and the CLI, never a web page. The secret lives in
      // a user-only file; a browser always sends Origin on a POST, so any
      // request that carries one is refused.
      res.setHeader('cache-control', 'no-store');
      const reply = (status: number, result: unknown) => {
        if (res.headersSent) return;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      };
      if (req.method !== 'POST') {
        req.resume();
        return reply(405, { delivered: false, reason: 'POST required.' });
      }
      if (
        // Not a page's route: the pet and the CLI call 127.0.0.1, so localhost is refused here.
        req.headers.host !== ownHost() ||
        req.headers.origin !== undefined ||
        !showSecretMatches(req.headers['x-lobstah-show-secret']) ||
        !/^application\/json\b/.test(req.headers['content-type'] ?? '')
      ) {
        req.resume();
        return reply(403, { delivered: false, reason: 'Show request was not authorized.' });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= 4096) chunks.push(chunk);
      });
      req.on('end', () => {
        if (size > 4096) return reply(413, { delivered: false, reason: 'The request is too large.' });
        let hash: unknown;
        let app: unknown;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { hash?: unknown; app?: unknown };
          hash = body?.hash;
          app = body?.app;
        } catch {
          return reply(400, { delivered: false, reason: 'Invalid JSON.' });
        }
        if (!validShowHash(hash)) return reply(400, { delivered: false, reason: 'Invalid hash.' });
        if (app !== undefined && typeof app !== 'boolean') return reply(400, { delivered: false, reason: 'Invalid app selector.' });
        reply(200, presence.show(hash, app === true));
      });
      req.on('error', () => reply(400, { delivered: false, reason: 'The request failed.' }));
      return;
    }
    if (req.url?.startsWith('/api/focus/')) {
      res.setHeader('cache-control', 'no-store');
      const reply = (status: number, result: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      };
      if (req.method !== 'POST') return reply(405, { focused: false, reason: 'POST required' });
      if (
        !authorized(req, 'x-lobstah-focus-token') ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') ||
        req.headers['transfer-encoding'] !== undefined
      ) {
        return reply(403, { focused: false, reason: 'Focus request was not authorized' });
      }
      return focusTrap(req.url.slice('/api/focus/'.length), reply);
    }
    // The hosted glass, open in a browser on this machine, asks whether it runs here, and raises a trap's window from here.
    if (req.url === '/api/mirror/probe' || req.url?.startsWith('/api/mirror/focus/')) return mirrorFocus(req, res);
    if (req.method === 'GET' && req.url === '/thread-notices') {
      if (!isOwnHost(req.headers.host)) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(threadSubscriberNotices())); return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/threads/')) {
      if (!isOwnHost(req.headers.host)) { res.writeHead(403); res.end(); return; }
      try {
        const parts = req.url.split('/');
        const item = readThread(parts[2] ?? '');
        if (!item) throw new ThreadError('Conversation not found', 404);
        if (parts.length === 3) {
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify(threadView(item)));
        } else if (parts.length === 5 && parts[3] === 'files') {
          const name = decodeURIComponent(parts[4]!);
          const file = resolveThreadFile(item.id, name);
          if (!file) throw new ThreadError('Attachment not found', 404);
          const attachment = item.rounds.flatMap((round) => round.entries.flatMap((entry) => 'attachments' in entry ? entry.attachments : [])).find((a) => a.name === name)!;
          res.writeHead(200, { 'content-type': attachment.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          fs.createReadStream(file).pipe(res);
        } else throw new ThreadError('Conversation not found', 404);
      } catch (error) {
        res.writeHead(error instanceof ThreadError ? error.status : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ reason: error instanceof Error ? error.message : 'Conversation not found' }));
      }
      return;
    }
    if (req.method === 'GET' && (req.url?.startsWith('/api/checklist?') || req.url?.startsWith('/data/decision/'))) {
      if (!isOwnHost(req.headers.host)) { res.writeHead(403); res.end(); return; }
      try {
        let value: unknown;
        if (req.url.startsWith('/api/checklist?')) {
          const key = new URL(req.url, 'http://localhost').searchParams.get('key') ?? '';
          value = readChecklist(key);
        } else {
          const key = decodeURIComponent(req.url.slice('/data/decision/'.length));
          const meta = readDecision(key) ?? readArchivedDecision(key);
          if (!meta) throw new ChecklistError('Card not found.', 404);
          // A finished run past its grace period has left the glass: its card opens read-only, as a withdrawn one does.
          value = { ...glassDecisions([meta])[0], readOnly: !readDecision(key) || !!readDecisionAnswer(key) || runCardSettled(meta) };
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(value));
      } catch (error) {
        res.writeHead(error instanceof ChecklistError ? error.status : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ reason: error instanceof Error ? error.message : 'Invalid document.' }));
      }
      return;
    }
    if (req.url === '/api/version' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ service: 'lobstah-glass', version: lobstahVersion(), pid: process.pid }));
      return;
    }
    if (req.url === '/manifest.webmanifest' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' });
      res.end(JSON.stringify({
        id: '/', name: 'lobstah glass', short_name: 'glass', start_url: '/', scope: '/',
        display: 'standalone', background_color: '#0e1116', theme_color: '#0e1116',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      }));
    } else if (req.method === 'GET' && Object.hasOwn(GLASS_APP_ICONS, req.url ?? '')) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
      res.end(Buffer.from(GLASS_APP_ICONS[req.url!]!, 'base64'));
    } else if (req.url === '/lob.png' && lob) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
      res.end(fs.readFileSync(lob));
    } else if (req.url === '/star.png' && star) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
      res.end(fs.readFileSync(star));
    } else if (req.url === '/lob-sprite.png' && sprite) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
      res.end(fs.readFileSync(sprite));
    } else if (req.url === '/icon.png') {
      if (icon) {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
        res.end(fs.readFileSync(icon));
      } else {
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-cache' });
        res.end(fallbackIcon);
      }
    } else if (req.method === 'GET' && REPORT_PAGE_RE.test(req.url?.split('?')[0] ?? '')) {
      // A report's own page, and its row as JSON. Only this machine's glass
      // address gets them: a rebound name is refused. Fetching them acks
      // nothing: the page acks through /requests (report-viewed) once it has
      // shown the report, with the page token the row carries in a header.
      if (!isOwnHost(req.headers.host)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Not this glass.');
        return;
      }
      const m = REPORT_PAGE_RE.exec(req.url!.split('?')[0]!)!;
      let key: string;
      try {
        key = decodeURIComponent(m[1]!);
      } catch {
        key = '';
      }
      const row = key ? reportRow(key) : undefined;
      if (m[2] === '/meta') {
        res.writeHead(row ? 200 : 404, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          // The page token, so the report page can record its view.
          ...(row ? { 'x-lobstah-token': focusToken } : {}),
        });
        res.end(JSON.stringify(row ?? { error: 'report not found' }));
        return;
      }
      res.writeHead(row ? 200 : 404, { ...PAGE_HEADERS, 'cache-control': 'no-store' });
      res.end(PAGE);
    } else if ((req.url?.startsWith('/report/') || req.url?.startsWith('/decision/')) && req.method === 'GET' && serveReport(req.url, res)) {
      return;
    } else if (req.url?.startsWith('/attachment/') && req.method === 'GET' && serveAttachment(req.url, res)) {
      return;
    } else if (req.url === '/data') {
      // Start commands carry a ticket: only a same-host request (this
      // machine's own page, not a rebound name) gets them.
      const local = isOwnHost(req.headers.host);
      const viewer: GlassViewer = { onMachine: local, windowFocus: local && process.platform === 'darwin', machine: machineName(), device: viewerDevice(req.headers['user-agent'], req.headers['sec-ch-ua-mobile']) };
      const page = `"viewer":${JSON.stringify(viewer)}${local ? `,"focusToken":${JSON.stringify(focusToken)}` : ''}`;
      const send = (p: PollBody) => {
        // The ETag covers what a person reads, not the beats: a poll where
        // only heartbeats and ages moved answers 304, and the beats header
        // carries them either way.
        const etag = `W/"${p.hash}.${instance}.${local ? 'l' : 'r'}.${viewer.device}"`;
        const headers = {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          etag,
          'x-lobstah-beats': encodeURIComponent(JSON.stringify(p.beats)),
        };
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        res.writeHead(200, headers);
        res.end(p.body === '{}' ? `{${page}}` : `${p.body.slice(0, -1)},${page}}`);
      };
      const onThisThread = () => send(glassPoll(local, snapshot));
      // The snapshot thread builds the body, so nothing else waits for it.
      if (!thread) return onThisThread();
      void thread.poll(local).then(send, () => {
        try {
          onThisThread();
        } catch (e) {
          fail(req, res, e);
        }
      });
    } else if (req.url === '/data/stats') {
      // The Stats tab: read from stats.json only, on this machine; nothing is sent anywhere.
      const ok = req.method === 'GET';
      res.writeHead(ok ? 200 : 405, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(ok ? readStatsPage() : { error: 'GET required' }));
    } else if (req.url === '/data/settings') {
      // The Settings tab: read-only, with secrets masked before they leave this function.
      const ok = req.method === 'GET';
      res.writeHead(ok ? 200 : 405, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(ok ? glassSettings() : { error: 'GET required' }));
    } else if (req.url?.startsWith('/data/pr/')) {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'GET required' })); return;
      }
      let key: string;
      try { key = decodeURIComponent(req.url.slice('/data/pr/'.length)); }
      catch { res.writeHead(400); res.end(); return; }
      const fleet = snapshot({ local: false });
      if (!fleet.prs.some(pr => pr.key === key) && !fleet.reviews?.some(review => review.key.replace(/^review:/, 'pr:') === key)) {
        res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ error: 'PR not found' })); return;
      }
      void (options.prDetails ?? readPrDetails)(key).then(details => {
        res.writeHead(details ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(details ?? { error: 'PR description could not be read' }));
      }).catch(error => fail(req, res, error));
    } else if (req.url?.startsWith('/data/')) {
      // History the poll leaves out, and one dispatch's detail: built on the
      // snapshot thread when there is one. Nothing else lives under /data/.
      const reply = (json: string | null) => {
        res.writeHead(json === null ? 404 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(json ?? JSON.stringify({ error: 'not found' }));
      };
      if (req.method !== 'GET' || !(req.url.startsWith('/data/older?') || DISPATCH_DETAIL_RE.test(req.url))) return reply(null);
      const detail = DISPATCH_DETAIL_RE.exec(req.url)?.[1];
      let build: () => Promise<string | null>;
      let onThisThread: () => string | null;
      if (detail !== undefined) {
        build = () => thread!.dispatch(detail);
        onThisThread = () => glassDispatchJson(detail, options.snapshot ? snapshot : undefined);
      } else {
        const q = new URL(req.url!, 'http://glass').searchParams;
        const kind = q.get('kind') as GlassOlderKind;
        if (!OLDER_KINDS.includes(kind)) {
          res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: `kind must be one of ${OLDER_KINDS.join(', ')}` }));
          return;
        }
        const offset = Number(q.get('offset') ?? 0);
        const limit = Number(q.get('limit') ?? 0);
        build = () => thread!.older(kind, offset, limit);
        onThisThread = () => glassOlderJson(kind, offset, limit, snapshot);
      }
      if (!thread) return reply(onThisThread());
      void build().then(reply, () => {
        try {
          reply(onThisThread());
        } catch (e) {
          fail(req, res, e);
        }
      });
    } else {
      res.writeHead(200, PAGE_HEADERS);
      res.end(PAGE);
    }
  };
  // One bad read answers that request with 500; the server keeps serving.
  const fail = (req: http.IncomingMessage, res: http.ServerResponse, e: unknown): void => {
    const message = e instanceof Error ? e.message : String(e);
    if (!logged.has(message)) {
      logged.add(message);
      console.error(`lobstah glass: ${req.method} ${req.url} failed: ${message}`);
    }
    if (res.headersSent) return void res.end();
    res.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: 'The glass could not answer this request.' }));
  };
  const server = http.createServer((req, res) => {
    // A change made through this glass shows on the next poll, not after the reuse window.
    // A page's presence heartbeat is a POST that changes nothing a poll shows.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.url?.split('?')[0] !== '/api/presence') res.once('finish', () => thread?.invalidate());
    try {
      handle(req, res);
    } catch (e) {
      fail(req, res, e);
    }
  });
  server.on('close', () => void thread?.close());
  server.listen(port, '127.0.0.1');
  return server;
}
