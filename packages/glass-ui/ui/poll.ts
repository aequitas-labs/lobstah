import { loadSettings, loadStats, markStale, receive, receiveBeats, refreshDetail } from './actions.js';
import { getState } from './store.js';
import { sendPresence } from './presence.js';
import { backend } from './backend.js';

const DEFAULT_VISIBLE_POLL_MS = 2000;

let inflight = false;
let startedAndNotStopped = false;
let liveSocketOpen = false;
let timer: ReturnType<typeof setInterval> | null = null;
let etag: string | null = null;

const pushedOverWakeSocket = (): boolean => backend().updates === 'pushed-over-wake-socket';

export async function poll(): Promise<void> {
  if (inflight || !startedAndNotStopped) return;
  inflight = true;
  void sendPresence();
  try {
    let answer = await backend().poll(etag);
    const unchangedButCarriedNoBeats = answer.kind === 'unchanged' && !answer.beats;
    if (unchangedButCarriedNoBeats) {
      etag = null;
      answer = await backend().poll(null);
    }
    if (answer.kind === 'unchanged') receiveBeats(answer.beats!);
    else {
      etag = answer.etag;
      receive(answer.snapshot);
    }
    void refreshDetail();
    if (getState().route === 'stats') void loadStats();
    if (getState().route === 'settings') void loadSettings();
  } catch (e) {
    markStale();
  } finally {
    inflight = false;
  }
}

const startPoll = () => {
  if (!timer && !liveSocketOpen && !pushedOverWakeSocket()) timer = setInterval(poll, DEFAULT_VISIBLE_POLL_MS);
};
const stopPoll = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

export function setLive(open: boolean): void {
  liveSocketOpen = open;
  if (open) stopPoll();
  else if (!startedAndNotStopped) return;
  else if (pushedOverWakeSocket()) markStale();
  else if (!document.hidden) {
    void poll();
    startPoll();
  }
}

export function startPolling(): () => void {
  const visibility = () => {
    if (pushedOverWakeSocket()) return;
    if (document.hidden) stopPoll();
    else {
      poll();
      startPoll();
    }
  };
  document.addEventListener('visibilitychange', visibility);
  startedAndNotStopped = true;
  poll();
  if (!document.hidden) startPoll();
  return () => {
    startedAndNotStopped = false;
    document.removeEventListener('visibilitychange', visibility);
    stopPoll();
  };
}
