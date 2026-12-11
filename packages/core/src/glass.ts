import type { PrMergeRequest } from './pr-merge.js';
import type { ReviewPr, ReviewRoundState } from './reviews.js';
import type { RecentRun } from './run-history.js';
import type { AttentionKind } from './config.js';
import type { HelmRegistration } from './helm.js';
import type { Notice } from './notices.js';
import type { PrBadge, PrEvidence } from './pr.js';
import type { TrapRegistration } from './soak.js';
import type { Attachment, Evidence, Lane, StatusEntry, Verb } from './types.js';
import type { WorkerMetadata } from './worker-metadata.js';
import type { WaitingView } from './status.js';
import type { Watch } from './watch.js';
import type { ActivityView } from './activity.js';
import type { TodoView } from './todos.js';
import type { RunCard, ScriptWarning } from './run-cards.js';
import type { HelmPassView } from './helm-pass.js';
import type { PermissionsProposal } from './decisions.js';
import type { ViewerDevice } from './viewer-device.js';

export type TendAttentionKind = AttentionKind | 'watch' | 'dispatch-progress';

export interface TendAttention {
  kind: TendAttentionKind;
  key: string;
  stateHash: string;
  acked?: { at: string; by: string };
  viewedAt?: string;
  held?: boolean;
  quiet?: boolean;
  headline?: string;
  stack?: { title?: string; ready: number; total: number; allReady: boolean; members: Array<{ key: string; url: string; number: number; title?: string; note: string; kinds: TendAttentionKind[] }> };
  id: string;
  lane: Lane;
  verb: string;
  ageSecs: number;
  at?: string;
  standingSince?: string;
  link?: string;
  note?: string;
  repo?: string;
  grounds?: string;
  wharf?: string;
  glass?: string;
  boat?: { id: string; name: string };
  prUrl?: string;
  reviewUrl?: string;
  petOpen?: 'tab' | 'app' | 'helm';
  number?: number;
  state?: string;
  draft?: boolean;
  reviewDecision?: string;
  mergeStateStatus?: string;
  headSha?: string;
  checks?: PrEvidence['checks'];
  review?: PrEvidence['review'];
}

export interface LandedCatch {
  key: string;
  id: string;
  lane: Lane;
  verb: 'done' | 'failed';
  at: string;
  note?: string;
  repo?: string;
  prUrl?: string;
  unreported: boolean;
}

export interface MergeViewPr {
  number: number;
  url: string;
  title?: string;
  headRef: string;
  headSha: string;
  mergeableState: string;
  gate: string;
  uuid?: string;
}

export interface MergeView {
  updatedAt: string;
  repo: string;
  open: MergeViewPr[];
  recent: Array<{ number: number; url: string; title?: string; disposition: 'merged' | 'closed'; at: string }>;
}

export interface GlassPrWatch {
  key: string;
  owner?: string;
  cursor: string;
  lastCheckedAt?: string;
  lastError?: string;
}

export interface GlassPr {
  key: string;
  url: string;
  number: number;
  repo: string;
  forgeRepo: string;
  title?: string;
  state: string;
  draft: boolean;
  checks: PrEvidence['checks'];
  failingChecks?: PrEvidence['failingChecks'];
  review: PrEvidence['review'];
  reviewDecision: string;
  mergeStateStatus: string;
  baseRefName?: string;
  headRefName?: string;
  isCrossRepository?: boolean;
  observedAt: string;
  firstSeenAt?: string;
  updatedAt?: string;
  mergedAt?: string;
  closedAt?: string;
  badge: PrBadge;
  stackId: string;
  floor: string;
  position: number;
  nextMergeable: boolean;
  blockedBy?: number;
  dispatchIds: string[];
  gate?: string;
  watch?: GlassPrWatch;
  repairWait?: { heldBy: string; reason: string; until?: string };
  author?: string;
  mine?: boolean;
  mergeQueue?: PrEvidence['mergeQueue'];
  mergeRequest?: PrMergeRequest & { summary?: string };
  mergeMethod?: 'merge' | 'squash' | 'rebase';
}

export interface GlassPrDetails {
  key: string;
  url: string;
  title: string;
  bodyHtml: string;
  author?: { login: string; avatarUrl?: string; name?: string };
  baseRefName?: string;
  headRefName?: string;
  updatedAt?: string;
  state?: string;
  draft?: boolean;
}

export interface GlassStack {
  id: string;
  floor: string;
  repo: string;
  numbers: number[];
  open: boolean;
  nextNumber?: number;
  behind: number;
  title?: string;
  readiness?: { id: string; url: string; ready: number; total: number; allReady: boolean; text: string; state: string };
  mergeRequest?: { at: string; method: 'merge' | 'squash' | 'rebase'; merging?: boolean };
  mine?: boolean;
}

export interface GlassEvidenceSummary {
  deliveredTo?: string;
  prUrl?: string;
  prUrls?: string[];
  pr?: { url?: string };
}

export interface GlassDispatchSummary {
  backend?: { grounds: string; wharf: string; dispatch: string; unavailable?: string };
  worker?: WorkerMetadata;
  id: string;
  lane: Lane;
  bucket: 'queued' | 'active' | 'done';
  repo?: string;
  target?: import('./configured-trap-model.js').ConfiguredTrapTarget;
  for?: string;
  followUp?: string;
  title: string;
  verb: Verb | 'unknown' | 'queued' | 'limited';
  outOfTimeWorkSaved?: boolean;
  note?: string;
  noteCut?: boolean;
  verbAt?: string;
  activity?: ActivityView;
  waiting?: WaitingView;
  claimedBy?: string;
  awaitingReply?: { sentAt: string; from: string; line: string };
  evidence?: GlassEvidenceSummary;
  worktree?: string;
  worktreeOf?: string;
  worktreeKept?: string;
  elapsed?: string;
  attempt?: number;
  branch?: string;
  lastCommit?: string;
  aheadTrunk?: string;
  draftPr?: string;
  updated?: string;
  transcript?: string;
  sort: number;
  prBadge?: PrBadge & { observedAt: string };
  prGate?: string;
  prList?: Array<{ url: string; number: number; title?: string; badge?: PrBadge; position?: number; size?: number }>;
  prHead?: { url: string; number: number; badge?: PrBadge & { observedAt: string }; open: number; several: boolean };
}

export interface GlassDispatch extends GlassDispatchSummary {
  brief: string;
  attachments: Attachment[];
  messageAttachments: Attachment[];
  log: StatusEntry[];
  inbox: string[];
  messages?: GlassMessage[];
  evidence?: Evidence;
}

export type GlassOlderKind = 'dispatches' | 'notices' | 'prs';

export type GlassOlderPage =
  | { kind: 'dispatches'; offset: number; total: number; items: GlassDispatchSummary[] }
  | { kind: 'notices'; offset: number; total: number; items: Notice[] }
  | { kind: 'prs'; offset: number; total: number; items: GlassPr[]; stacks: GlassStack[] };

export interface GlassBeats {
  now: string;
  daemon?: string;
  helms: Record<string, string>;
  traps: Record<string, { heartbeatAt?: string; parkedAt?: string }>;
}

export interface GlassHelm extends HelmRegistration {
  desktopThread?: boolean;
  session: string;
  man: string;
  transcript?: string;
}

export interface GlassReview {
  stack?: { id: string; title?: string; keys: string[] };
  updatedAt?: string;
  key: string;
  url: string;
  reviewUrl: string;
  repo: string;
  number: number;
  title: string;
  prState?: ReviewPr['state'];
  prDraft?: boolean;
  author: string;
  repoKey?: string;
  mode?: import('./reviews.js').ReviewMode;
  publish?: boolean;
  mutedAt?: string;
  postedReviewUrl?: string;
  reReview?: { headSha: string; at: string };
  autoReapproved?: boolean;
  updating?: boolean;
  requestedBy?: string;
  asker?: string;
  askerName?: string;
  askerAvatarUrl?: string;
  automatic?: boolean;
  stagedReviewUrl?: string;
  verdict?: import('./reviews.js').ReviewVerdict;
  blocking?: import('./reviews.js').BlockingFinding[];
  summary?: string;
  comments?: import('./reviews.js').ReviewComment[];
  roundId?: string;
  attempts?: number;
  maxAttempts?: number;
  retryAt?: string;
  reviewerNotes?: string;
  requirements?: import('./reviews.js').ReviewerRequirementCheck[];
  decisions?: import('./reviews.js').ReviewDecision[];
  decisionAnswers?: import('./reviews.js').ReviewDecisionAnswers;
  threadHistory?: import('./review-threads.js').ReviewThreadResolution[];
  needsYou?: boolean;
  requestRemoved?: boolean;
  seenAt?: string;
  acknowledgedAt?: string;
  notification?: import('./reviews.js').ReviewNotification;
  requestedAt: string;
  state: ReviewRoundState;
  stands: boolean;
  reason?: string;
  headSha: string;
  prHeadSha: string;
  draftedAt?: string;
  postedAt?: string;
  by?: string;
  staged?: boolean;
  dispatch?: string;
}

export type { ChecklistItem, ChecklistProgress } from './checklist-types.js';

export interface GlassReport {
  key: string;
  title: string;
  author: string;
  filedAt: string;
  stateHash: string;
  acked?: { at: string; by: string };
  dispatch?: string;
  lane?: Lane;
  trap?: string;
  grounds?: string;
  repo?: string;
  bytes: number;
  attachments: Attachment[];
  renamed?: Record<string, string>;
}

export interface GlassMessage {
  file: string;
  state: 'pending' | 'delivered';
  from: string;
  at: string;
  text: string;
  attachments?: Attachment[];
}

export interface GlassTrap extends Partial<Omit<TrapRegistration, 'trapId'>> {
  usageLimit?: import('./usage-limits.js').UsageLimitGroup;
  desktopThread?: boolean;
  liveLink?: string;
  sessionWriters?: number[];
  attachCommand?: string;
  trapId: string;
  label?: string;
  repoLabel?: string;
  live: boolean;
  rosterState?: 'live' | 'stowed' | 'ghosted';
  listening?: boolean;
  starting?: {
    reservedAt: string;
    deadline: string;
    failedAt?: string;
    reason?: string;
    commands?: Array<{ harness: 'claude' | 'codex'; command: string }>;
  };
  requested?: { at: string };
  boat?: string;
  messages: GlassMessage[];
  notices: Notice[];
  catches: string[];
  totalCatches?: number;
}

export interface GlassDecision {
  withdrawal?: import('./backend-model.js').DecisionWithdrawal;
  thread?: string;
  references?: import('./backend-model.js').DecisionReference[];
  readOnly?: boolean;
  appStart?: import('./desktop-start-link.js').DesktopAppStart;
  key: string;
  title: string;
  detail: string;
  options: string[];
  optionNotes?: Record<string, string>;
  permission?: boolean;
  permissionsProposal?: PermissionsProposal;
  run?: GlassRunCard;
  attachments: Attachment[];
  dispatch?: string;
  lane?: Lane;
  repo?: string;
  askedBy: string;
  askedAt: string;
  stateHash: string;
  viewedAt?: string;
  handoff?: GlassHandoff;
}

export interface GlassHandoff {
  state: 'answered' | 'acked';
  answeredAt: string;
  ackedAt?: string;
}

export interface GlassRunCard extends RunCard {
  boat?: string;
  sealKey?: string;
  latest?: import('./run-history.js').RunAttempt;
  script: string;
  warnings: ScriptWarning[];
  altered?: boolean;
}

export interface GlassAnswerLimits {
  maxBytes: number;
  maxFiles: number;
  textMax: number;
  extensions: string[];
}

export interface GlassViewer {
  onMachine: boolean;
  windowFocus: boolean;
  machine: string;
  device: ViewerDevice;
}

export interface GlassHeavyTicket {
  state: 'running' | 'over' | 'waiting';
  command: string;
  trap?: string;
  dispatch?: string;
  since?: string;
  position?: number;
}

export interface GlassHeavy {
  slots: number;
  running: number;
  waiting: number;
  tickets: GlassHeavyTicket[];
}

export interface GlassRepoTraps {
  repo: string;
  used: number;
  limit?: number;
  free: number;
  harnesses: Array<{ harness: string; count: number }>;
}

export interface GlassSnapshot {
  threads?: import('./thread-model.js').ThreadSummary[];
  usageLimits?: import('./usage-limits.js').UsageLimitGroup[];
  helmPasses?: HelmPassView[];
  goals?: Array<{ grounds: string; date: string; lines: string[] }>;
  backends?: Array<{ grounds: string; kind: 'local' | 'wharf'; wharf?: string; url?: string; unavailable?: string }>;
  focusToken?: string;
  mirror?: { port: number; id: string };
  viewer?: GlassViewer;
  runPasskeys?: { count: number; newestAt?: string; hosted?: number; hostedByBoat?: Record<string, number> };
  repoKeys?: string[];
  repoTraps?: GlassRepoTraps[];
  helmOn?: boolean;
  now: string;
  version: string;
  repoUrl: string;
  reviewTools?: Record<string, string>;
  daemon?: { version?: string; heartbeat?: string };
  slots?: { headless: number; limit: number; traps: number; parked?: number };
  heavy?: GlassHeavy;
  devices?: import('./devices.js').DeviceView[];
  helms: GlassHelm[];
  traps: GlassTrap[];
  configuredTraps?: import('./configured-trap-views.js').ConfiguredTrapView[];
  stats?: { catchesToday: number; totalCatches: number };
  trapNames?: Record<string, string>;
  notices: Notice[];
  older?: Record<GlassOlderKind, number>;
  watches: Watch[];
  dispatches: GlassDispatchSummary[];
  prs: GlassPr[];
  stacks: GlassStack[];
  attention: TendAttention[];
  landed: LandedCatch[];
  reports: GlassReport[];
  reviews?: GlassReview[];
  sessionGrants?: import('./grants.js').Grant[];
  standingGrants?: import('./grants.js').Grant[];
  reviewSetup?: { enabled: boolean; mode: import('./reviews.js').ReviewMode; publish?: boolean; autoPostApprove?: import('./reviews.js').ReviewAutoPost; autoPostRequestChanges?: import('./reviews.js').ReviewAutoPost; autoPostComment?: import('./reviews.js').ReviewAutoPost; perRepo?: Record<string, { mode: import('./reviews.js').ReviewMode; publish: boolean; autoPostApprove: import('./reviews.js').ReviewAutoPost; autoPostRequestChanges: import('./reviews.js').ReviewAutoPost; autoPostComment: import('./reviews.js').ReviewAutoPost; overridden: boolean }>; identity?: string; running: boolean };
  todos?: TodoView[];
  todoNote?: string;
  attentionKinds: string[];
  attentionError?: string;
  mergeView?: MergeView;
  decisions?: GlassDecision[];
  recentRuns?: RecentRun[];
  answerLimits?: GlassAnswerLimits;
}

export type GlassFullSnapshot = Omit<GlassSnapshot, 'dispatches'> & { dispatches: GlassDispatch[] };

export type SettingSource = 'config' | 'default';

export interface SettingRow {
  key: string;
  value: string;
  source: SettingSource;
}

export interface SettingsSection {
  title: string;
  rows: SettingRow[];
}

export interface SettingsRepo {
  key: string;
  traps: { used: number; limit?: number; idle?: number; held?: string[] };
  rows: SettingRow[];
}

export interface SettingsGrounds {
  name: string;
  repos: string[];
}

export interface SettingsVersion {
  name: string;
  version: string;
  note?: string;
}

export interface GlassSettings {
  file: string;
  error?: string;
  versions: { rows: SettingsVersion[]; match: boolean; text: string };
  grounds: SettingsGrounds[];
  repos: SettingsRepo[];
  sections: SettingsSection[];
}
