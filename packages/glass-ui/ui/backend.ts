import type {
  GlassBeats,
  GlassPrDetails,
  GlassDecision,
  GlassDispatch,
  GlassOlderKind,
  GlassOlderPage,
  GlassReport,
  GlassSettings,
  GlassSnapshot,
  StatsPage,
} from '@lobstah/core';
import type { GlassRead, GlassVerdict, GlassWrite } from './answers.js';
import { GLASS_TABS } from '../src/glass-diff.js';
import type { GlassTab } from '../src/glass-diff.js';
import { setChecklistSource } from './checklists.js';
import type { ChecklistSource } from './checklists.js';
import { setDiagramDrawer } from './diagrams.js';
import type { DrawDiagram } from './diagrams.js';

export type { GlassRead, GlassVerdict, GlassWrite } from './answers.js';

export interface GlassBackend {
  capabilities: GlassCapabilities;
  updates?: GlassUpdates;
  poll(etag: string | null): Promise<GlassPoll>;
  thread?(id: string): Promise<GlassRead<import('@lobstah/core').ThreadView>>;
  snapshot(): Promise<GlassSnapshot>;
  prDetails?(key: string): Promise<GlassRead<GlassPrDetails>>;
  dispatch(id: string): Promise<GlassRead<GlassDispatch>>;
  decision(key: string): Promise<GlassRead<GlassDecision>>;
  older(kind: GlassOlderKind, offset: number, limit: number): Promise<GlassRead<GlassOlderPage>>;
  stats(): Promise<GlassRead<StatsPage>>;
  settings(): Promise<GlassRead<GlassSettings>>;
  request<T extends GlassVerdict>(kind: string, payload: unknown, token: string): Promise<GlassWrite<T>>;
  submission?(id: string, token: string, waitMs: number): Promise<GlassWrite<SubmissionVerdict>>;
  focus(trapId: string, token: string): Promise<GlassWrite<{ focused?: boolean; message?: string; reason?: string }>>;
  presence(page: string, visible: boolean, app: boolean): Promise<GlassRead<{ show?: unknown } | null>>;
  report(key: string): Promise<GlassRead<GlassReport> & { token?: string }>;
  reportText(key: string): Promise<GlassRead<string>>;
  checklists?: ChecklistSource;
  drawDiagram?: DrawDiagram;
  fileUrl(owner: GlassFileOwner, name: string): string;
}

export type GlassUpdates = 'polled' | 'pushed-over-wake-socket';

export interface SubmissionVerdict extends GlassVerdict {
  submission?: string;
  state?: 'pending' | 'applied' | 'failed';
}

export type GlassFileOwner =
  | { kind: 'decision' | 'report'; key: string }
  | { kind: 'thread'; id: string }
  | { kind: 'dispatch'; lane: string; id: string }
  | { kind: 'trap'; trapId: string };

export type GlassPoll =
  { kind: 'snapshot'; snapshot: GlassSnapshot; etag: string | null } | { kind: 'unchanged'; beats: GlassBeats | undefined };

export interface GlassCapabilities {
  tabs: readonly GlassTab[];
  actions: ReadonlySet<GlassAction>;
  daemon: boolean;
}

export const GLASS_ACTIONS = [
  'thread-message',
  'focus',
  'trap-request',
  'todo-schedule',
  'helm-pass-request',
  'pr-ack',
  'pr-merge',
  'stack-merge',
  'attention-ack',
  'review-request',
  'answer-files',
  'older',
  'presence',
  'message-helm',
  'cancel',
  'review-dismiss',
  'review-mute',
  'review-unmute',
  'run',
] as const;
export type GlassAction = (typeof GLASS_ACTIONS)[number];

export const ALL_CAPABILITIES: GlassCapabilities = {
  tabs: GLASS_TABS.filter((t) => t !== 'boats'),
  actions: new Set(GLASS_ACTIONS.filter((a) => !['message-helm', 'cancel', 'review-dismiss'].includes(a))),
  daemon: true,
};

let current: GlassBackend | undefined;

export function setBackend(backend: GlassBackend): void {
  current = backend;
  setChecklistSource(backend.checklists);
  setDiagramDrawer(backend.drawDiagram);
}

export function backend(): GlassBackend {
  if (!current) throw new Error('The glass has no backend; call setBackend before starting it.');
  return current;
}

export const can = (action: GlassAction): boolean => current?.capabilities.actions.has(action) ?? false;

export const capabilities = (): GlassCapabilities => current?.capabilities ?? ALL_CAPABILITIES;

export const visibleTabs = (): readonly GlassTab[] => current?.capabilities.tabs ?? GLASS_TABS;

export const fileUrl = (owner: GlassFileOwner, name: string): string => backend().fileUrl(owner, name);
