import { decisionHash, prHash, reportPageUrl } from './glass-diff.js';
import type { ModalRef } from './glass-diff.js';

export interface LobAttention {
  id: string;
  lane: string;
  verb: string;
  note?: string;
  headline?: string;
  kind?: string;
  prUrl?: string;
  reviewUrl?: string;
  key?: string;
  stateHash?: string;
  acked?: unknown;
  quiet?: boolean;
  glass?: string;
}

export interface LobItem {
  key: string;
  text: string;
  open?: ModalRef;
  href?: string;
  hash?: string;
  label?: string;
  hideKey?: string;
  hideHash?: string;
}

export interface LobOptions {
  lobs: boolean;
  hidden?: Record<string, string>;
  preview: boolean;
  previewHelm?: string;
}

export function lobItems(att: LobAttention[], opts: LobOptions): LobItem[] {
  if (!opts.lobs) return [];
  const labels: Record<string, string> = {
    'pr:draft': 'draft',
    'pr:review': 'review',
    'pr:checks': 'checks',
    'pr:conflict': 'conflicts',
    'pr:ready': 'ready',
    'stack-ready': 'stack ready',
    landed: 'landed',
    watch: 'watch',
    report: 'report',
    review: 'review request',
    'review:rereview': 'review request',
  };
  const hidden = opts.hidden ?? {};
  let items: LobItem[] = att
    .filter((x) => !x.quiet && !x.acked && !(x.key !== undefined && hidden[x.key] === x.stateHash))
    .map((x) => {
      const label = labels[x.kind ?? ''] ?? '';
      const hide = x.key !== undefined ? { hideKey: x.key, hideHash: x.stateHash ?? '' } : {};
      if ((x.kind === 'decision' || x.kind === 'report') && x.key && x.glass)
        return { key: x.kind + ':' + x.key, text: x.note || x.verb, label, href: x.glass, ...hide };
      if (x.kind === 'decision' && x.key) return { key: 'decision:' + x.key, text: x.note || x.verb, label, hash: decisionHash(x.key), ...hide };
      if ((x.kind ?? 'question') === 'question' && x.key)
        return { key: 'question:' + x.key, text: x.note || x.verb, label, hash: decisionHash(x.key), ...hide };
      const review: boolean = x.kind === 'review' || x.kind === 'review:rereview';
      if ((review || x.kind === 'pr:draft') && x.key && x.prUrl) {
        const key = x.key.replace(/^review:/, 'pr:');
        return { key: x.kind + ':' + x.key, text: x.note || x.verb, label, hash: prHash(key), ...(review ? hide : {}) };
      }
      if (x.kind === 'report' && x.key) return { key: 'report:' + x.key, text: x.note || x.verb, label, href: reportPageUrl(x.key), ...hide };
      return typeof x.kind === 'string' && (x.kind.startsWith('pr:') || x.kind === 'stack-ready') && x.prUrl
        ? { key: x.kind + ':' + (x.key ?? x.prUrl), text: x.headline || x.note || x.kind, href: x.prUrl, label, ...hide }
        : {
            key: (x.kind ?? 'question') + ':' + (x.key ?? x.lane + ':' + x.id),
            text: x.note || x.verb,
            label,
            ...(x.kind === 'watch'
              ? {}
              : { open: { type: 'dispatch' as const, key: x.lane + ':' + x.id } }),
            ...hide,
          };
    });
  if (!items.length && opts.preview) {
    items = [{ key: 'preview', text: 'attention questions crawl in here', ...(opts.previewHelm ? { open: { type: 'helm' as const, key: opts.previewHelm } } : {}) }];
  }
  const extra = items.length > LOBS_SHOWN_MAX ? items.length - LOBS_SHOWN_MAX : 0;
  items = items.slice(0, LOBS_SHOWN_MAX);
  if (extra) items[LOBS_SHOWN_MAX - 1] = standInForTheRest(items[LOBS_SHOWN_MAX - 1]!, extra);
  return items;
}

const LOBS_SHOWN_MAX = 4;

function standInForTheRest(lastShown: LobItem, extra: number): LobItem {
  const { hideKey: _acksNothing, hideHash: _hidesNothing, ...last } = lastShown;
  return { ...last, text: '…and ' + extra + ' more — see attention', label: '' };
}
