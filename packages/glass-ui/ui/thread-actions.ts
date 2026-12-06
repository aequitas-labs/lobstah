import type { ThreadView } from '@lobstah/core';
import { backend } from './backend.js';
import { getState, setState } from './store.js';
import type { DecisionDraft, PendingMessage } from './store.js';
import { receive, setDraft, toastTitle } from './actions.js';
import { newSubmissionId, submissionFingerprint, submit, takesSubmissions } from './submissions.js';
import { showToast } from './components/toast.js';

export function openMessage(about?: string, grounds?: string): void {
  const existing = about ? getState().snapshot?.threads?.find((t) => t.about === about && t.state !== 'resolved') : undefined;
  if (existing) {
    setState({ focusComposer: existing.id });
    openThread(existing.id);
    return;
  }
  setState({ messageSheet: { about, grounds } });
}
export function closeMessage(): void {
  setState({ messageSheet: undefined });
}
let threadPushed = false;
let threadScroll: number | undefined;
export function openThread(id: string): void {
  const hash = `#thread/${encodeURIComponent(id)}`;
  if (location.hash === hash) return;
  threadPushed = true;
  threadScroll = window.scrollY;
  location.hash = hash;
}
export function routeThread(id: string | null): void {
  const closing = id === null && !!getState().threadSheet;
  if (id === null) threadPushed = false;
  if ((getState().threadSheet ?? null) !== id) setState({ threadSheet: id });
  if (closing && threadScroll !== undefined) {
    const y = threadScroll;
    threadScroll = undefined;
    setTimeout(() => window.scrollTo(0, y), 0);
  }
}
export function closeThreadSheet(): void {
  if (!getState().threadSheet) return;
  if (threadPushed) {
    threadPushed = false;
    history.back();
    return;
  }
  history.replaceState(null, '', '#helm');
  routeThread(null);
  setState({ route: 'helm' });
}
export async function sendMessage(key: string, target: { id?: string; grounds?: string; about?: string }): Promise<string | undefined> {
  const state = getState(),
    draft = state.drafts[key];
  if (draft?.sending) return;
  const fail = (error: string) => {
    setDraft(key, { sending: false, error });
    return error;
  };
  if (!draft || (!draft.text.trim() && !draft.files.length)) return fail('Write a message or attach a file');
  if (!state.snapshot?.focusToken) return fail('Reload the page to send');
  if (takesSubmissions()) {
    const fingerprint = submissionFingerprint({ target, text: draft.text, files: draft.files.map((f) => f.name) });
    const submission = draft.submission && draft.submissionFor === fingerprint ? draft.submission : newSubmissionId();
    void deliverMessage(holdMessage(key, draft, target, submission), state.snapshot.focusToken);
    return undefined;
  }
  if (!target.id) {
    void startThread(holdMessage(key, draft, target, newSubmissionId()), state.snapshot.focusToken);
    return undefined;
  }
  setDraft(key, { sending: true, error: undefined });
  try {
    const response = await backend().request<{ ok?: boolean; reason?: string; item?: ThreadView }>(
      'thread-post',
      {
        ...target,
        text: draft.text,
        files: draft.files.map(({ name, data }) => ({ name, data })),
      },
      state.snapshot.focusToken,
    );
    if (!response.ok || !response.body.ok || !response.body.item) return fail(response.body.reason ?? 'The message could not be sent');
    setDraft(key, { text: '', files: [], sending: false, error: undefined });
    try {
      receive(await backend().snapshot());
    } catch {}
    return undefined;
  } catch {
    return fail('The message could not be sent');
  }
}
function holdMessage(key: string, draft: DecisionDraft, target: PendingMessage['target'], submission: string): PendingMessage {
  const message: PendingMessage = {
    submission,
    thread: target.id ?? submission,
    kind: target.id ? 'thread-post' : 'thread-start',
    target,
    draftKey: key,
    text: draft.text,
    files: draft.files,
    at: new Date().toISOString(),
    state: 'sending',
  };
  setState({ pendingMessages: [...(getState().pendingMessages ?? []), message] });
  setDraft(key, { text: '', files: [], sending: false, error: undefined, submission: undefined, submissionFor: undefined });
  if (!target.id) {
    if (history.state?.glassOverlay) {
      const { glassOverlay: _overlay, ...rest } = history.state;
      history.replaceState(rest, '', location.href);
    }
    closeMessage();
    openThread(message.thread);
    routeThread(message.thread);
  }
  return message;
}

async function startThread(message: PendingMessage, token: string): Promise<void> {
  const payload = { ...message.target, text: message.text, files: message.files.map(({ name, data }) => ({ name, data })) };
  let started: ThreadView | undefined;
  let reason: string | undefined;
  try {
    const response = await backend().request<{ ok?: boolean; reason?: string; item?: ThreadView }>('thread-start', payload, token);
    started = response.ok && response.body.ok ? response.body.item : undefined;
    reason = response.body.reason;
  } catch {}
  if (!started) return unsent(message, reason ?? MESSAGE_UNSENT, false);
  setState({
    pendingMessages: (getState().pendingMessages ?? []).filter((m) => m.submission !== message.submission),
    startedThreads: { ...getState().startedThreads, [started.id]: started },
  });
  if (getState().threadSheet === message.thread) {
    history.replaceState(history.state, '', `#thread/${encodeURIComponent(started.id)}`);
    routeThread(started.id);
  }
  try {
    receive(await backend().snapshot());
  } catch {}
}

export const MESSAGE_UNSENT = "Your message didn't go through. Try again.";

export function messageUnsentToast(title: string | undefined): string {
  return title
    ? `Your message in “${toastTitle(title)}” didn't go through. Open it to try again.`
    : "Your message to the helm didn't go through. Open it to try again.";
}

async function deliverMessage(message: PendingMessage, token: string): Promise<void> {
  const payload = { ...message.target, text: message.text, files: message.files.map(({ name, data }) => ({ name, data })) };
  const outcome = await submit(message.kind, message.submission, payload, token, MESSAGE_UNSENT);
  if (outcome.state === 'failed') return unsent(message, outcome.reason, outcome.retrySame);
  setState({
    pendingMessages: (getState().pendingMessages ?? []).map((m) => (m.submission === message.submission ? { ...m, state: 'sent' } : m)),
  });
  try {
    receive(await backend().snapshot());
  } catch {}
}

function unsent(message: PendingMessage, reason: string, retrySame: boolean): void {
  setState({ pendingMessages: (getState().pendingMessages ?? []).filter((m) => m.submission !== message.submission) });
  const typed = getState().drafts[message.draftKey];
  const untouched = !typed || (!typed.text.trim() && typed.files.length === 0);
  const text = untouched ? message.text : [message.text, typed.text].filter((t) => t.trim()).join('\n\n');
  const files = untouched ? message.files : [...message.files, ...typed.files];
  const keep = untouched && retrySame;
  setDraft(message.draftKey, {
    text,
    files,
    error: reason,
    submission: keep ? message.submission : undefined,
    submissionFor: keep ? submissionFingerprint({ target: message.target, text, files: files.map((f) => f.name) }) : undefined,
  });
  if (message.kind === 'thread-start' && getState().threadSheet === message.thread) closeThreadSheet();
  const title = message.kind === 'thread-post' ? getState().snapshot?.threads?.find((t) => t.id === message.thread)?.title : undefined;
  const grounds = message.draftKey.split(':')[1] || undefined;
  showToast(messageUnsentToast(title), {
    open: () => {
      if (message.kind === 'thread-start') return openMessage(message.target.about, message.target.grounds ?? grounds);
      setState({ focusComposer: message.thread });
      openThread(message.thread);
    },
  });
}

export function settlePendingMessages(view: ThreadView): void {
  const pending = getState().pendingMessages ?? [];
  const shown = new Set(
    view.rounds.flatMap((round) =>
      round.entries.flatMap((entry) => ('by' in entry && entry.by === 'person' && entry.submission ? [entry.submission] : [])),
    ),
  );
  if (pending.some((m) => shown.has(m.submission))) setState({ pendingMessages: pending.filter((m) => !shown.has(m.submission)) });
}

export async function reopenConversation(id: string): Promise<string | undefined> {
  const token = getState().snapshot?.focusToken;
  if (!token) return 'Reload the page to reopen';
  try {
    const response = await backend().request('thread-reopen', { id }, token);
    if (!response.ok || !response.body.ok) return response.body.reason ?? 'The conversation could not be reopened';
    receive(await backend().snapshot());
  } catch {
    return 'The conversation could not be reopened';
  }
}

export async function markThreadResponseSeen(id: string, through: number): Promise<boolean> {
  const token = getState().snapshot?.focusToken;
  if (!token) return false;
  try {
    const response = await backend().request('thread-seen', { id, through }, token);
    if (response.ok && response.body.ok) {
      receive(await backend().snapshot());
      return true;
    }
  } catch {}
  return false;
}
