import type { GlassSettings } from '@lobstah/core';
import type { GlassOlderKind, GlassSnapshot, StatsPage } from '@lobstah/core';
import { withOlder } from '../src/glass-diff.js';
import type { DispatchDetail, GlassOlder, GlassPrefs, GlassRoute, ModalRef } from '../src/glass-diff.js';

export interface RunView {
  id?: string;
  state?: import('@lobstah/core').RunState;
  startedAt?: string;
  finishedAt?: string;
  card?: import('../src/glass-diff.js').DecisionCard;
  busy: boolean;
  output: string;
  next: number;
  result?: import('@lobstah/core').RunResult;
  error?: string;
}

export interface GlassState {
  messageSheet?: { grounds?: string; about?: string };
  focusComposer?: string;

  archivedDecision?: import('@lobstah/core').GlassDecision;
  snapshot: GlassSnapshot | undefined;
  route: GlassRoute;
  reportSheet?: string | null;
  threadSheet?: string | null;
  pendingMessages?: PendingMessage[];
  startedThreads?: Record<string, import('@lobstah/core').ThreadView>;
  prefs: GlassPrefs;
  modal: ModalRef | null;
  detail: DispatchDetail | null;
  older: GlassOlder;
  olderLoading: GlassOlderKind | null;
  olderError: { kind: GlassOlderKind; text: string } | null;
  stale: boolean;
  lobHidden: Record<string, string>;
  focusResults: Record<string, string>;
  runPasskey?: { busy?: boolean; done?: string; error?: string };
  runs?: Record<string, RunView>;
  reviewActions?: Record<string, import('./actions.js').ReviewRequestKind>;
  openStacks?: Record<string, true>;
  preview: boolean;
  drafts: Record<string, DecisionDraft>;
  focusDecision: string | null;
  decisionModal: { key: string | null } | null;
  viewedHere: Record<string, true>;
  alertDismissed: string[];
  lightbox: Lightbox | null;
  stats: StatsPage | null;
  statsError: string | null;
  settings: GlassSettings | null;
  settingsError: string | null;
  statsFocus: string | null;
}

export interface Lightbox {
  src: string;
  name: string;
  images?: Array<{ src: string; name: string }>;
  index?: number;
}

export interface DraftFile {
  name: string;
  bytes: number;
  data: string;
}

export interface DecisionDraft {
  proposalSelection?: string[];
  proposalEditing?: boolean;
  proposalDiff?: string;
  proposalDiffHash?: string;
  proposalLoading?: boolean;
  option?: string;
  text: string;
  files: DraftFile[];
  sending?: boolean;
  error?: string;
  sent?: string;
  submission?: string;
  submissionFor?: string;
}

export interface PendingMessage {
  submission: string;
  thread: string;
  kind: 'thread-start' | 'thread-post';
  target: { id?: string; grounds?: string; about?: string };
  draftKey: string;
  text: string;
  files: DraftFile[];
  at: string;
  state: 'sending' | 'sent';
}

let current: GlassState;
let viewed: { snapshot: GlassSnapshot; older: GlassOlder; view: GlassSnapshot } | undefined;

export function viewOf(s: Pick<GlassState, 'snapshot' | 'older'>): GlassSnapshot | undefined {
  if (!s.snapshot) return undefined;
  if (viewed?.snapshot !== s.snapshot || viewed.older !== s.older)
    viewed = { snapshot: s.snapshot, older: s.older, view: withOlder(s.snapshot, s.older) };
  return viewed.view;
}
const listeners = new Set<(s: GlassState) => void>();

export const getState = (): GlassState => current;
export function initState(s: GlassState): void {
  current = s;
}
export function setState(patch: Partial<GlassState>): void {
  current = { ...current, ...patch };
  for (const fn of listeners) fn(current);
}
export const subscribe = (fn: (s: GlassState) => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
