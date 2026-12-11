import { decisionReportReferences } from './report-references.js';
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
import { scanPullRequestReferences } from './pr-review.js';
import { storageGrounds } from './grounds-name.js';

export interface PermissionAsk {
  source?: 'hook' | 'proposal';
  call?: { id?: string; turn?: string };
  session?: string;
  tool?: string;
  sessionGrant?: { session: string; tools: string; hosts?: string[]; durationMs: number; reason: string; command?: string };
  command?: string;
  path?: string;
  harness: 'claude' | 'codex' | 'any';
  trap?: string;
  intent?: GrantIntent;
  helm?: boolean;
}

export const PERMISSION_OPTIONS = ['Allow once', 'Allow always', 'No'] as const;

export const INTENT_HOUR_OPTION = 'Allow this kind for 1h';
export const INTENT_ALWAYS_OPTION = 'Always allow this kind';

export type PermissionRuleChange =
  | { id: string; harness: 'codex'; action: 'add' | 'remove'; rule: string[] }
  | { id: string; harness: 'claude'; action: 'add' | 'remove'; rule: string };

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
  appStart?: DesktopAppStart;
  key: string;
  title: string;
  options: string[];
  optionNotes?: Record<string, string>;
  attachments: Attachment[];
  renamed?: Record<string, string>;
  detailBytes: number;
  dispatch?: string;
  questionAt?: string;
  lane?: Lane;
  repo?: string;
  grounds?: string;
  askedBy: string;
  askedAt: string;
  permission?: PermissionAsk;
  permissionsProposal?: PermissionsProposal;
  run?: RunCard;
  stateHash: string;
}

export type AnswerSource = 'glass' | 'cli' | 'wharf' | 'github';

export interface DecisionAnswer {
  key: string;
  request: string;
  option?: string;
  text?: string;
  run?: RunDecisionOutcome;
  attachments: Attachment[];
  answeredAt: string;
  by: AnswerSource;
  receipt?: string;
  awaitsAck?: boolean;
}

export interface DecisionAck {
  key: string;
  ackedAt: string;
  note?: string;
  by: 'ack' | 'replace' | 'withdraw' | 'send';
}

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

export function answeredInGlass(by: AnswerSource): boolean {
  return by === 'glass' || by === 'wharf';
}

export interface DecisionUpload {
  name: string;
  data: Buffer;
}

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
export const DECISION_DETAIL_MAX = 64 * 1024;
export const ANSWER_TEXT_MAX = 20_000;
export const ANSWER_FILES_MAX = 8;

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

export function archivedDecisionDir(key: string): string | undefined {
  const dir = decisionDir(key);
  return dir ? path.join(decisionsRoot(), '.withdrawn', path.basename(dir)) : undefined;
}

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

export function readDecisionAck(key: string): DecisionAck | undefined {
  const dir = decisionDir(key);
  const ack = dir ? readJsonFile<DecisionAck>(path.join(dir, ACK_JSON)) : undefined;
  return ack?.key === key && typeof ack.ackedAt === 'string' ? ack : undefined;
}

export const ACK_CLEAR_MS = 2 * 60_000;

export interface DecisionHandoff {
  state: 'answered' | 'acked';
  answer: DecisionAnswer;
  ack?: DecisionAck;
}

export function decisionHandoff(key: string): DecisionHandoff | undefined {
  const answer = readDecisionAnswer(key);
  if (!answer?.awaitsAck) return undefined;
  const ack = readDecisionAck(key);
  return ack ? { state: 'acked', answer, ack } : { state: 'answered', answer };
}

export function awaitingAckDecisions(): DecisionMeta[] {
  return listDecisions()
    .filter((d) => decisionHandoff(d.key)?.state === 'answered')
    .sort((a, b) => readDecisionAnswer(a.key)!.answeredAt.localeCompare(readDecisionAnswer(b.key)!.answeredAt) || a.key.localeCompare(b.key));
}

export function handoffDecisions(now = Date.now()): DecisionMeta[] {
  return listDecisions().filter((d) => {
    const handoff = decisionHandoff(d.key);
    if (!handoff) return false;
    return handoff.state === 'answered' || now - (Date.parse(handoff.ack!.ackedAt) || 0) < ACK_CLEAR_MS;
  });
}

export const ACK_NOTE_MAX = 500;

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

export function decisionViewedAt(key: string): string | undefined {
  const dir = decisionDir(key);
  const v = dir ? readJsonFile<{ key?: string; viewedAt?: string }>(path.join(dir, VIEWED_JSON)) : undefined;
  return v?.key === key && typeof v.viewedAt === 'string' ? v.viewedAt : undefined;
}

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

function questionViewFile(key: string, at: string): string {
  return path.join(decisionsRoot(), 'viewed', `${createHash('sha1').update(`${key}\n${at}`).digest('hex').slice(0, 20)}.json`);
}

export function questionViewedAt(key: string, at: string): string | undefined {
  const v = readJsonFile<{ key?: string; at?: string; viewedAt?: string }>(questionViewFile(key, at));
  return v?.key === key && v.at === at && typeof v.viewedAt === 'string' ? v.viewedAt : undefined;
}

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

export function standingDecisions(now = Date.now()): DecisionMeta[] {
  return listDecisions().filter((d) => {
    if (readDecisionAnswer(d.key) !== undefined || runCardSettled(d, now)) return false;
    if (d.askedBy === 'helm') return true;
    const question = d.dispatch && !d.permission ? questionEntry(readStatusLog(d.dispatch, d.lane ?? 'work')) : undefined;
    const since = d.questionAt ?? (question && d.askedAt >= question.at ? question.at : undefined);
    return !since || !answeredAt(d.dispatch!, d.lane ?? 'work', since);
  });
}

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
    } catch { }
  }
  return card.dispatch === id && (card.lane ?? 'work') === lane &&
    (card.questionAt ? card.questionAt === entry.at : card.askedAt >= entry.at);
}

export function questionCard(id: string, lane: Lane, entry: StatusEntry, cards = standingDecisions()): DecisionMeta | undefined {
  return cards.find(card => cardCoversQuestion(card, id, lane, entry));
}

export const RUN_DONE_GRACE_MS = 2 * 60_000;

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
  reviewTools?: Readonly<Record<string, string>>;
  appStart?: DesktopAppStart;
  title: string;
  detailFile?: string;
  detailText?: string;
  options?: string[];
  optionNotes?: Record<string, string>;
  attach?: string[];
  dispatch?: string;
  lane?: Lane;
  repo?: string;
  grounds?: string;
  askedBy: string;
  replace?: string;
  permission?: PermissionAsk;
  permissionsProposal?: PermissionsProposal;
  run?: { card: RunCard; script: Buffer };
  maxBytes: number;
  now?: Date;
}

export function decisionReferencesWithPrContext(references: readonly DecisionReference[], text: string, reviewTools: Readonly<Record<string, string>>): DecisionReference[] {
  const merged: DecisionReference[] = [];
  const prKeys = new Set<string>();
  for (const reference of references) {
    if (reference.kind === 'pr') {
      const key = reference.key.toLowerCase();
      if (prKeys.has(key)) continue;
      prKeys.add(key);
    }
    merged.push({ ...reference });
  }
  let detected = 0;
  for (const pr of scanPullRequestReferences(text, reviewTools)) {
    if (detected >= 5 || merged.length >= 16) break;
    const key = `pr:${pr.owner}/${pr.repo}#${pr.number}`;
    if (prKeys.has(key.toLowerCase()) || key.length > 300) continue;
    prKeys.add(key.toLowerCase());
    merged.push({ kind: 'pr', key });
    detected++;
  }
  return merged;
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

export function askDecision(asked: AskOptions): { meta: DecisionMeta; replaced: string[] } {
  const inherited = asked.thread === undefined && asked.replace !== undefined ? readDecision(asked.replace)?.thread : undefined;
  const inheritedState = inherited !== undefined ? readThread(inherited)?.state : undefined;
  const opts: AskOptions = inheritedState !== undefined && inheritedState !== 'resolved' ? { ...asked, thread: inherited } : asked;
  const conversation = opts.thread ? readThread(opts.thread) : undefined;
  if (opts.thread && (!conversation || conversation.state === 'resolved' || (opts.grounds && conversation.grounds !== displayGrounds(opts.grounds, loadConfig())))) throw new DecisionError('Choose an open conversation on these grounds');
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
  const reports = decisionReportReferences(opts, detail);
  const references = opts.reviewTools !== undefined ? decisionReferencesWithPrContext(reports, `${title}\n${detail}`, opts.reviewTools) : reports;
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
  const images = linkAttachedImages(detail, pageDir, sources, attached);
  detail = images.markdown;
  const renamed: Record<string, string> = {};
  sources.forEach((file, i) => {
    const base = path.basename(file);
    if (attached[i] && attached[i]!.name !== base) renamed[base] = attached[i]!.name;
  });
  for (const name of images.linked) delete renamed[name];
  const askedAt = (opts.now ?? new Date()).toISOString();
  const question = opts.dispatch && !opts.permission ? questionEntry(readStatusLog(opts.dispatch, opts.lane ?? 'work')) : undefined;
  const meta: DecisionMeta = {
    key,
    title,
    ...(opts.thread ? { thread: opts.thread } : {}),
    ...(opts.appStart ? { appStart: opts.appStart } : {}),
    options,
    ...(references?.length ? { references: references.map(({ kind, key }) => ({ kind, key })) } : {}),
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

export function withdrawDecision(key: string, reason: string = 'the helm withdrew this card', now: Date = new Date()): DecisionMeta {
  return withDecisionLock(key, () => withdrawStandingDecision(key, { at: now.toISOString(), reason }));
}

export function withdrawFinishedWorkerCards(id: string, lane: Lane, now: Date): void {
  for (const card of listDecisions()) {
    if (card.dispatch !== id || (card.lane ?? 'work') !== lane || card.askedBy !== 'worker' || readDecisionAnswer(card.key)) continue;
    try {
      withdrawDecision(card.key, 'its dispatch finished', now);
    } catch (error) {
      if (!(error instanceof DecisionError) || (error.status !== 404 && !(error.status === 409 && readDecisionAnswer(card.key)))) throw error;
    }
  }
}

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

function uploadName(raw: string): string | undefined {
  const base = path.win32.basename(path.posix.basename(raw)).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!base || base === '.' || base === '..' || base.startsWith('.')) return undefined;
  return base.length > 120 ? base.slice(base.length - 120) : base;
}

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
  run?: RunDecisionOutcome;
  attach?: string[];
  uploads?: DecisionUpload[];
  by: AnswerSource;
  receipt?: string;
  request?: string;
  maxBytes: number;
  now?: Date;
}

export function answerDecision(input: AnswerInput): DecisionAnswer {
  const decision = readDecision(input.key);
  const lane = decision?.lane ?? 'work';
  const question = decision?.dispatch && !decision.permission ? questionEntry(readStatusLog(decision.dispatch, lane)) : undefined;
  const since = decision?.questionAt ?? (question && decision!.askedAt >= question.at ? question.at : undefined);
  if (!decision?.run && decision?.dispatch && since && (question?.at === since || answeredAt(decision.dispatch, lane, since))) {
    const result = commitQuestionAnswer(decision.dispatch, lane, since, () => {
      const answer = storeDecisionAnswer(input, true);
      return { value: answer, text: [answer.option, answer.text, ...answer.attachments.map((file) => `${file.name}: ${file.path}`)].filter(Boolean).join('\n\n'), from: input.by, attachments: answer.attachments };
    });
    if (result.accepted) return result.value;
    if (decision.askedBy !== 'helm') throw new DecisionError('This question has already been answered.', 409);
  }
  return storeDecisionAnswer(input);
}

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

export function removeAnsweredDecision(key: string): void {
  const answer = readDecisionAnswer(key);
  if (answer && /^[0-9a-f-]{36}$/.test(answer.request)) {
    fs.rmSync(path.join(requestsDir(), `${answer.request}.json`), { force: true });
    fs.rmSync(requestFilesDir(answer.request), { recursive: true, force: true });
  }
  const dir = decisionDir(key);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}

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
