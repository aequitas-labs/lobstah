import type { RunResult, RunState } from '@lobstah/core';
import { html } from '../html.js';
import { ageText } from './age.js';
import { DISPATCH_STATE_ICON } from './icons.js';

export type RunStatus = 'running' | 'succeeded' | 'failed' | 'timed-out' | 'stopped' | 'declined';

export const RUN_DECLINE = 'Decline';

const WORD: Record<RunStatus, string> = {
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  'timed-out': 'Timed out',
  stopped: 'Stopped',
  declined: 'Declined',
};

const TONE: Record<RunStatus, string> = {
  running: 'warn',
  succeeded: 'ok',
  failed: 'bad',
  'timed-out': 'bad',
  stopped: 'dim',
  declined: 'dim',
};

export function runStatus(state: RunState | undefined, result: RunResult | undefined, busy = false): RunStatus | undefined {
  if (busy || state === 'running') return 'running';
  if (result) {
    if (result.timedOut) return 'timed-out';
    if (result.stopped) return 'stopped';
    return result.exitCode === 0 ? 'succeeded' : 'failed';
  }
  return state;
}

export function runDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 10) return `${secs.toFixed(1)}s`;
  if (secs < 60) return `${Math.round(secs)}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${Math.round(secs % 60)}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function runStatusLabel(status: RunStatus, result?: RunResult, startedAt?: string): string {
  const parts = [WORD[status]];
  if (result && status !== 'stopped') parts.push(`exit ${result.timedOut ? 124 : result.exitCode}`);
  if (result && result.durationMs > 0) parts.push(runDuration(result.durationMs));
  if (status === 'running' && startedAt) parts.push(`started ${new Date(startedAt).toLocaleTimeString()}`);
  return parts.join(' · ');
}

const svg = (body: string) =>
  html`<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" dangerouslySetInnerHTML=${{ __html: body }}></svg>`;

const ICON: Record<RunStatus, unknown> = {
  succeeded: svg('<path d="M3 8.5l3.2 3.2L13 4.8"/>'),
  failed: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  'timed-out': svg('<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.4 1.6"/>'),
  running: svg(
    '<g class="runspin"><circle cx="8" cy="8" r="6" stroke-opacity="0.3"/><path d="M8 2a6 6 0 0 1 6 6"/></g><circle class="rundot" cx="8" cy="8" r="4" fill="currentColor" stroke="none"/>',
  ),
  stopped: svg('<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" stroke="none"/>'),
  declined: svg('<circle cx="8" cy="8" r="6.2"/><path d="M3.6 12.4l8.8-8.8"/>'),
};

export const RunKindIcon = html`<span class="runkind" role="img" aria-label="Run card" title="Run card">${svg(
  '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" stroke-width="1.5"/><path d="M4.6 6.3l2 1.7-2 1.7M8.4 10h3" stroke-width="1.5"/>',
)}</span>`;

export function RunStatusIcon({
  status,
  result,
  startedAt,
  label: named,
}: {
  status: RunStatus;
  result?: RunResult;
  startedAt?: string;
  label?: string;
}) {
  const label = named ?? runStatusLabel(status, result, startedAt);
  return html`<span class=${`runicon run-${status} ${TONE[status]}`} role="img" aria-label=${label} title=${label}>${ICON[status]}</span>`;
}

export type VerbIconVerb = 'working' | 'needs-decision' | 'blocked' | 'paused' | 'done' | 'failed' | 'queued' | 'limited' | 'unknown';

export type VerbTone = 'ok' | 'warn' | 'bad' | 'dim' | 'info';

const VERB_WORD: Record<VerbIconVerb, string> = {
  working: 'Working',
  'needs-decision': 'Needs decision',
  blocked: 'Blocked',
  paused: 'Paused',
  done: 'Done',
  failed: 'Failed',
  queued: 'Queued',
  limited: 'Limited',
  unknown: 'Unknown',
};

export const VERB_TONE: Record<VerbIconVerb, VerbTone> = {
  working: 'warn',
  'needs-decision': 'info',
  blocked: 'bad',
  paused: 'dim',
  done: 'ok',
  failed: 'bad',
  queued: 'dim',
  limited: 'bad',
  unknown: 'dim',
};

export const isIconVerb = (verb: string): verb is VerbIconVerb => Object.hasOwn(VERB_WORD, verb);

export function verbIconLabel(verb: VerbIconVerb, at?: string, waitingOn?: string): string {
  const parts = [VERB_WORD[verb]];
  if (at && Number.isFinite(Date.parse(at))) parts.push(ageText(at));
  if (waitingOn) parts.push(`waiting on ${waitingOn}`);
  return parts.join(' · ');
}

const VERB_ICON: Record<VerbIconVerb, unknown> = {
  ...DISPATCH_STATE_ICON,
  working: ICON.running,
  'needs-decision': svg(
    '<g transform="scale(0.6667)" stroke-width="2.4"><path d="M7.5 12.5V6a1.5 1.5 0 0 1 3 0v5"/><path d="M10.5 10.5V4a1.5 1.5 0 0 1 3 0v6.5"/><path d="M13.5 10.5V5.5a1.5 1.5 0 0 1 3 0v5.5"/><path d="M16.5 11V8.5a1.5 1.5 0 0 1 3 0V15a7 7 0 0 1-7 7h-1a6 6 0 0 1-4.6-2.2L3.4 16a1.6 1.6 0 0 1 2.5-2l1.6 1.5v-3"/></g>',
  ),
  blocked: svg('<path d="M5.6 2.2h4.8l3.4 3.4v4.8l-3.4 3.4H5.6l-3.4-3.4V5.6z" stroke-width="1.6"/><path d="M5.2 8h5.6"/>'),
  paused: svg(
    '<rect x="4" y="3.5" width="2.6" height="9" rx="0.8" fill="currentColor" stroke="none"/><rect x="9.4" y="3.5" width="2.6" height="9" rx="0.8" fill="currentColor" stroke="none"/>',
  ),
  done: ICON.succeeded,
  failed: ICON.failed,
};

export function VerbIcon({ verb, at, waitingOn }: { verb: VerbIconVerb; at?: string; waitingOn?: string }) {
  const label = verbIconLabel(verb, at, waitingOn);
  return html`<span class=${`runicon verbicon verb-${verb} ${VERB_TONE[verb]}`} role="img" aria-label=${label} title=${label}>${VERB_ICON[verb]}</span>`;
}

export type WorkStateIconState = VerbIconVerb | 'merged' | 'open' | 'closed' | 'removed' | 'withdrawn';

const WORK_STATE_TONE: Record<WorkStateIconState, VerbTone> = {
  ...VERB_TONE,
  merged: 'ok',
  open: 'warn',
  closed: 'dim',
  removed: 'dim',
  withdrawn: 'dim',
};

const WORK_STATE_ICON: Record<WorkStateIconState, unknown> = {
  ...VERB_ICON,
  merged: svg(
    '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="8" r="1.6"/><path d="M4.5 5.1v5.8M4.5 5.1c0 2.4 2.6 2.9 5.4 2.9"/>',
  ),
  open: svg('<circle cx="8" cy="8" r="5.2"/>'),
  closed: svg('<circle cx="8" cy="8" r="5.6"/><path d="M4 12l8-8"/>'),
  removed: svg('<circle cx="8" cy="8" r="5.6" stroke-dasharray="2 2.2"/>'),
  withdrawn: svg('<path d="M3.5 8h9"/>'),
};

export function WorkStateIcon({ state, label }: { state: WorkStateIconState; label: string }) {
  return html`<span class=${`runicon verbicon workstate work-${state} ${WORK_STATE_TONE[state]}`} role="img" aria-label=${label} title=${label}>${WORK_STATE_ICON[state]}</span>`;
}

export function WorkStatePill({ state, label }: { state: WorkStateIconState; label: string }) {
  return html`<span class=${`runicon verbicon workpill work-${state} ${WORK_STATE_TONE[state]}`}><span aria-hidden="true">${WORK_STATE_ICON[state]}</span>${label}</span>`;
}
