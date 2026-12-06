export const REVIEWER_NOTES_MAX_CHARS = 4000;

export const REVIEW_ITEM_GLYPHS = ['github', 'source', 'pull-request', 'document'] as const;
export type ReviewRequestItemGlyph = (typeof REVIEW_ITEM_GLYPHS)[number];

export type ReviewSourceIcon = { glyph: ReviewRequestItemGlyph } | { image: string; fallback: ReviewRequestItemGlyph };

export interface ReviewSource {
  id: string;
  name: string;
  icon: ReviewSourceIcon;
}

export const REVIEW_LIFECYCLE_PHASES = ['active', 'draft', 'completed', 'closed'] as const;
export type ReviewLifecyclePhase = (typeof REVIEW_LIFECYCLE_PHASES)[number];

export interface ReviewLifecycle {
  phase: ReviewLifecyclePhase;
  label: string;
  archived?: boolean;
}

export interface ReviewKindGlyph {
  kind: ReviewRequestItemGlyph;
  variants?: Partial<Record<ReviewLifecyclePhase, ReviewRequestItemGlyph>>;
}

export const REVIEW_STATUS_MEANINGS = ['neutral', 'pending', 'working', 'ready', 'done', 'caution', 'needs-you', 'failed'] as const;
export type ReviewStatusMeaning = (typeof REVIEW_STATUS_MEANINGS)[number];

export interface ReviewRequestItemStatus {
  label: string;
  meaning: ReviewStatusMeaning;
  detail?: string;
  unread?: boolean;
}

export const REVIEW_ATTENTION_STATES = ['none', 'working', 'ready', 'needs-you', 'error'] as const;
export type ReviewAttention = (typeof REVIEW_ATTENTION_STATES)[number];

export interface ReviewRequester {
  id: string;
  name?: string;
  avatarUrl?: string;
  role: string;
}

export const REVIEW_CONTEXT_KINDS = ['project', 'reference', 'revision', 'time', 'owner', 'text'] as const;
export type ReviewContextKind = (typeof REVIEW_CONTEXT_KINDS)[number];
export interface ReviewContext {
  kind: ReviewContextKind;
  value: string;
}

export interface ReviewLink {
  label: string;
  href: string;
  placement: 'primary' | 'open';
}

export interface ReviewRequestItem {
  id: string;
  source: ReviewSource;
  title: string;
  kind: string;
  glyph: ReviewKindGlyph;
  lifecycle: ReviewLifecycle;
  statuses: ReviewRequestItemStatus[];
  attention: ReviewAttention;
  person?: ReviewRequester;
  context: ReviewContext[];
  requestedAt?: string;
  target?: string;
  actions: ReviewLink[];
  resolved?: boolean;
}

export const GITHUB_REVIEW_SOURCE: ReviewSource = { id: 'github', name: 'GitHub', icon: { glyph: 'github' } };

export function reviewGlyphFor(glyph: ReviewKindGlyph, phase: ReviewLifecyclePhase): ReviewRequestItemGlyph {
  return glyph.variants?.[phase] ?? glyph.kind;
}

const REFUSED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:']);

export function safeReviewUrl(url: string, image = false): boolean {
  try {
    const parsed = new URL(url);
    const ok = image ? parsed.protocol === 'https:' : !REFUSED_SCHEMES.has(parsed.protocol);
    return ok && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function reviewAttentionEdge(item: Pick<ReviewRequestItem, 'attention' | 'lifecycle'>): 'ok' | 'warn' | 'bad' | 'dim' | undefined {
  if (item.lifecycle.archived || item.lifecycle.phase === 'completed' || item.lifecycle.phase === 'closed') return undefined;
  return ({ none: 'dim', working: 'warn', ready: 'ok', 'needs-you': 'bad', error: 'bad' } as const)[item.attention];
}

export const REVIEW_STATUS_TONE: Readonly<Record<ReviewStatusMeaning, 'ok' | 'warn' | 'bad' | 'dim'>> = {
  neutral: 'dim',
  pending: 'warn',
  working: 'warn',
  ready: 'ok',
  done: 'ok',
  caution: 'warn',
  'needs-you': 'bad',
  failed: 'bad',
};

export const REVIEW_LIFECYCLE_TOKEN: Readonly<Record<ReviewLifecyclePhase, 'pr-open' | 'pr-draft' | 'pr-merged' | 'pr-closed'>> = {
  active: 'pr-open',
  draft: 'pr-draft',
  completed: 'pr-merged',
  closed: 'pr-closed',
};

