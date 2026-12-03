import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import { withDirLock } from './dir-lock.js';
import { answerFileType, ANSWER_FILES_MAX, readDecision, readDecisionAnswer, readArchivedDecision, setDecisionThread, standingDecisions } from './decisions.js';
import type { DecisionMeta, DecisionUpload } from './decisions.js';
import type { Attachment } from './types.js';
import type { Notice } from './notices.js';
import { ageLabel } from './activity.js';
import { postNotice } from './notices.js';
import { storedDescriptor } from './queue.js';
import { laneOf } from './worktrees.js';
import { THREAD_CARD_READY, THREAD_NOTES_UPDATED, responseState, dispatchThreadTitle, recordThreadResponse, sayInThread, appendThreadEntry, THREAD_LINK_KINDS, acknowledgeThreadResponse, pendingThreadNotice, THREAD_PERSON, classifyThread, THREAD_GROUNDS, THREAD_ID, THREAD_IDLE_MS, THREAD_MESSAGES_MAX, ThreadError, threadOutcome, threadWords } from './thread-model.js';
import type { HelmThread, ThreadEntry, ThreadLinkKind, ThreadRelay, ThreadSummary, ThreadVia, ThreadView } from './thread-model.js';
import { parsePrRef } from './pr.js';
import { settledState, trackingTransition } from './thread-model.js';
import { threadTrackedItems } from './thread-tracking.js';

export const threadsRoot = () => path.join(lobstahHome(), 'threads');
const groundDir = (grounds: string) => {
  if (!THREAD_GROUNDS.test(grounds)) throw new ThreadError('Choose a valid grounds');
  return path.join(threadsRoot(), grounds);
};
const fileOf = (grounds: string, id: string) => {
  if (!THREAD_ID.test(id)) throw new ThreadError('Conversation not found', 404);
  return path.join(groundDir(grounds), `${id}.json`);
};
function save(item: HelmThread): void {
  const file = fileOf(item.grounds, item.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(item));
  atomicRenameSync(tmp, file);
}
export function listThreads(grounds?: string): HelmThread[] {
  let groundsList: string[];
  try { groundsList = grounds === undefined ? fs.readdirSync(threadsRoot()).filter((g) => THREAD_GROUNDS.test(g)) : [grounds]; }
  catch { return []; }
  return groundsList.flatMap((g) => {
    let files: string[];
    try { files = fs.readdirSync(groundDir(g)); } catch { return []; }
    return files.filter((name) => name.endsWith('.json') && THREAD_ID.test(name.slice(0, -5))).flatMap((name) => {
      try {
        const item = JSON.parse(fs.readFileSync(path.join(groundDir(g), name), 'utf8')) as HelmThread;
        return item.grounds === g && `${item.id}.json` === name ? [item] : [];
      } catch { return []; }
    });
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}
export function readThread(id: string, grounds?: string): HelmThread | undefined {
  if (!THREAD_ID.test(id)) return undefined;
  if (grounds === undefined) return listThreads().find((item) => item.id === id);
  try {
    const item = JSON.parse(fs.readFileSync(fileOf(grounds, id), 'utf8')) as HelmThread;
    return item.id === id && item.grounds === grounds ? item : undefined;
  } catch { return undefined; }
}
function update(id: string, change: (item: HelmThread) => HelmThread): HelmThread {
  const found = readThread(id);
  if (!found) throw new ThreadError('Conversation not found', 404);
  return withDirLock(`${fileOf(found.grounds, id)}.lock`, () => {
    const item = readThread(id, found.grounds);
    if (!item) throw new ThreadError('Conversation not found', 404);
    const next = change(item);
    save(next);
    return next;
  }, { staleMs: 30_000, waitMs: 2000, busy: () => new ThreadError('This conversation is busy, try again', 409) });
}
function open(item: HelmThread): void {
  if (item.state === 'resolved') throw new ThreadError('Reopen this conversation before adding to it', 409);
}
const nextAt = (item: HelmThread, now: Date) => new Date(Math.max(now.getTime(), Date.parse(item.updatedAt) + 1)).toISOString();
function message(text: unknown, files: readonly DecisionUpload[]): string {
  if ((text === undefined || text === '') && files.length) return '';
  return threadWords(text);
}
function uploads(id: string, grounds: string, files: readonly DecisionUpload[], maxBytes: number): Attachment[] {
  if (files.length > ANSWER_FILES_MAX) throw new ThreadError(`Attach at most ${ANSWER_FILES_MAX} files`, 413);
  const checked = files.map((file) => {
    const name = path.basename(file.name);
    if (!name || name === '.' || name === '..' || name !== file.name || path.win32.basename(name) !== name) throw new ThreadError('Choose a file with a valid name');
    if (file.data.length > maxBytes) throw new ThreadError('The attachment is too large', 413);
    return { ...file, type: answerFileType(name, file.data) };
  });
  const dir = path.join(groundDir(grounds), id);
  if (checked.length) fs.mkdirSync(dir, { recursive: true });
  return checked.map((file) => {
    const ext = path.extname(file.name), base = file.name.slice(0, -ext.length || undefined);
    let name = file.name, n = 2;
    while (fs.existsSync(path.join(dir, name))) name = `${base}-${n++}${ext}`;
    const destination = path.join(dir, name);
    fs.writeFileSync(destination, file.data, { flag: 'wx' });
    return { name, path: destination, bytes: file.data.length, type: file.type };
  });
}
function aboutTitle(about: string | undefined): string | undefined {
  if (!about) return undefined;
  const id = about.replace(/^(work|chore):/, ''), lane = laneOf(id);
  try { return lane ? dispatchThreadTitle(storedDescriptor(id, lane)?.brief) : undefined; }
  catch { return undefined; }
}
/**
 * Start a conversation. `id` is the glass's submission id: the page opens the
 * conversation under it before the helm's files are written. A second start
 * under an id that exists is refused.
 */
export function startThread(input: { grounds: string; text: unknown; uploads?: DecisionUpload[]; maxBytes?: number; about?: string; via?: ThreadVia; title?: string; relay?: ThreadRelay; now?: Date; id?: string }): HelmThread {
  const text = message(input.text, input.uploads ?? []), id = input.id ?? randomUUID(), at = (input.now ?? new Date()).toISOString();
  groundDir(input.grounds);
  if (input.id !== undefined && (!THREAD_ID.test(input.id) || readThread(input.id))) throw new ThreadError('This conversation already exists', 409);
  if (input.about !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(input.about)) throw new ThreadError('Choose a valid dispatch');
  const title = input.title ? threadWords(input.title, 'a title', 200) : (aboutTitle(input.about) ?? (text.split('\n')[0] || input.uploads?.[0]?.name || 'Attachment').slice(0, 200));
  const attachments = uploads(id, input.grounds, input.uploads ?? [], input.maxBytes ?? 10 * 1024 * 1024);
  const item: HelmThread = { id, grounds: input.grounds, title, text, attachments,
    kind: input.via === 'chat' ? 'thread' : 'untriaged', state: 'open', notes: { decided: [], open: [] },
    rounds: [{ at, entries: [{ by: 'person', via: input.via ?? 'glass', text, attachments, at, ...(input.id ? { submission: input.id } : {}) }] }],
    createdAt: at, updatedAt: at, lastPersonAt: at, ...(input.about ? { about: input.about } : {}), ...(input.relay ? { relay: input.relay } : {}) };
  save(item);
  if (input.via !== 'chat') remindThreads(input.grounds, 900_000, Date.parse(at));
  return item;
}
/**
 * Add the person's message. With `submission` (the glass's submission id), a
 * message that conversation already holds is not added again.
 */
export function postThread(id: string, input: { text: unknown; uploads?: DecisionUpload[]; maxBytes?: number; via?: ThreadVia; source?: string; now?: Date; submission?: string }): HelmThread {
  const text = message(input.text, input.uploads ?? []);
  const item = update(id, (item) => {
    if (input.submission && threadHoldsSubmission(item, input.submission)) return item;
    open(item);
    const at = nextAt(item, input.now ?? new Date());
    if (item.rounds.length >= THREAD_MESSAGES_MAX) throw new ThreadError('This conversation needs a report or plan before more messages', 409);
    const attachments = uploads(id, item.grounds, input.uploads ?? [], input.maxBytes ?? 10 * 1024 * 1024);
    const relay = item.relay && input.source ? { relay: { ...item.relay, sources: [...item.relay.sources, input.source].slice(-THREAD_MESSAGES_MAX) } } : {};
    const entry: ThreadEntry = { by: 'person', via: input.via ?? 'glass', text, attachments, at, ...(input.submission ? { submission: input.submission } : {}) };
    return { ...item, ...relay, state: 'open', rounds: [...item.rounds, { at, entries: [entry] }], updatedAt: at, lastPersonAt: at, notifiedAt: undefined };
  });
  if (input.via !== 'chat') remindThreads(item.grounds, 900_000, Date.parse(item.lastPersonAt));
  return item;
}
/** Whether a message from this glass submission is already in the conversation. */
export function threadHoldsSubmission(item: HelmThread, submission: string): boolean {
  return item.rounds.some((round) => round.entries.some((entry) => 'by' in entry && entry.by === 'person' && entry.submission === submission));
}
/** The helm's own words in the conversation, after whatever the person said last. */
export function sayThread(id: string, input: { text: unknown; uploads?: DecisionUpload[]; maxBytes?: number; now?: Date }): HelmThread {
  const text = message(input.text, input.uploads ?? []);
  return update(id, (item) => {
    open(item);
    const at = nextAt(item, input.now ?? new Date());
    sayInThread(item, text, [], at); // refuse a full round before writing any file
    return sayInThread(item, text, uploads(id, item.grounds, input.uploads ?? [], input.maxBytes ?? 10 * 1024 * 1024), at);
  });
}
/**
 * Triage, notes and resolving update a glass thread quietly. A thread relayed
 * from Slack still records them as responses: the mirror sends each new
 * response back to the Slack thread, and the person there sees nothing else.
 */
const relayResponse = (item: HelmThread, at: string, text: string): HelmThread => item.relay ? recordThreadResponse(item, at, text) : item;
export const triageThread = (id: string, kind: unknown, now = new Date()) => update(id, (item) => { const at = nextAt(item, now); return relayResponse(classifyThread(item, kind, at), at, kind === 'thread' ? 'Discussion started' : 'Bait received'); });
/**
 * A `kind:ref` link as the entry it adds: `dispatched:`, `report:`, `planned:`
 * or `pr:` adds a link entry; `decision:<key>` adds an existing card. The card
 * must exist and belong to no other conversation.
 */
function threadLinkEntry(link: string, text: string | undefined, at: string, thread: string): ThreadEntry {
  const split = link.indexOf(':'), kind = link.slice(0, split), ref = link.slice(split + 1);
  if (kind === 'decision') {
    const key = ref.startsWith('decision:') ? ref : `decision:${ref}`;
    const card = readDecision(key) ?? readArchivedDecision(key);
    if (!card) throw new ThreadError(`No card ${key}`, 404);
    if (card.thread !== undefined && card.thread !== thread) throw new ThreadError(`${key} already belongs to another conversation`, 409);
    return { card: key };
  }
  if (!THREAD_LINK_KINDS.includes(kind as ThreadLinkKind) || !ref || ref.length > 1000 || (kind === 'planned' && !ref.startsWith('https://')) || (kind === 'pr' && !parsePrRef(ref))) throw new ThreadError('Choose a dispatch, report, card, PR or HTTPS plan link');
  return { link: kind as ThreadLinkKind, ref, text: threadWords(text ?? ref, 'a link note', 1000), at };
}
const hasCard = (item: HelmThread, key: string) => item.rounds.some((round) => round.entries.some((entry) => 'card' in entry && entry.card === key));
/** Add link entries; a card already in the conversation is not added twice. */
function addLinks(item: HelmThread, entries: readonly ThreadEntry[]): HelmThread {
  return entries.reduce((next, entry) => ('card' in entry && hasCard(next, entry.card) ? next : appendThreadEntry(next, entry)), item);
}
/** Record the conversation on each card a link added, so its modal shows the notes and a replacement stays here. */
function claimCards(id: string, entries: readonly ThreadEntry[]): void {
  for (const entry of entries) if ('card' in entry) setDecisionThread(entry.card, id);
}
export function noteThread(id: string, notes: { decided?: string[]; open?: string[]; link?: string; text?: string }, now = new Date()): HelmThread {
  let added: ThreadEntry[] = [];
  const item = update(id, (item) => {
    open(item);
    const at = nextAt(item, now);
    const lines = (list: string[]) => {
      if (list.length > 50) throw new ThreadError('Keep notes to 50 lines');
      return list.filter((s) => s.trim()).map((s) => threadWords(s, 'a note', 2000));
    };
    added = notes.link ? [threadLinkEntry(notes.link, notes.text, at, id)] : [];
    const entry = added[0];
    const newCard = !!entry && 'card' in entry && !hasCard(item, entry.card);
    const noted = notes.decided !== undefined || notes.open !== undefined;
    const { rounds } = addLinks(item, added);
    const said = newCard ? THREAD_CARD_READY : entry && 'text' in entry ? entry.text : THREAD_NOTES_UPDATED;
    const next: HelmThread = { ...item, rounds, ...(noted ? { notesAt: at } : {}), notes: { decided: notes.decided === undefined ? item.notes.decided : lines(notes.decided), open: notes.open === undefined ? item.notes.open : lines(notes.open) }, updatedAt: at, lastHelmAt: at };
    // A new card is a reply the person reads, as man ask --thread records it; other links update the thread quietly.
    return newCard ? recordThreadResponse(next, at, said) : relayResponse(next, at, said);
  });
  claimCards(id, added);
  return item;
}
/**
 * A conversation the helm opens to collect a discussion that spans cards,
 * dispatches or chat sessions. Its `detail` is the helm's first message, such
 * as a summary of the chat so far; without one, the title is the response.
 * It is unread for the person until shown, and nothing waits on the helm.
 */
export function startHelmThread(input: { grounds: string; title: unknown; detail?: unknown; links?: readonly string[]; now?: Date }): HelmThread {
  groundDir(input.grounds);
  const id = randomUUID(), at = (input.now ?? new Date()).toISOString();
  const title = threadWords(input.title, 'a title', 200);
  const detail = input.detail === undefined ? undefined : threadWords(input.detail, 'a summary');
  const links = (input.links ?? []).map((link) => threadLinkEntry(link, undefined, at, id));
  const opened: HelmThread = { id, grounds: input.grounds, title, text: detail ?? '', attachments: [], kind: 'thread', state: 'open', startedBy: 'helm',
    notes: { decided: [], open: [] }, rounds: [{ at, entries: [] }], createdAt: at, updatedAt: at, lastPersonAt: at, lastHelmAt: at };
  const said = detail !== undefined ? sayInThread(opened, detail, [], at) : recordThreadResponse(opened, at, title);
  const item = addLinks(said, links);
  save(item);
  claimCards(id, links);
  return item;
}
/** Link a dispatch to a conversation, named for its brief. Quiet: the person reads the dispatch's own state. */
export function linkThreadDispatch(id: string, dispatch: string, brief: string | undefined, now = new Date()): HelmThread {
  return noteThread(id, { link: `dispatched:${dispatch}`, text: dispatchThreadTitle(brief) ?? dispatch }, now);
}
/** Refuse a link before the work it names starts: the conversation must be open or tracking, on these grounds. */
export function checkThreadForLink(id: string, grounds: string): HelmThread {
  const item = readThread(id);
  if (!item) throw new ThreadError('Conversation not found', 404);
  if (item.grounds !== grounds) throw new ThreadError('This conversation belongs to another grounds', 409);
  open(item);
  return item;
}
export function linkThreadCard(id: string, key: string, now = new Date()): HelmThread {
  return update(id, (item) => {
    open(item);
    if (hasCard(item, key)) return item;
    const { rounds } = appendThreadEntry(item, { card: key });
    const at = nextAt(item, now);
    return recordThreadResponse({ ...item, rounds, updatedAt: at, lastHelmAt: at }, at, THREAD_CARD_READY);
  });
}
/** Replace every currently failed dispatch, retaining its history and linking the replacement. */
function supersedeFailedDispatches(item: HelmThread, replacement: string, at: string): { thread: HelmThread; entry: ThreadEntry } {
  const failed = threadTrackedItems(item).filter((tracked) => tracked.kind === 'dispatch' && tracked.status === 'failed');
  if (!failed.length) throw new ThreadError('This conversation has no failed dispatch to replace');
  const entry = threadLinkEntry(replacement, undefined, at, item.id);
  if (!('card' in entry) && !('link' in entry && (entry.link === 'dispatched' || entry.link === 'pr'))) throw new ThreadError('Choose a dispatch, PR or card as the replacement');
  if ('link' in entry && entry.link === 'dispatched') {
    const dispatch = entry.ref.replace(/^(work|chore):/, '');
    if (failed.some((tracked) => tracked.ref === dispatch)) throw new ThreadError('Choose a replacement other than the failed dispatch');
    if (!laneOf(dispatch)) throw new ThreadError('Replacement dispatch not found', 404);
  }
  const links: ThreadEntry[] = [entry];
  // An earlier dispatched outcome is still history when the new outcome replaces it.
  if (item.outcome?.kind === 'dispatched' && item.outcome.ref && !item.rounds.some((round) => round.entries.some((linked) => 'link' in linked && linked.link === 'dispatched' && linked.ref.replace(/^(work|chore):/, '') === item.outcome!.ref))) {
    links.unshift({ link: 'dispatched', ref: item.outcome.ref, text: item.outcome.note, at });
  }
  return { thread: { ...addLinks(item, links), supersessions: [...(item.supersessions ?? []), ...failed.map((tracked) => ({ dispatch: tracked.ref, replacement, at }))] }, entry };
}

/** Resolving tracks unfinished work; an explicit replacement supersedes failed dispatches and is tracked itself. */
export function resolveThread(id: string, outcome: unknown, note: unknown, now = new Date(), supersededBy?: string): HelmThread {
  let replacement: ThreadEntry | undefined;
  const resolved = update(id, (item) => {
    const at = nextAt(item, now), result = threadOutcome(outcome, note, at);
    const superseded = supersededBy === undefined ? undefined : supersedeFailedDispatches(item, supersededBy, at);
    replacement = superseded?.entry;
    const settled = { ...(superseded?.thread ?? item), outcome: result, updatedAt: at, lastHelmAt: at };
    return relayResponse({ ...settled, state: settledState(threadTrackedItems(settled, { now: now.getTime() })) }, at, result.note);
  });
  if (replacement) claimCards(id, [replacement]);
  return resolved;
}
/** Tracking threads close when their work finishes and return to the person when it stalls. Only the helm wait runs this. */
export function trackThreads(grounds?: string, now = Date.now()): HelmThread[] {
  const changed: HelmThread[] = [];
  for (const item of listThreads(grounds)) {
    if (item.state !== 'tracking') continue;
    const next = update(item.id, (latest) => trackingTransition(latest, threadTrackedItems(latest, { now }), nextAt(latest, new Date(now))) ?? latest);
    if (next.state !== 'tracking') changed.push(next);
  }
  return changed;
}
export function reopenThread(id: string, now = new Date()): HelmThread {
  const item = update(id, (item) => {
    const at = nextAt(item, now);
    return { ...item, state: 'open', outcome: undefined, reopenedAt: at, updatedAt: at, lastPersonAt: at, lastHelmAt: undefined, notifiedAt: undefined };
  });
  remindThreads(item.grounds, 900_000, now.getTime());
  return item;
}
export function threadView(item: HelmThread, person = THREAD_PERSON): ThreadView {
  const cards = threadCards(item);
  return { ...item, ...responseState(item, person, cards), tracked: threadTrackedItems(item), cards };
}
function threadCards(item: HelmThread): ThreadView['cards'] {
  const keys = [...new Set(item.rounds.flatMap((round) => round.entries.flatMap((entry) => 'card' in entry ? [entry.card] : [])))];
  return keys.flatMap((key) => {
    const card = readDecision(key) ?? readArchivedDecision(key);
    if (!card) return [];
    const answer = readDecisionAnswer(key);
    return [{ key, title: card.title, options: card.options, ...(answer ? { answer: { option: answer.option, text: answer.text, attachments: answer.attachments, answeredAt: answer.answeredAt } } : {}), ...(card.withdrawal ? { withdrawal: card.withdrawal } : {}), standing: !card.withdrawal && !!readDecision(key) && !answer }];
  });
}
function newestPersonAt(item: HelmThread): string {
  return threadCards(item).reduce((at, card) => card.answer && card.answer.answeredAt > at ? card.answer.answeredAt : at, item.lastPersonAt);
}
export function threadSummaries(grounds?: string, now = Date.now()): ThreadSummary[] {
  return listThreads(grounds).filter((item) => item.state !== 'resolved' || responseState(item, THREAD_PERSON, threadCards(item)).unreadResponse || now - Date.parse(item.updatedAt) < 86400_000).map((item) => ({
    ...responseState(item, THREAD_PERSON, threadCards(item)), id: item.id, grounds: item.grounds, kind: item.kind, title: item.title, state: item.state, updatedAt: item.updatedAt,
    roundCount: item.rounds.length, ...(item.about ? { about: item.about } : {}), ...(item.notes.open[0] ? { openLine: item.notes.open[0] } : {}),
    cards: threadCards(item).filter((card) => card.standing).map((card) => card.key),
    waitingForHelm: item.state === 'open' && (!item.lastHelmAt || newestPersonAt(item) > item.lastHelmAt), ...(item.outcome ? { outcome: item.outcome } : {}), ...(item.startedBy ? { startedBy: item.startedBy } : {}) }));
}
function threadWake(item: HelmThread): { at: string; text: string } | undefined {
  if (item.state !== 'open' || (item.lastHelmAt && item.lastPersonAt <= item.lastHelmAt)) return undefined;
  const round = item.rounds.find((round) => round.at === item.lastPersonAt);
  const words = round?.entries.flatMap((entry) => 'by' in entry && entry.by === 'person'
    ? [entry.text.trim() || entry.attachments.map((file) => file.name).join(', ')] : []).filter(Boolean).join(' ');
  if (words) return { at: item.lastPersonAt, text: words };
  if (item.reopenedAt === item.lastPersonAt) return { at: item.lastPersonAt, text: 'Conversation reopened' };
  return undefined;
}
export function threadNoticeStands(notice: Notice): boolean {
  const item = notice.refId ? readThread(notice.refId) : undefined;
  if (!item) return false;
  const wake = threadWake(item);
  return !!wake && (notice.stateHash === wake.at || (!notice.stateHash && notice.text === `${item.title}: ${wake.text}`));
}
function dueThreadCards(item: HelmThread, cards: ReadonlyMap<string, DecisionMeta>, remindMs: number, now: number): DecisionMeta[] {
  if (remindMs <= 0) return [];
  const keys = new Set(item.rounds.flatMap((round) => round.entries.flatMap((entry) => 'card' in entry ? [entry.card] : [])));
  return [...keys].flatMap((key) => {
    const card = cards.get(key);
    const since = item.cardRemindedAt?.[key] ?? card?.askedAt;
    return card && since && now - Date.parse(since) >= remindMs ? [card] : [];
  });
}
export function remindThreads(grounds?: string, remindMs = 900_000, now = Date.now()): void {
  const threads = listThreads(grounds);
  const hasCards = threads.some((item) => item.rounds.some((round) => round.entries.some((entry) => 'card' in entry)));
  const cards = new Map(hasCards && remindMs > 0 ? standingDecisions(now).map((card) => [card.key, card]) : []);
  for (const item of threads) {
    if (!dueThreadCards(item, cards, remindMs, now).length) continue;
    update(item.id, (latest) => {
      const cardRemindedAt = { ...latest.cardRemindedAt };
      for (const card of dueThreadCards(latest, cards, remindMs, now)) {
        const since = cardRemindedAt[card.key] ?? card.askedAt;
        postNotice({ kind: 'decision-reminder', refId: card.key, grounds: latest.grounds, repo: card.repo, stateHash: card.stateHash,
          text: `${card.key}: ${card.title} · unanswered ${ageLabel(now - Date.parse(card.askedAt))}`,
          dedupeKey: `decision-reminder-${card.key}-${card.stateHash}-${since}` });
        cardRemindedAt[card.key] = new Date(now).toISOString();
      }
      return { ...latest, cardRemindedAt };
    });
  }
  for (const item of threads) {
    if (item.notifiedAt || !threadWake(item)) continue;
    update(item.id, (latest) => {
      const wake = threadWake(latest);
      if (latest.notifiedAt || !wake) return latest;
      postNotice({ kind: 'thread', refId: latest.id, grounds: latest.grounds, text: `${latest.title}: ${wake.text}`,
        stateHash: wake.at, dedupeKey: `thread-${latest.id}-${wake.at}` });
      return { ...latest, notifiedAt: new Date(now).toISOString() };
    });
  }
}
export function expireIdleThreads(grounds?: string, now = Date.now()): void {
  for (const item of listThreads(grounds)) {
    if (item.state === 'open' && item.kind === 'thread' && now - Date.parse(newestPersonAt(item)) >= THREAD_IDLE_MS && !threadCards(item).some((card) => card.standing)) resolveThread(item.id, 'dropped', 'No new message for seven days', new Date(now));
  }
}
export function resolveThreadFile(id: string, name: string): string | undefined {
  if (path.basename(name) !== name || path.win32.basename(name) !== name || name === '.' || name === '..') return undefined;
  const item = readThread(id);
  const attachment = item?.rounds.flatMap((round) => round.entries.flatMap((entry) => 'attachments' in entry ? entry.attachments : [])).find((file) => file.name === name);
  if (!attachment || !item) return undefined;
  const file = path.join(groundDir(item.grounds), id, name);
  try { return attachment.path === file && fs.lstatSync(file).isFile() ? file : undefined; }
  catch { return undefined; }
}

/** The conversation a wharf's Slack request opened on this boat, if any. */
export function relayedThread(wharf: string, request: string): HelmThread | undefined {
  return listThreads().find((item) => item.relay?.wharf === wharf && item.relay.request === request);
}
/** Record what the wharf has heard of a relayed conversation. It changes nothing a person or the helm sees. */
export function markThreadRelay(id: string, change: Pick<ThreadRelay, 'told' | 'sentSeq'>): HelmThread {
  return update(id, (item) => (item.relay ? { ...item, relay: { ...item.relay, ...change } } : item));
}

/** A through cursor never acknowledges a response newer than the one displayed. */
export function markThreadResponsesSeen(id: string, through: unknown, person = THREAD_PERSON): HelmThread {
  return update(id, item => acknowledgeThreadResponse(item, person, through));
}
export function dismissThreadNotice(id: string, through: unknown, person = THREAD_PERSON): HelmThread {
  return update(id, item => acknowledgeThreadResponse(item, person, through, true));
}
export function threadSubscriberNotices(person = THREAD_PERSON) {
  return listThreads().flatMap(item => pendingThreadNotice(item, person, threadCards(item)) ?? []);
}
