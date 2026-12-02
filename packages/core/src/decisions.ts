import { MESSAGE_FILE_TYPES, messageFileType } from './message-files.js';
import { validDesktopStartLink, type DesktopAppStart } from './desktop-start-link.js';
import type { GrantIntent } from './grants.js';
import { validDecisionReferences, type DecisionReference, type DecisionWithdrawal } from './backend-model.js';
import { linkThreadCard, readThread } from './threads.js';
import { displayGrounds } from './grounds-name.js';
import { loadConfig } from './config.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { AttachmentError, copyAttachments } from './attachments.js';
import { ReportError, attachSources, linkAttachedImages } from './reports.js';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import { newRequestId, readRequest, requestFilesDir, requestsDir, writeRequest } from './requests.js';
import type { DecisionAnswerPayload } from './requests.js';
import type { RunDecisionOutcome } from './run-history.js';
import type { Attachment, Lane, StatusEntry } from './types.js';
import { runScriptFile, type RunCard } from './run-cards.js';
import { withDirLock } from './dir-lock.js';
import { answeredAt, commitQuestionAnswer } from './inbox.js';
import { questionEntry, readStatusLog } from './status.js';
import { liveHelms } from './helm.js';
import { storageGrounds } from './grounds-name.js';

/**
 * Decisions: a question the helm puts to the human (`man ask`), answered in
 * the glass or with `man answer`.
 *
 * Each decision has its own directory, `decisions/<rid>/`: `decision.json`
 * (the record), `detail.md`, and `attachments/` (the helm's files). A
 * decision stands until it is answered or withdrawn. A withdrawn decision's
 * directory is retained in `.withdrawn` for read-only visits.
 *
 * An answer is a glass request of kind `decision-answer` (requests.ts):
 * `requests/<id>.json`, with the human's files in `requests/<id>/`. Writing
 * it posts a `decision-answer` notice, which wakes the helm's `man wait`.
 * `answer.json` in the decision's directory marks it answered, names the
 * request, and holds the answer: the option, the text, and the files.
 *
 * An answer to a plain helm card, given while a helm holds the card's
 * grounds, awaits that helm's ack (`awaitsAck` in `answer.json`): the card
 * stays `answered` until `man ack` writes `ack.json`, then `acked`. An acked
 * card shows its ack for ACK_CLEAR_MS, then leaves.
 *
 * `viewed.json` records when the human first saw the decision in the
 * glass's decision modal (`viewedAt`): state only, never a wake. A raw
 * question (no directory of its own) keeps its first view in
 * `decisions/viewed/<hash>.json`, keyed by the question and the time it was
 * asked, so a new question on the same dispatch starts unread.
 */

/**
 * What a trap asked permission for: one shell command, or one file path for
 * the write tools. A glass answer of "Allow once" or "Allow always" writes it
 * to the grants ledger.
 */
export interface PermissionAsk {
  /** Distinguish a pending harness call from an explicit proposal that can outlive a turn. */
  source?: 'hook' | 'proposal';
  /** The harness call this automatic card waits for; absent on an explicit permission proposal. */
  call?: { id?: string; turn?: string };
  session?: string;
  tool?: string;
  sessionGrant?: { session: string; tools: string; hosts?: string[]; durationMs: number; reason: string; command?: string };
  command?: string;
  path?: string;
  harness: 'claude' | 'codex' | 'any';
  /** The trap that asked, when known: an "Allow once" is good for it alone. */
  trap?: string;
  /** The kind of action the trap proposes approving: the card offers it, for a person to read and choose. */
  intent?: GrantIntent;
  /** A helm session's own command, refused by its harness's reviewer: Allow once is good for that session alone. */
  helm?: boolean;
}

/** The options of a permission card, in order. */
export const PERMISSION_OPTIONS = ['Allow once', 'Allow always', 'No'] as const;

/** A permission card's option: approve the kind of action the trap proposed, for an hour. */
export const INTENT_HOUR_OPTION = 'Allow this kind for 1h';
/** A permission card's option: approve the kind of action the trap proposed, until revoked. */
export const INTENT_ALWAYS_OPTION = 'Always allow this kind';

/** Exact allow-list changes; approval may only select a subset of these stored rules. */
export type PermissionRuleChange =
  | { id: string; harness: 'codex'; action: 'add' | 'remove'; rule: string[] }
  | { id: string; harness: 'claude'; action: 'add' | 'remove'; rule: string };

/** A helm proposal, reviewed through its dedicated glass action rather than a generic answer. */
export interface PermissionsProposal {
  reason: string;
  rules: PermissionRuleChange[];
  diff: string;
  diffHash: string;
  reviewedState: string;
  targets: string[];
}

export interface DecisionMeta {
  withdrawal?: DecisionWithdrawal;
  thread?: string;
  references?: DecisionReference[];
  /** A configured desktop session start action, separate from tool approval. */
  appStart?: DesktopAppStart;
  /** `decision:<rid>`. */
  key: string;
  title: string;
  /** Option labels, 0 to MAX_DECISION_OPTIONS. */
  options: string[];
  /** A short note the glass shows on an option, by label: what a permission card's "Allow always" covers. */
  optionNotes?: Record<string, string>;
  /** The helm's attachments. Detail images named by bare filename resolve here. */
  attachments: Attachment[];
  /** Attached basename → stored name, where a name was already taken. */
  renamed?: Record<string, string>;
  detailBytes: number;
  /** The dispatch it is about, when there is one. */
  dispatch?: string;
  /** Exact worker question framed by this card; answers on another surface settle it too. */
  questionAt?: string;
  lane?: Lane;
  repo?: string;
  /** The asking helm's grounds, when known. */
  grounds?: string;
  /** `helm` for `man ask`; `worker` for a raw question answered in the glass. */
  askedBy: string;
  askedAt: string;
  /** Set on a trap's permission request: what it asked to run or write. */
  permission?: PermissionAsk;
  permissionsProposal?: PermissionsProposal;
  /** Set on a run card: the script the glass runs once Chris confirms it (run-cards.ts). */
  run?: RunCard;
  /** Changes with every ask; an ack holds only while it matches. */
  stateHash: string;
}

/**
 * Where a decision was answered: the local glass, a terminal, a person's
 * verified answer relayed by the wharf, or lobstah itself, for a PR-linked
 * card, when the PR watch saw GitHub auto-merge turned on (pr-linked-cards.ts).
 */
export type AnswerSource = 'glass' | 'cli' | 'wharf' | 'github';

export interface DecisionAnswer {
  key: string;
  /** The `decision-answer` request that carries it. */
  request: string;
  /** The chosen option label, when one was chosen. */
  option?: string;
  text?: string;
  /** A run card's terminal state, exit code and scrubbed output. */
  run?: RunDecisionOutcome;
  /** The human's files, stored in the request's directory. */
  attachments: Attachment[];
  answeredAt: string;
  /** Where it was answered. `wharf` is a person's verified answer from the wharf, applied by this boat. */
  by: AnswerSource;
  /** A wharf answer's receipt: the one id it applies under, once. */
  receipt?: string;
  /** The helm must ack this answer (`man ack`): a helm held the card's grounds when it was answered. */
  awaitsAck?: boolean;
}

/** `ack.json`: the helm took up a card's answer, and what it did. */
export interface DecisionAck {
  key: string;
  ackedAt: string;
  /** What the helm did with the answer. */
  note?: string;
  /** What acked it: `man ack`, a replacing or withdrawing `man ask`, or a `send --for-decision`. */
  by: 'ack' | 'replace' | 'withdraw' | 'send';
}

/**
 * `answer.json`: the decision is answered, by this request, and with what.
 * It holds the answer itself, so a reader of the decision's directory needs
 * nothing else. One written before it held the answer has no `attachments`:
 * its option and text are only in the request.
 */
interface AnswerMarker {
  key: string;
  request: string;
  option?: string;
  text?: string;
  run?: RunDecisionOutcome;
  attachments?: Attachment[];
  answeredAt: string;
  by: AnswerSource;
  receipt?: string;
  awaitsAck?: boolean;
}

/** Whether a person answered in a glass, local or hosted: the only answers that may allow a permission card. */
export function answeredInGlass(by: AnswerSource): boolean {
  return by === 'glass' || by === 'wharf';
}

/** A file the glass uploaded: its name as the browser gave it, and its bytes. */
export interface DecisionUpload {
  name: string;
  data: Buffer;
}

/** A refused ask or answer. `status` is the HTTP status the glass returns for it. */
export class DecisionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const MAX_DECISION_OPTIONS = 6;
export const DECISION_TITLE_MAX = 200;
export const DECISION_OPTION_MAX = 80;
/** The detail page is inlined in every glass snapshot, so it stays small. */
export const DECISION_DETAIL_MAX = 64 * 1024;
/** An answer's text, in characters. */
export const ANSWER_TEXT_MAX = 20_000;
/** Files one answer may carry. */
export const ANSWER_FILES_MAX = 8;

/** The extensions an answer accepts, for messages and the glass's file picker. */
export const ANSWER_EXTENSIONS: readonly string[] = Object.keys(MESSAGE_FILE_TYPES);

const DECISION_JSON = 'decision.json';
const DETAIL_MD = 'detail.md';
const ANSWER_JSON = 'answer.json';
const VIEWED_JSON = 'viewed.json';
const ACK_JSON = 'ack.json';
const RID_RE = /^[a-f0-9]{8}$/;

export function decisionsRoot(): string {
  return path.join(lobstahHome(), 'decisions');
}

/** The directory a decision key names, or undefined for a malformed key. Never a path the key spells. */
export function decisionDir(key: string): string | undefined {
  const m = /^decision:([a-f0-9]{8})$/.exec(key);
  return m ? path.join(decisionsRoot(), m[1]!) : undefined;
}

function writeAtomic(file: string, content: string): void {
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, content);
  atomicRenameSync(tmp, file);
}

function readJsonFile<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function readDecision(key: string): DecisionMeta | undefined {
  const dir = decisionDir(key);
  const meta = dir ? readJsonFile<DecisionMeta>(path.join(dir, DECISION_JSON)) : undefined;
  return meta?.key === key ? meta : undefined;
}

/**
 * Name the conversation a standing or answered card belongs to, so its modal
 * shows that thread's notes and a `--replace` keeps it there. A card belongs to
 * one conversation: naming another is refused. A withdrawn card is not changed.
 */
export function setDecisionThread(key: string, thread: string): void {
  const dir = decisionDir(key);
  if (!dir || !readDecision(key)) return;
  withDecisionLock(key, () => {
    const meta = readDecision(key);
    if (!meta || meta.thread === thread) return;
    if (meta.thread !== undefined) throw new DecisionError(`${key} already belongs to another conversation`, 409);
    writeAtomic(path.join(dir, DECISION_JSON), `${JSON.stringify({ ...meta, thread }, null, 2)}\n`);
  });
}

/** The retained directory of a withdrawn card, never a caller-supplied path. */
export function archivedDecisionDir(key: string): string | undefined {
  const dir = decisionDir(key);
  return dir ? path.join(decisionsRoot(), '.withdrawn', path.basename(dir)) : undefined;
}

/** Read a withdrawn card for a read-only deep link or progress inspection. */
export function readArchivedDecision(key: string): DecisionMeta | undefined {
  const dir = archivedDecisionDir(key);
  const meta = dir ? readJsonFile<DecisionMeta>(path.join(dir, DECISION_JSON)) : undefined;
  return meta?.key === key ? { ...meta, withdrawal: meta.withdrawal ?? { reason: 'the card was withdrawn' } } : undefined;
}

export function readDecisionDetail(key: string): string | undefined {
  const dir = readDecision(key) ? decisionDir(key) : readArchivedDecision(key) ? archivedDecisionDir(key) : undefined;
  if (!dir) return undefined;
  try {
    return fs.readFileSync(path.join(dir, DETAIL_MD), 'utf8');
  } catch {
    return undefined;
  }
}

export function readDecisionAnswer(key: string): DecisionAnswer | undefined {
  const dir = decisionDir(key);
  const marker = dir ? readJsonFile<AnswerMarker>(path.join(dir, ANSWER_JSON)) : undefined;
  if (marker?.key !== key) return undefined;
  if (Array.isArray(marker.attachments)) {
    return {
      key,
      request: marker.request,
      ...(marker.option !== undefined ? { option: marker.option } : {}),
      ...(marker.text !== undefined ? { text: marker.text } : {}),
      ...(marker.run ? { run: marker.run } : {}),
      attachments: marker.attachments,
      answeredAt: marker.answeredAt,
      by: marker.by,
      ...(marker.receipt ? { receipt: marker.receipt } : {}),
      ...(marker.awaitsAck ? { awaitsAck: true } : {}),
    };
  }
  const p = readRequest(marker.request)?.payload as DecisionAnswerPayload | undefined;
  return {
    key,
    request: marker.request,
    ...(p?.option !== undefined ? { option: p.option } : {}),
    ...(p?.text !== undefined ? { text: p.text } : {}),
    ...(p?.run ? { run: p.run } : {}),
    attachments: p?.attachments ?? [],
    answeredAt: marker.answeredAt,
    by: marker.by,
    ...(marker.awaitsAck ? { awaitsAck: true } : {}),
  };
}

/** The helm's ack of a card's answer, if it has one. */
export function readDecisionAck(key: string): DecisionAck | undefined {
  const dir = decisionDir(key);
  const ack = dir ? readJsonFile<DecisionAck>(path.join(dir, ACK_JSON)) : undefined;
  return ack?.key === key && typeof ack.ackedAt === 'string' ? ack : undefined;
}

/** An acked card shows its ack this long, as a finished run card shows its result; then it leaves. */
export const ACK_CLEAR_MS = 2 * 60_000;

/** Where an answered card stands with the helm: `answered` until acked, then `acked`. */
export interface DecisionHandoff {
  state: 'answered' | 'acked';
  answer: DecisionAnswer;
  ack?: DecisionAck;
}

/** A card's hand-off to the helm, or undefined when its answer needs no ack (or it has none). */
export function decisionHandoff(key: string): DecisionHandoff | undefined {
  const answer = readDecisionAnswer(key);
  if (!answer?.awaitsAck) return undefined;
  const ack = readDecisionAck(key);
  return ack ? { state: 'acked', answer, ack } : { state: 'answered', answer };
}

/** Answered cards the helm has not acked yet, oldest answer first. */
export function awaitingAckDecisions(): DecisionMeta[] {
  return listDecisions()
    .filter((d) => decisionHandoff(d.key)?.state === 'answered')
    .sort((a, b) => readDecisionAnswer(a.key)!.answeredAt.localeCompare(readDecisionAnswer(b.key)!.answeredAt) || a.key.localeCompare(b.key));
}

/** Answered cards the glass still shows: awaiting the helm, or acked within ACK_CLEAR_MS. Newest first. */
export function handoffDecisions(now = Date.now()): DecisionMeta[] {
  return listDecisions().filter((d) => {
    const handoff = decisionHandoff(d.key);
    if (!handoff) return false;
    return handoff.state === 'answered' || now - (Date.parse(handoff.ack!.ackedAt) || 0) < ACK_CLEAR_MS;
  });
}

/** The longest ack note kept, in characters. */
export const ACK_NOTE_MAX = 500;

/**
 * Ack an answered card: the helm took up the answer. Only an answer awaiting
 * the helm can be acked; acking twice is refused, so the first note stands.
 */
export function ackDecision(key: string, opts: { note?: string; by?: DecisionAck['by']; now?: Date } = {}): DecisionAck {
  const dir = decisionDir(key);
  const meta = dir ? readDecision(key) : undefined;
  if (!dir || !meta) throw new DecisionError(`no decision ${key}`, 404);
  const answer = readDecisionAnswer(key);
  if (!answer) throw new DecisionError(`decision ${key} is not answered yet — there is nothing to ack`, 409);
  if (!answer.awaitsAck) throw new DecisionError(`decision ${key}'s answer needs no ack`, 409);
  const raw = opts.note?.replace(/\s+/g, ' ').trim();
  const note = raw ? (raw.length > ACK_NOTE_MAX ? `${raw.slice(0, ACK_NOTE_MAX - 1)}…` : raw) : undefined;
  const ack: DecisionAck = { key, ackedAt: (opts.now ?? new Date()).toISOString(), ...(note ? { note } : {}), by: opts.by ?? 'ack' };
  try {
    fs.writeFileSync(path.join(dir, ACK_JSON), `${JSON.stringify(ack, null, 2)}\n`, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    throw new DecisionError(`decision ${key} was already acked at ${readDecisionAck(key)?.ackedAt ?? 'an earlier time'}`, 409);
  }
  return ack;
}

/**
 * Whether an answer to this card awaits the helm's ack. Plain helm cards
 * and run cards do: permission, proposal and app-start cards have their own
 * lifecycle, and an answer delivered to a worker's inbox is the worker's to
 * act on. With no live helm on the card's grounds, nobody would ack it, so
 * it behaves as before: answered, and gone.
 */
function answerAwaitsAck(meta: DecisionMeta, delivered: boolean): boolean {
  if (delivered || meta.askedBy !== 'helm' || meta.permission || meta.permissionsProposal || meta.appStart) return false;
  const cfg = loadConfig();
  const live = liveHelms(cfg.helm.ttlSecs * 1000);
  if (meta.grounds) {
    const grounds = storageGrounds(meta.grounds, cfg);
    return live.some((h) => storageGrounds(h.grounds, cfg) === grounds);
  }
  if (meta.repo) return live.some((h) => h.repos.includes(meta.repo!));
  return live.length > 0;
}

/** When the human first viewed a decision in the glass, if they have. */
export function decisionViewedAt(key: string): string | undefined {
  const dir = decisionDir(key);
  const v = dir ? readJsonFile<{ key?: string; viewedAt?: string }>(path.join(dir, VIEWED_JSON)) : undefined;
  return v?.key === key && typeof v.viewedAt === 'string' ? v.viewedAt : undefined;
}

/**
 * Record the first view of a standing decision. Only the first counts: a
 * later view leaves `viewedAt` as it was. Returns the stored time and
 * whether this call set it. Viewing never answers anything.
 */
export function markDecisionViewed(key: string, now = new Date()): { viewedAt: string; first: boolean } {
  const dir = decisionDir(key);
  if (!dir || !readDecision(key)) throw new DecisionError(`no decision ${key}`, 404);
  const viewedAt = now.toISOString();
  try {
    fs.writeFileSync(path.join(dir, VIEWED_JSON), `${JSON.stringify({ key, viewedAt }, null, 2)}\n`, { flag: 'wx' });
    return { viewedAt, first: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    return { viewedAt: decisionViewedAt(key) ?? viewedAt, first: false };
  }
}

/** Where a raw question's first view is kept: one file per question and asking time. */
function questionViewFile(key: string, at: string): string {
  return path.join(decisionsRoot(), 'viewed', `${createHash('sha1').update(`${key}\n${at}`).digest('hex').slice(0, 20)}.json`);
}

/** When the human first viewed a raw question (`<lane>:<id>`, asked at `at`), if they have. */
export function questionViewedAt(key: string, at: string): string | undefined {
  const v = readJsonFile<{ key?: string; at?: string; viewedAt?: string }>(questionViewFile(key, at));
  return v?.key === key && v.at === at && typeof v.viewedAt === 'string' ? v.viewedAt : undefined;
}

/** Record the first view of a raw question; as markDecisionViewed. */
export function markQuestionViewed(key: string, at: string, now = new Date()): { viewedAt: string; first: boolean } {
  const file = questionViewFile(key, at);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const viewedAt = now.toISOString();
  try {
    fs.writeFileSync(file, `${JSON.stringify({ key, at, viewedAt }, null, 2)}\n`, { flag: 'wx' });
    return { viewedAt, first: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    return { viewedAt: questionViewedAt(key, at) ?? viewedAt, first: false };
  }
}

/** Every decision on disk, answered or not, newest first. */
export function listDecisions(): DecisionMeta[] {
  let rids: string[] = [];
  try {
    rids = fs.readdirSync(decisionsRoot());
  } catch {
    return [];
  }
  return rids
    .filter((rid) => RID_RE.test(rid))
    .map((rid) => readDecision(`decision:${rid}`))
    .filter((d): d is DecisionMeta => d !== undefined)
    .sort((a, b) => b.askedAt.localeCompare(a.askedAt) || a.key.localeCompare(b.key));
}

/** Decisions not yet answered, newest first. */
export function standingDecisions(now = Date.now()): DecisionMeta[] {
  return listDecisions().filter((d) => {
    if (readDecisionAnswer(d.key) !== undefined || runCardSettled(d, now)) return false;
    const question = d.dispatch && !d.permission ? questionEntry(readStatusLog(d.dispatch, d.lane ?? 'work')) : undefined;
    const since = d.questionAt ?? (question && d.askedAt >= question.at ? question.at : undefined);
    return !since || !answeredAt(d.dispatch!, d.lane ?? 'work', since);
  });
}

/** Whether a card frames this exact question, by dispatch or an explicit glass link. */
export function cardCoversQuestion(
  card: Pick<DecisionMeta, 'dispatch' | 'lane' | 'askedAt' | 'permission' | 'permissionsProposal'> & Partial<Pick<DecisionMeta, 'key' | 'questionAt'>>,
  id: string,
  lane: Lane,
  entry: Pick<StatusEntry, 'verb' | 'at' | 'link'>,
): boolean {
  if (card.permission || card.permissionsProposal || (entry.verb !== 'needs-decision' && entry.verb !== 'blocked')) return false;
  if (entry.link && card.key) {
    try {
      const match = /^#decision\/(.+)$/.exec(new URL(entry.link).hash);
      if (match && decodeURIComponent(match[1]!) === card.key) return true;
    } catch { /* An invalid or unrelated link covers no question. */ }
  }
  return card.dispatch === id && (card.lane ?? 'work') === lane &&
    (card.questionAt ? card.questionAt === entry.at : card.askedAt >= entry.at);
}

/** The unanswered card covering a question; permission cards never take over its wait. */
export function questionCard(id: string, lane: Lane, entry: StatusEntry, cards = standingDecisions()): DecisionMeta | undefined {
  return cards.find(card => cardCoversQuestion(card, id, lane, entry));
}

/** A finished run's card stands this long after its run ends, so its result can be read; then it leaves. */
export const RUN_DONE_GRACE_MS = 2 * 60_000;

/**
 * Whether a run card's latest run ended more than the grace period ago. Such
 * a card no longer stands: the daemon withdraws it (run-history's
 * retireFinishedRuns), and its result stays in Recent runs.
 */
export function runCardSettled(d: Pick<DecisionMeta, 'key' | 'run'>, now = Date.now()): boolean {
  if (!d.run) return false;
  const dir = decisionDir(d.key);
  if (!dir) return false;
  try {
    const latest = JSON.parse(fs.readFileSync(path.join(dir, 'run', 'latest.json'), 'utf8')) as { state?: string; finishedAt?: string };
    if (latest.state === 'running') return false;
    const ended = Date.parse(latest.finishedAt ?? '');
    return Number.isFinite(ended) && now - ended >= RUN_DONE_GRACE_MS;
  } catch {
    return false;
  }
}

export interface AskOptions {
  thread?: string;
  references?: DecisionReference[];
  appStart?: DesktopAppStart;
  title: string;
  /** A markdown file to copy as the detail page. */
  detailFile?: string;
  /** Markdown text as the detail page (the glass's framing of a raw question). */
  detailText?: string;
  options?: string[];
  optionNotes?: Record<string, string>;
  attach?: string[];
  dispatch?: string;
  lane?: Lane;
  repo?: string;
  grounds?: string;
  askedBy: string;
  /** A standing decision this one replaces (`man ask --replace <key>`). Without it, every standing decision stays. */
  replace?: string;
  /** A trap's permission request. */
  permission?: PermissionAsk;
  permissionsProposal?: PermissionsProposal;
  /** A run card: what it runs, and the script's bytes, stored as `run/script` (run-cards.ts). */
  run?: { card: RunCard; script: Buffer };
  /** Per-file limit for attachments (limits.attachmentMaxBytes). */
  maxBytes: number;
  now?: Date;
}

function checkTitle(raw: string): string {
  const title = raw.trim();
  if (!title) throw new DecisionError('a decision needs a title');
  if (title.length > DECISION_TITLE_MAX) throw new DecisionError(`the title exceeds ${DECISION_TITLE_MAX} characters`);
  return title;
}

function checkOptions(raw: string[]): string[] {
  const options = raw.map((o) => o.trim());
  if (options.length > MAX_DECISION_OPTIONS) throw new DecisionError(`a decision takes at most ${MAX_DECISION_OPTIONS} options`);
  for (const o of options) {
    if (!o) throw new DecisionError('an option label is empty');
    if (o.length > DECISION_OPTION_MAX) throw new DecisionError(`option "${o.slice(0, 20)}…" exceeds ${DECISION_OPTION_MAX} characters`);
  }
  if (new Set(options).size !== options.length) throw new DecisionError('option labels must differ');
  return options;
}

/**
 * Store a decision. Every input is checked before anything is written. Older
 * standing decisions stay, on the same dispatch too: each is its own card.
 * `replace` names one standing decision to remove, or an answered one
 * awaiting the helm's ack, which it acks; its key is returned in `replaced`.
 */
export function askDecision(asked: AskOptions): { meta: DecisionMeta; replaced: string[] } {
  // A replacement stays in the replaced card's conversation while that conversation can still take a card.
  const inherited = asked.thread === undefined && asked.replace !== undefined ? readDecision(asked.replace)?.thread : undefined;
  const inheritedState = inherited !== undefined ? readThread(inherited)?.state : undefined;
  const opts: AskOptions = inheritedState !== undefined && inheritedState !== 'resolved' ? { ...asked, thread: inherited } : asked;
  const conversation = opts.thread ? readThread(opts.thread) : undefined;
  if (opts.thread && (!conversation || conversation.state === 'resolved' || (opts.grounds && conversation.grounds !== displayGrounds(opts.grounds, loadConfig())))) throw new DecisionError('Choose an open conversation on these grounds');
  // An answered card awaiting the helm may be replaced too: the new card is what the helm did with the answer.
  const replacesAnswer = opts.replace !== undefined && decisionHandoff(opts.replace)?.state === 'answered';
  if (opts.replace !== undefined && !replacesAnswer && !standingDecisions().some((d) => d.key === opts.replace)) {
    throw new DecisionError(`no standing decision ${opts.replace} to replace — \`lobstah man tend\` lists them`);
  }
  if (opts.appStart && (!validDesktopStartLink(opts.appStart.url) || !/^[a-z][a-z0-9-]{0,63}$/.test(opts.appStart.profile))) throw new DecisionError('invalid desktop app start action');
  const title = checkTitle(opts.title);
  const options = checkOptions(opts.options ?? []);
  if (opts.references !== undefined && !validDecisionReferences(opts.references)) throw new DecisionError('Choose up to 16 report or PR keys for the decision');
  let detail = opts.detailText ?? '';
  if (opts.detailFile !== undefined) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(opts.detailFile);
    } catch {
      throw new DecisionError(`detail file does not exist: ${opts.detailFile}`);
    }
    if (!stat.isFile()) throw new DecisionError(`detail file is not a regular file: ${opts.detailFile}`);
    if (stat.size > DECISION_DETAIL_MAX) throw new DecisionError(`detail file exceeds ${DECISION_DETAIL_MAX} bytes: ${opts.detailFile}`);
    detail = fs.readFileSync(opts.detailFile, 'utf8');
  }
  if (Buffer.byteLength(detail) > DECISION_DETAIL_MAX) throw new DecisionError(`detail exceeds ${DECISION_DETAIL_MAX} bytes`);
  // As `man file` does: an --attach path may be given from the detail file's directory.
  const pageDir = opts.detailFile !== undefined ? path.dirname(path.resolve(opts.detailFile)) : process.cwd();
  let sources: string[];
  try {
    sources = opts.detailFile !== undefined ? attachSources(pageDir, opts.attach ?? [], []) : (opts.attach ?? []);
  } catch (err) {
    if (err instanceof ReportError) throw new DecisionError(err.message);
    throw err;
  }
  let rid = randomBytes(4).toString('hex');
  while (fs.existsSync(path.join(decisionsRoot(), rid))) rid = randomBytes(4).toString('hex');
  const key = `decision:${rid}`;
  const dir = path.join(decisionsRoot(), rid);
  fs.mkdirSync(dir, { recursive: true });
  let attached: Attachment[];
  try {
    attached = copyAttachments(sources, path.join(dir, 'attachments'), opts.maxBytes);
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    if (err instanceof AttachmentError) throw new DecisionError(err.message);
    throw err;
  }
  // A relative image link to an attached file shows that file: it is linked by its stored name.
  const images = linkAttachedImages(detail, pageDir, sources, attached);
  detail = images.markdown;
  const renamed: Record<string, string> = {};
  sources.forEach((file, i) => {
    const base = path.basename(file);
    if (attached[i] && attached[i]!.name !== base) renamed[base] = attached[i]!.name;
  });
  // A link rewritten to a stored name must reach that file, not a rename of it.
  for (const name of images.linked) delete renamed[name];
  const askedAt = (opts.now ?? new Date()).toISOString();
  const question = opts.dispatch && !opts.permission ? questionEntry(readStatusLog(opts.dispatch, opts.lane ?? 'work')) : undefined;
  const meta: DecisionMeta = {
    key,
    title,
    ...(opts.thread ? { thread: opts.thread } : {}),
    ...(opts.appStart ? { appStart: opts.appStart } : {}),
    options,
    ...(opts.references?.length ? { references: opts.references.map(({ kind, key }) => ({ kind, key })) } : {}),
    ...(opts.optionNotes ? { optionNotes: Object.fromEntries(Object.entries(opts.optionNotes).filter(([o]) => options.includes(o))) } : {}),
    attachments: attached,
    ...(Object.keys(renamed).length ? { renamed } : {}),
    detailBytes: Buffer.byteLength(detail),
    ...(opts.dispatch ? { dispatch: opts.dispatch } : {}),
    ...(question ? { questionAt: question.at } : {}),
    ...(opts.lane ? { lane: opts.lane } : {}),
    ...(opts.repo ? { repo: opts.repo } : {}),
    ...(opts.grounds ?? conversation?.grounds ? { grounds: opts.grounds ?? conversation?.grounds } : {}),
    askedBy: opts.askedBy,
    askedAt,
    ...(opts.permission ? { permission: opts.permission } : {}),
    ...(opts.permissionsProposal ? { permissionsProposal: opts.permissionsProposal } : {}),
    ...(opts.run ? { run: opts.run.card } : {}),
    stateHash: createHash('sha1').update(`${key}\n${askedAt}\n${title}`).digest('hex').slice(0, 16),
  };
  writeAtomic(path.join(dir, DETAIL_MD), detail);
  // The run card's script lands before the card that names it. The copy is what runs, and only while it still hashes to the card's value.
  if (opts.run) {
    const script = runScriptFile(dir);
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, opts.run.script, { mode: 0o600, flag: 'wx' });
  }
  writeAtomic(path.join(dir, DECISION_JSON), `${JSON.stringify(meta, null, 2)}\n`);
  if (opts.thread) {
    try { linkThreadCard(opts.thread, meta.key); }
    catch (error) { fs.rmSync(dir, { recursive: true, force: true }); throw error; }
  }
  const replaced = opts.replace !== undefined && opts.replace !== key ? [opts.replace] : [];
  for (const old of replaced) {
    if (replacesAnswer) ackDecision(old, { note: `Replaced by ${key}`, by: 'replace', ...(opts.now ? { now: opts.now } : {}) });
    else if (readDecision(old)?.run) withdrawDecision(old, `replaced by ${key}`, opts.now);
    else fs.rmSync(decisionDir(old)!, { recursive: true, force: true });
  }
  return { meta, replaced };
}

/** Withdraw a standing decision into a read-only archive, retaining its task progress. */
export function withdrawDecision(key: string, reason: string = 'the helm withdrew this card', now: Date = new Date()): DecisionMeta {
  return withDecisionLock(key, () => withdrawStandingDecision(key, { at: now.toISOString(), reason }));
}

/** A terminal worker report supersedes the worker's unanswered cards, while helm questions keep standing. */
export function withdrawFinishedWorkerCards(id: string, lane: Lane, now: Date): void {
  for (const card of listDecisions()) {
    if (card.dispatch !== id || (card.lane ?? 'work') !== lane || card.askedBy !== 'worker' || readDecisionAnswer(card.key)) continue;
    try {
      withdrawDecision(card.key, 'its dispatch finished', now);
    } catch (error) {
      // An answer or another withdrawal can win the lifecycle lock first.
      if (!(error instanceof DecisionError) || (error.status !== 404 && !(error.status === 409 && readDecisionAnswer(card.key)))) throw error;
    }
  }
}

/** Serialize withdrawal with a permission answer and its grant application. */
export function withDecisionLock<T>(key: string, action: () => T): T {
  const dir = decisionDir(key);
  if (!dir) throw new DecisionError(`no decision ${key}`, 404);
  const locks = path.join(decisionsRoot(), '.locks');
  fs.mkdirSync(locks, { recursive: true });
  return withDirLock(path.join(locks, path.basename(dir)), action, {
    staleMs: 60_000,
    waitMs: 2_000,
    busy: () => new DecisionError('This card is being updated. Try again.', 409),
  });
}

/** Move the standing card while its lifecycle lock is held. */
function withdrawStandingDecision(key: string, withdrawal: DecisionWithdrawal): DecisionMeta {
  const meta = readDecision(key);
  if (!meta) throw new DecisionError(`no decision ${key}`, 404);
  const answer = readDecisionAnswer(key);
  if (answer) throw new DecisionError(`decision ${key} was already answered at ${answer.answeredAt}`, 409);
  const archive = archivedDecisionDir(key)!;
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  const withdrawn: DecisionMeta = { ...meta, withdrawal };
  writeAtomic(path.join(decisionDir(key)!, DECISION_JSON), `${JSON.stringify(withdrawn, null, 2)}\n`);
  atomicRenameSync(decisionDir(key)!, archive);
  return withdrawn;
}

/** A plain basename for an uploaded file, or undefined when none is left. */
function uploadName(raw: string): string | undefined {
  const base = path.win32.basename(path.posix.basename(raw)).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!base || base === '.' || base === '..' || base.startsWith('.')) return undefined;
  return base.length > 120 ? base.slice(base.length - 120) : base;
}

/** The type an answer file is stored as, or a DecisionError. */
export function answerFileType(name: string, head: Buffer): string {
  const ext = path.extname(name).toLowerCase();
  const type = MESSAGE_FILE_TYPES[ext];
  if (!type) throw new DecisionError(`file type not accepted: ${name} (accepted: ${ANSWER_EXTENSIONS.join(' ')})`, 415);
  if (!messageFileType(name, head)) throw new DecisionError(`file content does not match its type: ${name}`, 415);
  return type;
}

export interface AnswerInput {
  key: string;
  option?: string;
  text?: string;
  /** Set by the run executor after the command reaches a terminal state. */
  run?: RunDecisionOutcome;
  /** Files on disk (`man answer --attach`). */
  attach?: string[];
  /** Files the glass uploaded. */
  uploads?: DecisionUpload[];
  by: AnswerSource;
  /** A wharf answer's receipt id. */
  receipt?: string;
  /**
   * The id of the `decision-answer` request that carries this answer. The
   * glass passes its submission id, so a delivery retried after a crash finds
   * the answer it already stored. A new id when unset.
   */
  request?: string;
  /** Per-file limit (limits.attachmentMaxBytes). */
  maxBytes: number;
  now?: Date;
}

/**
 * Answer a standing decision. The key, option, text, and every file are
 * checked before anything is written. Then the decision is marked answered,
 * the files are stored in the request's directory, and a `decision-answer`
 * request is written, which wakes the helm. An answer to a worker question
 * is also delivered to its inbox under the shared first-answer lock.
 */
export function answerDecision(input: AnswerInput): DecisionAnswer {
  const decision = readDecision(input.key);
  const lane = decision?.lane ?? 'work';
  const question = decision?.dispatch && !decision.permission ? questionEntry(readStatusLog(decision.dispatch, lane)) : undefined;
  const since = decision?.questionAt ?? (question && decision!.askedAt >= question.at ? question.at : undefined);
  // A retained card can outlive its worker question. Store that answer without
  // delivering it to a newer question or resuming finished work. Prior answers still win.
  if (!decision?.run && decision?.dispatch && since && (question?.at === since || answeredAt(decision.dispatch, lane, since))) {
    const result = commitQuestionAnswer(decision.dispatch, lane, since, () => {
      const answer = storeDecisionAnswer(input, true);
      return { value: answer, text: [answer.option, answer.text, ...answer.attachments.map((file) => `${file.name}: ${file.path}`)].filter(Boolean).join('\n\n'), from: input.by, attachments: answer.attachments };
    });
    if (!result.accepted) throw new DecisionError('This question has already been answered.', 409);
    return result.value;
  }
  return storeDecisionAnswer(input);
}

/** Store a validated decision answer; question decisions call this while owning the shared inbox lock. */
function storeDecisionAnswer(input: AnswerInput, delivered = false): DecisionAnswer {
  const meta = readDecision(input.key);
  if (!meta) throw new DecisionError(`no decision ${input.key}`, 404);
  const previous = readDecisionAnswer(input.key);
  if (previous) throw new DecisionError(`decision ${input.key} was already answered at ${previous.answeredAt}`, 409);
  const option = input.option === undefined || input.option === '' ? undefined : input.option;
  if (option !== undefined && !meta.options.includes(option)) {
    throw new DecisionError(
      meta.options.length ? `"${option}" is not an option: ${meta.options.map((o) => `"${o}"`).join(', ')}` : `${input.key} has no options`,
    );
  }
  const text = input.text?.trim() ? input.text.replace(/\r\n/g, '\n').trim() : undefined;
  // The executor bounds run output before escaping code fences; that formatting can exceed the prose limit.
  if (!input.run && text !== undefined && text.length > ANSWER_TEXT_MAX) throw new DecisionError(`the answer text exceeds ${ANSWER_TEXT_MAX} characters`, 413);
  const files: Array<{ name: string; read: () => Buffer }> = [];
  for (const file of input.attach ?? []) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new DecisionError(`attachment does not exist: ${file}`);
    }
    if (!stat.isFile()) throw new DecisionError(`attachment is not a regular file: ${file}`);
    if (stat.size > input.maxBytes) throw new DecisionError(`attachment exceeds ${input.maxBytes} bytes: ${file}`, 413);
    const name = uploadName(file);
    if (!name) throw new DecisionError(`attachment has no usable name: ${file}`);
    files.push({ name, read: () => fs.readFileSync(file) });
  }
  for (const up of input.uploads ?? []) {
    const name = uploadName(up.name);
    if (!name) throw new DecisionError(`attachment has no usable name: ${JSON.stringify(up.name)}`);
    if (up.data.length > input.maxBytes) throw new DecisionError(`attachment exceeds ${input.maxBytes} bytes: ${name}`, 413);
    files.push({ name, read: () => up.data });
  }
  if (files.length > ANSWER_FILES_MAX) throw new DecisionError(`an answer takes at most ${ANSWER_FILES_MAX} files`, 413);
  const contents = files.map((f) => {
    const data = f.read();
    if (data.length > input.maxBytes) throw new DecisionError(`attachment exceeds ${input.maxBytes} bytes: ${f.name}`, 413);
    return { name: f.name, data, type: answerFileType(f.name, data) };
  });
  if (option === undefined && text === undefined && contents.length === 0) {
    throw new DecisionError('an answer needs an option, text, or a file');
  }
  const dir = decisionDir(input.key)!;
  const answeredAt = (input.now ?? new Date()).toISOString();
  const request = input.request ?? newRequestId();
  const filesDir = requestFilesDir(request);
  // Where each file will be stored: two files of one name get -2, -3, ...
  const stored: Attachment[] = [];
  for (const c of contents) {
    const ext = path.extname(c.name);
    const stem = c.name.slice(0, c.name.length - ext.length);
    let name = c.name;
    let n = 2;
    while (stored.some((s) => s.name === name)) name = `${stem}-${n++}${ext}`;
    stored.push({ name, path: path.join(filesDir, name), bytes: c.data.length, type: c.type });
  }
  const answer: DecisionAnswer = {
    key: input.key,
    request,
    ...(option !== undefined ? { option } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(input.run ? { run: input.run } : {}),
    attachments: stored,
    answeredAt,
    by: input.by,
    ...(input.receipt ? { receipt: input.receipt } : {}),
    ...(answerAwaitsAck(meta, delivered) ? { awaitsAck: true } : {}),
  };
  // The marker is the claim: of two answers racing, the first one written stands.
  try {
    fs.writeFileSync(path.join(dir, ANSWER_JSON), `${JSON.stringify(answer satisfies AnswerMarker, null, 2)}\n`, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new DecisionError(`decision ${input.key} was already answered`, 409);
    throw err;
  }
  try {
    if (contents.length) fs.mkdirSync(filesDir, { recursive: true });
    contents.forEach((c, i) => fs.writeFileSync(stored[i]!.path, c.data, { flag: 'wx' }));
    const payload: DecisionAnswerPayload = {
      key: input.key,
      title: meta.title,
      ...(meta.thread ? { thread: meta.thread } : {}),
      ...(meta.dispatch ? { dispatch: meta.dispatch } : {}),
      ...(meta.lane ? { lane: meta.lane } : {}),
      ...(meta.repo ? { repo: meta.repo } : {}),
      ...(meta.grounds ? { grounds: meta.grounds } : {}),
      ...(option !== undefined ? { option } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(input.run ? { run: input.run } : {}),
      attachments: stored,
    };
    writeRequest('decision-answer', payload as unknown as Record<string, unknown>, input.by, { id: request });
  } catch (err) {
    fs.rmSync(filesDir, { recursive: true, force: true });
    fs.rmSync(path.join(dir, ANSWER_JSON), { force: true });
    throw err;
  }
  return answer;
}

/**
 * Remove an answered decision and the request that carries its answer
 * (the request's file and its files directory).
 */
export function removeAnsweredDecision(key: string): void {
  const answer = readDecisionAnswer(key);
  if (answer && /^[0-9a-f-]{36}$/.test(answer.request)) {
    fs.rmSync(path.join(requestsDir(), `${answer.request}.json`), { force: true });
    fs.rmSync(requestFilesDir(answer.request), { recursive: true, force: true });
  }
  const dir = decisionDir(key);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * One of the decision's own attachments by basename (resolved through a
 * rename). Any path, `..`, unknown name, or a symlink that leads out of the
 * card's attachments directory resolves to nothing.
 */
export function resolveDecisionFile(key: string, name: string): string | undefined {
  if (!name || name.includes('\0') || name !== path.basename(name) || name !== path.win32.basename(name) || name === '.' || name === '..') return undefined;
  const active = readDecision(key);
  const meta = active ?? readArchivedDecision(key);
  const dir = active ? decisionDir(key) : archivedDecisionDir(key);
  if (!meta || !dir) return undefined;
  const stored = meta.renamed?.[name] ?? name;
  const hit = meta.attachments.find((a) => a.name === stored);
  if (!hit) return undefined;
  const attachmentsDir = path.join(dir, 'attachments');
  const file = path.join(attachmentsDir, hit.name);
  return isRegularFileInside(attachmentsDir, file) ? file : undefined;
}

/**
 * Whether `file` is a regular file that, with every symlink followed, still
 * sits inside `dir`. A missing file or directory is not.
 */
function isRegularFileInside(dir: string, file: string): boolean {
  try {
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(file);
    const relative = path.relative(realDir, realFile);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false;
    return fs.statSync(realFile).isFile();
  } catch {
    return false;
  }
}
