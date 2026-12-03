import type { GlassCard, GlassCardAction, GlassReviewEvent } from '../../../packages/core/src/backend-model.js';

export const SLACK_BUDGET = {
  blocks: 12,
  title: 150,
  context: 300,
  section: 2400,
  fallback: 3500,
  buttonLabel: 75,
  linkButtons: 4,
} as const;
const EXCERPT = '\n_Excerpt · read the full card in the glass_';
const SUMMARY_GAP = '\n\n';
const BUTTONS_PER_ROW_ON_A_PHONE = 5;
const HEADER_CONTEXT_AND_SECTION_BLOCKS = 3;

export type SlackBlock =
  | { type: 'header'; text: { type: 'plain_text'; text: string; emoji: false } }
  | { type: 'context'; elements: Array<{ type: 'mrkdwn'; text: string }> }
  | { type: 'section'; text: { type: 'mrkdwn'; text: string } }
  | { type: 'actions'; elements: Array<{ type: 'button'; text: { type: 'plain_text'; text: string; emoji: false }; action_id: string; url?: string; value?: string; confirm?: SlackConfirm }> };
export interface SlackConfirm {
  title: { type: 'plain_text'; text: string };
  text: { type: 'plain_text' | 'mrkdwn'; text: string };
  confirm: { type: 'plain_text'; text: string };
  deny: { type: 'plain_text'; text: string };
}
export interface SlackMessage {
  text: string;
  blocks: SlackBlock[];
  unfurl_links: false;
  unfurl_media: false;
}

export function slackEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export function trimAtBoundary(s: string, max: number): { text: string; omitted: number } {
  if (s.length <= max) return { text: s, omitted: 0 };
  const head = s.slice(0, max);
  const cut = Math.max(head.lastIndexOf('\n\n'), head.lastIndexOf('\n'), head.lastIndexOf(' '));
  const boundaryKeepsAtLeastHalf = cut > max / 2;
  const text = (boundaryKeepsAtLeastHalf ? head.slice(0, cut) : head).trimEnd();
  return { text, omitted: s.length - text.length };
}
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
function fitted(s: string, max: number): string {
  if (s.length <= max) return s;
  const notice = (omitted: number) => `${EXCERPT} (${omitted} characters not shown)`;
  const roomForTheLongestNotice = notice(s.length).length;
  const trimmed = trimAtBoundary(s, max - roomForTheLongestNotice);
  return `${trimmed.text}${notice(trimmed.omitted)}`;
}
const slackTime = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} {time}|${iso}>` : '';
};

const FAMILY_LABEL: Record<GlassCard['family'], string> = {
  decision: 'Decision', question: 'Question', permission: 'Permission', dispatch: 'Job', landed: 'Landed', pr: 'PR', stack: 'Stack',
  review: 'Review', report: 'Report', notice: 'Notice', trap: 'Trap', boat: 'Boat', request: 'Request',
};
function standing(card: GlassCard): string {
  const t = card.terminal;
  if (t) return [t.state[0]!.toUpperCase() + t.state.slice(1), slackTime(t.at), t.outcome && slackEscape(t.outcome), t.by && `by ${slackEscape(t.by)}`].filter(Boolean).join(' · ');
  if (card.seen) return `Seen by ${slackEscape(card.seen.by)}`;
  return card.quiet ? 'In progress' : 'Waiting for you';
}
function relayed(card: GlassCard): string {
  const r = card.relay;
  if (!r) return '';
  const answer = slackEscape(r.answer);
  if (r.state === 'awaiting boat') return `${answer} recorded · awaiting its boat`;
  if (r.state === 'applied') return `${answer} applied on its boat`;
  return `${answer} ${r.state}${r.outcome ? `: ${slackEscape(r.outcome)}` : ''}`;
}
function offered(actions: GlassCardAction[]): string[] {
  const options = actions.flatMap((a) => (a.kind === 'answer' ? [a.option] : []));
  const lines = options.map((o, i) => `${i + 1}. ${slackEscape(o)}`);
  if (actions.some((a) => a.kind === 'answer-text')) lines.push(options.length ? 'Or answer in your own words.' : 'Answer in your own words.');
  if (actions.some((a) => a.kind === 'allow-once' || a.kind === 'allow-always' || a.kind === 'deny')) lines.push('Allow once, Allow always or No.');
  return lines;
}
const GLASS_ONLY: Partial<Record<GlassCardAction['kind'], string>> = { 'message-helm': 'message the helm', cancel: 'cancel the job', 'review-dismiss': 'dismiss the review', 'review-mute': 'mute the PR', 'review-unmute': 'unmute the PR' };
function inGlass(actions: GlassCardAction[], controls: CardControl[]): string {
  const names = actions.flatMap((a) => (GLASS_ONLY[a.kind] && !controls.some((c) => c.action.kind === a.kind) ? [GLASS_ONLY[a.kind]!] : []));
  return names.length ? `In the glass you can also ${names.join(', ')}.` : '';
}

export interface CardControl { action: GlassCardAction; handle: string }
function controlLabel(action: GlassCardAction, optionNumber: number): string {
  switch (action.kind) {
    case 'answer': return action.option.length <= SLACK_BUDGET.buttonLabel ? action.option : `Option ${optionNumber}`;
    case 'answer-text': return 'Answer…';
    case 'allow-once': return 'Allow once';
    case 'allow-always': return 'Allow always';
    case 'deny': return 'No';
    case 'message-helm': return 'Message the helm…';
    case 'review-mute': return 'Mute this PR';
    case 'review-unmute': return 'Unmute';
    case 'review-submit': return 'Submit review';
    case 'review-approve': return 'Approve';
    default: return action.kind;
  }
}
const VERDICT: Record<GlassReviewEvent, string> = { APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes', COMMENT: 'Comment' };
function confirmFor(action: GlassCardAction): SlackConfirm | undefined {
  if (action.kind !== 'review-submit' && action.kind !== 'review-approve') return undefined;
  const verdict = VERDICT[action.kind === 'review-approve' ? 'APPROVE' : action.event];
  return {
    title: { type: 'plain_text', text: 'Submit this review to GitHub?' },
    text: { type: 'plain_text', text: `It posts ${verdict} on PR #${action.pr} as you.` },
    confirm: { type: 'plain_text', text: 'Submit' },
    deny: { type: 'plain_text', text: 'Cancel' },
  };
}
type Button = Extract<SlackBlock, { type: 'actions' }>['elements'][number];
const button = (label: string, action: string, fields: { url?: string; value?: string; confirm?: SlackConfirm }): Button =>
  ({ type: 'button', text: { type: 'plain_text', text: clip(label, SLACK_BUDGET.buttonLabel), emoji: false }, action_id: action, ...fields });

const REPOSTED = { update: 'Updated', dispatch: 'Dispatch started' } as const;
export function renderRepost(kind: keyof typeof REPOSTED, title: string, url: string): SlackMessage {
  const said = REPOSTED[kind];
  const name = clip(title.replace(/\s+/g, ' ').trim(), SLACK_BUDGET.title);
  return {
    text: clip(name ? `${said}: ${slackEscape(name)}` : said, SLACK_BUDGET.fallback),
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: said } }, { type: 'actions', elements: [button('Open in glass', 'open-glass', { url })] }],
    unfurl_links: false, unfurl_media: false,
  };
}

export function renderCard(card: GlassCard, glassOrigin: string, controls: CardControl[] = [], boat?: string): SlackMessage {
  const title = clip(card.title.replace(/\s+/g, ' ').trim() || FAMILY_LABEL[card.family], SLACK_BUDGET.title);
  const context = clip(
    [FAMILY_LABEL[card.family], card.grounds && slackEscape(card.grounds), boat && slackEscape(boat), standing(card), relayed(card), !card.terminal && slackTime(card.sourceAt)].filter(Boolean).join(' · '),
    SLACK_BUDGET.context,
  );
  const answerLeftWithTheBoat = card.relay?.state === 'awaiting boat' || card.relay?.state === 'applied';
  const ask = card.terminal || answerLeftWithTheBoat ? [] : [...offered(card.actions), inGlass(card.actions, controls)].filter(Boolean);
  const askedInFull = fitted(ask.join('\n'), SLACK_BUDGET.section);
  const roomLeftForSummary = SLACK_BUDGET.section - askedInFull.length - (askedInFull && card.summary ? SUMMARY_GAP.length : 0);
  const summary = card.summary && roomLeftForSummary > EXCERPT.length + 40 ? fitted(slackEscape(card.summary), roomLeftForSummary) : '';
  const section = [summary, askedInFull].filter(Boolean).join(SUMMARY_GAP);
  const open = card.item?.kind === 'thread' ? `${glassOrigin}/#thread/${card.item.id}` : `${glassOrigin}/#card/${card.id}`;
  const live = card.terminal ? [] : controls;
  const seen = live.find((c) => c.action.kind === 'seen');
  const pressed = live.filter((c) => c.action.kind !== 'seen');
  let option = 0;
  const answers = pressed.map((c, i) => {
    const confirm = confirmFor(c.action);
    return button(controlLabel(c.action, c.action.kind === 'answer' ? ++option : 0), `card-action-${i}`, { value: c.handle, ...(confirm ? { confirm } : {}) });
  });
  const links = [
    button(card.terminal || pressed.length || !ask.length ? 'Open in glass' : 'Answer in glass', 'open-card', { url: open, ...(seen ? { value: seen.handle } : {}) }),
    ...card.links.slice(0, SLACK_BUDGET.linkButtons).map((l, i) => button(l.label, `open-link-${i}`, { url: l.url })),
  ];
  const rows: Button[][] = [];
  for (let i = 0; i < answers.length; i += BUTTONS_PER_ROW_ON_A_PHONE) rows.push(answers.slice(i, i + BUTTONS_PER_ROW_ON_A_PHONE));
  rows.push(links);
  const blocks: SlackBlock[] = [
    { type: 'header', text: { type: 'plain_text', text: title, emoji: false } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: context }] },
    ...(section ? [{ type: 'section' as const, text: { type: 'mrkdwn' as const, text: section } }] : []),
    ...rows.slice(0, SLACK_BUDGET.blocks - HEADER_CONTEXT_AND_SECTION_BLOCKS).map((elements): SlackBlock => ({ type: 'actions', elements })),
  ];
  const fallback = clip(`${FAMILY_LABEL[card.family]}: ${slackEscape(title)} · ${card.terminal ? card.terminal.state : card.quiet ? 'in progress' : 'waiting for you'}`, SLACK_BUDGET.fallback);
  return { text: fallback, blocks, unfurl_links: false, unfurl_media: false };
}
