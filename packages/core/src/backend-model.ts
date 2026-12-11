export interface DecisionWithdrawal {
  at?: string;
  reason: string;
}

export type BackendVerb = 'working' | 'needs-decision' | 'blocked' | 'paused' | 'done' | 'failed';
export type BackendWait = 'review' | 'pr' | 'deploy' | 'person' | 'external' | 'heavy';
export interface DispatchInput {
  id: string; grounds?: string; repo?: string; target?: import('./configured-trap-model.js').ConfiguredTrapTarget; repoRemote?: string; brief: string; lane?: 'work' | 'chore';
  for?: string; boat?: string; followUp?: string; harness?: string; model?: string; effort?: string;
  request?: string;
}
export interface ReportInput {
  verb: BackendVerb; note?: string; waitingOn?: BackendWait; link?: string; until?: string;
  evidence?: { prUrls?: string[]; files?: string[]; commits?: string[] };
}
export interface BackendStatus extends ReportInput { at: string; reported?: true }
export interface WharfAck { at: string; by: string }
export interface AssistanceResultView { id: string; state: string; note?: string; files: WharfFile[] }
export interface DispatchView extends DispatchInput {
  assistance?: AssistanceResultView[];
  state: 'queued' | 'active' | 'done' | 'cancelled'; status?: BackendStatus;
  ack?: WharfAck & { status: string };
  boatName?: string; unservable?: { repo: string; note: string };
  workerId?: string; claimedBoat?: string;
}
export interface ClaimReceipt {
  dispatch: DispatchInput; epoch?: number; token?: string; leaseUntil?: string;
}
export interface BackendMessage { id: string; text: string; received: boolean }
export interface BackendEvent { thread?: { id: string; grounds: string; kind: import('./thread-model.js').ThreadKind; title: string; text: string }; threadId?: string; cursor: string; kind: string; dispatchId?: string; at: string; note?: string; boatName?: string }
export interface EventBatch { events: BackendEvent[]; cursor: string }
export interface WharfFile { id: string; name: string; size: number }
export interface DecisionReference { kind: 'report' | 'pr'; key: string }

export function validDecisionReferences(value: unknown): value is DecisionReference[] {
  return Array.isArray(value) && value.length <= 16 && value.every((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const { kind, key } = entry as Record<string, unknown>;
    if (typeof key !== 'string') return false;
    if (kind === 'report' && /^report:file:[A-Za-z0-9_-]{1,4096}$/.test(key)) return true;
    if (key.length > 300) return false;
    if (kind === 'pr') return /^pr:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[1-9]\d*$/.test(key);
    return kind === 'report' && (/^report:(work|chore):[A-Za-z0-9-]+$/.test(key) || /^report:helm:[A-Za-z0-9_-][A-Za-z0-9._-]*:[a-f0-9]{8}$/.test(key) || /^[A-Za-z0-9_-]{1,128}$/.test(key));
  });
}
export interface WharfReviewMeta {
  pr: string; round: string; state: string; requestedBy?: string; headSha?: string; stands?: boolean; muted?: boolean; reason?: string;
  open?: string;
}
export interface WharfDocumentInput {
  id: string; kind: 'decision' | 'report' | 'review'; title: string; grounds?: string; options?: string[]; dispatch?: string;
  review?: WharfReviewMeta;
  references?: DecisionReference[];
  thread?: string;
}
export interface WharfDocument extends WharfDocumentInput {
  at: string; author: string; published: boolean; withdrawn?: boolean;
  withdrawal?: DecisionWithdrawal;
  markdown?: WharfFile; attachments: WharfFile[];
  answer?: { option?: string; text?: string; at: string; by: string };
  ack?: WharfAck;
}
export interface WharfDocumentSummary {
  id: string; kind: 'decision' | 'report'; title: string; at: string; dispatch?: string;
  answered?: true;
  ack?: WharfAck;
}
export const WHARF_REVIEW_REQUEST_KINDS = ['review-dismiss', 'review-mute', 'review-unmute'] as const;
export interface WharfRequestOrigin { team: string; user: string; channel: string; ts: string }
export interface WharfMirrorRequest { boat: string; name: string; state: 'sent' | 'queued' | 'delivered' | 'offline' | 'refused'; thread?: string }
export interface MirrorHelmRequestPayload {
  request: string;
  grounds: string;
  text: string;
  by: string;
  at: string;
  followUp?: { text: string; at: string; source?: string };
}
export interface WharfHumanRequest {
  id: string; grounds?: string; kind: 'message' | 'trap-request' | 'work' | (typeof WHARF_REVIEW_REQUEST_KINDS)[number]; dispatch?: string; text?: string; boat?: string; repo?: string;
  origin?: WharfRequestOrigin;
  followUps?: Array<{ text: string; at: string; source?: string }>;
  response?: string;
  mirror?: WharfMirrorRequest;
  thread?: string;
  document?: string;
  at: string; expiresAt: string; state: 'queued' | 'received' | 'authorized' | 'fulfilled' | 'expired'; by: string;
  outcome?: string;
  waitingForHelm?: boolean;
}
export const GLASS_CARD_FAMILIES = ['decision', 'question', 'permission', 'dispatch', 'landed', 'pr', 'stack', 'review', 'report', 'notice', 'trap', 'boat', 'request'] as const;
export type GlassCardFamily = (typeof GLASS_CARD_FAMILIES)[number];
export type GlassCardSource = 'wharf' | `boat:${string}`;
export type GlassCardAction =
  | { kind: 'answer'; option: string }
  | { kind: 'answer-text' }
  | { kind: 'allow-once' }
  | { kind: 'allow-always' }
  | { kind: 'deny' }
  | { kind: 'seen' }
  | { kind: 'message-helm' }
  | { kind: 'cancel' }
  | { kind: 'review-dismiss' | 'review-mute' | 'review-unmute' }
  | { kind: 'review-submit'; event: GlassReviewEvent; pr: number }
  | { kind: 'review-approve'; pr: number };
export type GlassReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
export interface GlassCardLink { label: string; url: string }
export interface GlassCardTerminal {
  state: 'answered' | 'withdrawn' | 'resolved' | 'landed' | 'cancelled' | 'expired' | 'fulfilled';
  at: string;
  by?: string;
  outcome?: string;
}
export interface GlassCardItem { kind: 'decision' | 'report' | 'review' | 'job' | 'trap' | 'thread'; id: string }
export interface GlassCardInput {
  family: GlassCardFamily;
  key: string;
  stateHash: string;
  sourceAt: string;
  title: string;
  summary?: string;
  grounds?: string;
  links?: GlassCardLink[];
  actions?: GlassCardAction[];
  quiet?: boolean;
  seen?: WharfAck;
  terminal?: GlassCardTerminal;
}
export type GlassCardRef = Pick<GlassCardInput, 'family' | 'key'>;
export interface BoatCardChanges {
  base: string;
  hash: string;
  cards: GlassCardInput[];
  ended: GlassCardRef[];
}
export interface GlassCard extends GlassCardInput {
  id: string;
  source: GlassCardSource;
  revision: number;
  observedAt: string;
  links: GlassCardLink[];
  actions: GlassCardAction[];
  item?: GlassCardItem;
  relay?: GlassCardRelay;
}
export interface GlassCardRelay {
  state: 'awaiting boat' | 'applied' | 'refused' | 'expired';
  answer: string;
  at: string;
  outcome?: string;
}
export interface CardAnswerReceipt {
  id: string;
  family: GlassCardFamily;
  key: string;
  stateHash: string;
  revision: number;
  action: GlassCardAction;
  text?: string;
  by: string;
  at: string;
  state: 'pending' | 'applied' | 'refused' | 'expired';
  outcome?: string;
}
export interface WharfMirrorSnapshot {
  boat: string; name: string;
  at: string;
  etag: string;
  bytes: number;
}
export interface WharfMirrorRead { read: string }
export interface WharfMirrorWrite { write: { kind: MirrorWriteKind; payload: unknown } }
export type WharfMirrorCallInput = { id: string; boat: string; files?: string[] } & (WharfMirrorRead | WharfMirrorWrite);
export const WHARF_MIRROR_CALL_STATES = ['queued', 'taken', 'answered', 'expired'] as const;
export type WharfMirrorCallState = (typeof WHARF_MIRROR_CALL_STATES)[number];
export type WharfMirrorCall = WharfMirrorCallInput & {
  at: string; expiresAt: string; state: WharfMirrorCallState; by: string;
  answer?: { status: number; contentType: string; bytes: number; at: string };
};
export interface WharfAttentionList {
  boat: string; name: string;
  at: string;
  etag: string;
  attention?: unknown[];
  unchanged?: true;
}
export const MIRROR_ATTENTION_MAX_BYTES = 256 * 1024;
export const MIRROR_ATTENTION_MAX_ITEMS = 500;
export const MIRROR_CALL_MS = 600_000;
export const PHONE_PAIRING_REQUEST_MS = 3 * 60_000;
export const PHONE_PAIRING_RATE_MS = 15 * 60_000;
export const PHONE_PAIRING_RATE_LIMIT = 3;
export interface PhonePairingRequest {
  id: string;
  publicKey: string;
  expiresAt: number;
}
export function phonePairingSignedText(pair: string, action: 'challenge' | 'register', registration?: unknown): string {
  return JSON.stringify(['lobstah-phone-pairing', pair, action, registration ?? null]);
}
export const MIRROR_HELM_RENEW_MS = 10 * 60_000;
export const MIRROR_HELM_SEAT_LEASE_MS = 15 * 60_000;
export const MIRROR_SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const MIRROR_SNAPSHOT_MAX_JSON_BYTES = 16 * 1024 * 1024;
export const MIRROR_READ_PATHS: readonly RegExp[] = [
  /^\/thread-notices$/,
  /^\/threads\/[0-9a-f-]{36}(?:\/files\/[A-Za-z0-9%._-]{1,300})?$/,
  /^\/data\/(stats|settings)$/,
  /^\/data\/pr\/[A-Za-z0-9%._-]{1,300}$/,
  /^\/data\/dispatch\/[A-Za-z0-9-]{1,64}$/,
  /^\/data\/decision\/[A-Za-z0-9%._-]{1,300}$/,
  /^\/data\/older\?kind=[a-z-]{1,32}&offset=\d{1,6}&limit=\d{1,4}$/,
  /^\/api\/checklist\?key=[A-Za-z0-9%._-]{1,300}$/,
  /^\/report\/[A-Za-z0-9%._-]{1,300}\/(meta|md)$/,
  /^\/(report|decision)\/[A-Za-z0-9%._-]{1,300}\/files\/[A-Za-z0-9%._-]{1,300}$/,
  /^\/attachment\/dispatch\/(work|chore)\/[A-Za-z0-9-]{1,64}\/[A-Za-z0-9%._-]{1,300}$/,
  /^\/attachment\/trap\/[A-Za-z0-9-]{1,64}\/[A-Za-z0-9%._-]{1,300}$/,
];
export const MIRROR_WRITE_KINDS = [
  'thread-start', 'thread-post', 'thread-reopen', 'thread-seen', 'thread-notice-dismiss',
  'decision-answer', 'decision-viewed', 'report-viewed', 'checklist-tick', 'trap-request', 'todo-schedule', 'helm-pass-request', 'pr-ack', 'pr-merge', 'stack-merge', 'attention-ack',
  'grant-revoke', 'permissions-proposal-answer', 'permissions-proposal-preview',
  'review-approve', 'review-comment', 'review-decision-answer', 'review-new', 'review-dismiss', 'review-mute', 'review-unmute', 'review-draft', 'review-redraft', 'review-request-changes', 'review-seen', 'review-skip', 'review-stage',
  'run-pair-request', 'run-pair-challenge', 'run-pair-register',
  'run-challenge', 'run', 'run-output',
  'run-line',
  'run-stop', 'run-dismiss',
  'helm-request',
] as const;
export const MIRROR_WHARF_KINDS: readonly string[] = ['helm-request'];
export type MirrorWriteKind = (typeof MIRROR_WRITE_KINDS)[number];
export function mirrorReadAllowed(path: string): boolean {
  if (path.startsWith('/data/pr/') && path.length <= 700 && !path.includes('..')) {
    try { return /^pr:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[1-9]\d*$/.test(decodeURIComponent(path.slice('/data/pr/'.length))); }
    catch { return false; }
  }
  return path.length <= 700 && !path.includes('..') && !/%2e%2e|%2f|%5c/i.test(path) && MIRROR_READ_PATHS.some((pattern) => pattern.test(path));
}
export function mirrorWriteAllowed(kind: unknown): kind is MirrorWriteKind {
  return typeof kind === 'string' && (MIRROR_WRITE_KINDS as readonly string[]).includes(kind);
}
export interface BackendLocation { kind: 'wharf'; url: string; account: string; tokenEnv: string }
export interface CoordinationBackend {
  enqueue(input: DispatchInput, key: string): Promise<DispatchInput>;
  list(): Promise<DispatchView[]>;
  claim(key: string): Promise<ClaimReceipt | null>;
  heartbeat(id: string, key: string): Promise<void>;
  report(id: string, input: ReportInput, key: string): Promise<void>;
  send(id: string, text: string, key: string): Promise<void>;
  messages(id: string): Promise<BackendMessage[]>;
  receipt(id: string, message: string, key: string): Promise<void>;
}
