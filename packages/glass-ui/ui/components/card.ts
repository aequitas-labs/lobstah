import { useEffect, useRef, useState } from 'preact/hooks';
import type { Children } from '../html.js';
import { html } from '../html.js';
import { Button } from './button.js';

export type CardTone = 'ok' | 'warn' | 'bad' | 'dim' | 'info';

export interface CardState {
  word: string;
  tone: CardTone;
  mark: 'chip' | 'edge';
  icon?: Children;
}

export interface CardPerson {
  login: string;
  name?: string;
  avatarUrl?: string;
  role: string;
}

export interface CardProps {
  title: Children;
  titleAttr?: string;
  icon?: Children;
  state?: CardState;
  context?: Children;
  contextTitle?: string;
  lead?: Children;
  action?: Children;
  now?: Children;
  nowTitle?: string;
  foot?: { left: Children; right?: Children };
  extra?: Children;
  quiet?: boolean;
  iconFirst?: boolean;
  status?: Children;
  actions?: Children;
  onClick?: () => void;
  cls?: string;
  attrs?: Record<string, unknown>;
  person?: CardPerson;
  open?: CardOpen;
}

export type CardOpen =
  | {
      href: string;
      label: string;
      onOpen?: () => void;
      here?: (e: Event) => void;
      icon?: Children;
    }
  | { control: Children };

export const PrIcon = html`<svg class="pricon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" /></svg>`;

export const CardLink = ({ href, label = 'Open', onOpen }: { href: string; label?: string; onOpen?: () => void }) =>
  html`<${Button} variant="icon" class="open gopenbtn" href=${href} target="_blank" rel="noopener" aria-label=${label} title=${label} onClick=${(
    e: Event,
  ) => {
    e.stopPropagation();
    onOpen?.();
  }}>${OpenIcon}<//>`;

const actionIcon = (body: string) =>
  html`<svg class="acticon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" dangerouslySetInnerHTML=${{ __html: body }}></svg>`;

export const ActionIcon = {
  merge: actionIcon(
    '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="8" r="1.6"/><path d="M4.5 5.1v5.8M4.5 5.1c0 2.4 2.4 2.9 5.4 2.9"/>',
  ),
  draft: actionIcon('<path d="M3 13.5h3.2l7-7a1.6 1.6 0 0 0-2.2-2.2l-7 7z"/><path d="M10 5.3l2.2 2.2"/>'),
  approve: actionIcon('<circle cx="8" cy="8" r="6.2"/><path d="M5.3 8.2l1.9 1.9 3.6-3.8"/>'),
  changes: actionIcon('<circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.8M8 11.2h.01"/>'),
  publish: actionIcon('<path d="M14 2L1.8 7.2l4.8 1.8L14 2zM6.6 9l1.8 4.8L14 2"/>'),
  skip: actionIcon('<path d="M3 3.5l5.5 4.5L3 12.5zM9.5 3.5l5 4.5-5 4.5M13 3.5v9"/>'),
  caret: actionIcon('<path d="M4.5 6.5L8 10l3.5-3.5"/>'),
  more: actionIcon(
    '<circle cx="3" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="13" cy="8" r="1" fill="currentColor" stroke="none"/>',
  ),
  mute: actionIcon('<path d="M5 6a3 3 0 0 1 6 0c0 4 1.3 4.8 2 5.5H3C3.7 10.8 5 10 5 6Z"/><path d="m2 2 12 12M6.5 13a1.5 1.5 0 0 0 3 0"/>'),
  unmute: actionIcon('<path d="M5 6a3 3 0 0 1 6 0c0 4 1.3 4.8 2 5.5H3C3.7 10.8 5 10 5 6ZM6.5 13a1.5 1.5 0 0 0 3 0"/>'),
};

export interface MenuAction {
  label: string;
  icon?: Children;
  title?: string;
  disabled?: boolean;
  action?: (event: Event) => Promise<string | undefined | void> | string | undefined | void;
  sending?: string;
  pending?: boolean;
  done?: string;
  onError?: (message: string) => void;
  onClick?: (e: Event) => void;
}

export function SplitButton({ main, more }: { main?: Children; more: MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('click', away, true);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('click', away, true);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  if (!more.length) return main;
  return html`<span class=${'split' + (main ? '' : ' split-menu-only')} ref=${box} onClick=${(e: Event) => e.stopPropagation()}>${main}<${Button} variant="icon" class=${main ? 'splitcaret' : 'splitmore'}
        pending=${more.some((action) => action.pending)}
        sending=""
        aria-haspopup="menu"
        aria-expanded=${open ? 'true' : 'false'}
        aria-label="More actions"
        title="More actions"
        onClick=${() => setOpen(!open)}
      >${main ? ActionIcon.caret : ActionIcon.more}<//>${
        open &&
        html`<span class="cmenulist" role="menu">${more.map((m) =>
          m.action
            ? html`<${Button} variant="menu" class="cmenuitem" role="menuitem" title=${m.title} disabled=${m.disabled} pending=${m.pending} action=${async (
                e: Event,
              ) => {
                const refusal = await m.action?.(e);
                if (!refusal) setOpen(false);
                return refusal;
              }} sending=${m.sending} done=${m.done} onError=${m.onError}>${m.icon}<span>${m.label}</span><//>`
            : html`<${Button} variant="menu" role="menuitem" class="cmenuitem" title=${m.title} disabled=${m.disabled} pending=${m.pending} sending=${m.sending} onClick=${(
                e: Event,
              ) => {
                setOpen(false);
                m.onClick?.(e);
              }}>${m.icon}<span>${m.label}</span><//>`,
        )}</span>`
      }</span>`;
}

export const OpenIcon = html`<svg class="openicon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.854-1h4.146a.25.25 0 0 1 .25.25v4.146a.25.25 0 0 1-.427.177L13.03 4.03 9.28 7.78a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l3.75-3.75-1.543-1.543A.25.25 0 0 1 10.604 1Z" /></svg>`;

export function OpenArrow({ open }: { open: CardOpen }) {
  if ('control' in open) return html`<span class="gopen" onClick=${(e: Event) => e.stopPropagation()}>${open.control}</span>`;
  return html`<a class="gopen" href=${open.href} target="_blank" rel="noopener" title=${open.label} aria-label=${open.label} onClick=${(
    e: Event,
  ) => {
    e.stopPropagation();
    open.onOpen?.();
    open.here?.(e);
  }}>${open.icon ?? OpenIcon}</a>`;
}

export const RepoIcon = html`<svg class="repoicon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.249.249 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z" /></svg>`;

export const initials = (name: string): string =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');

export function githubAvatarUrl(login: string): string | undefined {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) return undefined;
  return `https://avatars.githubusercontent.com/${login}?size=48`;
}

export function Avatar({ url, name, size = 24, cls = 'rv-initials' }: { url?: string; name: string; size?: number; cls?: string }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  if (!url || failedUrl === url) return html`<span class=${cls} aria-hidden="true">${initials(name)}</span>`;
  return html`<img src=${url} alt="" width=${size} height=${size} loading="lazy" referrerpolicy="no-referrer" onError=${() => setFailedUrl(url)} />`;
}

export function personLabel(person: CardPerson): string {
  const name = person.name && person.name !== person.login ? ` (${person.name})` : '';
  return `${person.role}: ${person.login}${name}`;
}

export const PersonChip = ({ person }: { person: CardPerson }) =>
  html`<span class="gavatar" role="img" title=${personLabel(person)} aria-label=${personLabel(person)}><${Avatar} url=${person.avatarUrl} name=${person.name ?? person.login} size=${20} cls="gavatar-initials" /></span>`;

const STATE_WORD_WHOLE_CHARS = 12;

export function Card(p: CardProps) {
  const mark = p.state?.mark;
  const cls = ['card gcard', mark === 'edge' && `gcard-edge gedge-${p.state!.tone}`, p.quiet && 'dim quiet', p.cls]
    .filter(Boolean)
    .join(' ');
  const long = !!p.state && p.state.word.length > STATE_WORD_WHOLE_CHARS;
  const icon = p.icon && html`<span class="gicon">${p.icon}</span>`;
  const state =
    p.state &&
    (p.state.icon ??
      html`<span class=${(mark === 'chip' ? 'gchip ' : 'gword ') + p.state.tone + (long ? ' long' : '')} title=${long ? p.state.word : undefined}>${p.state.word}</span>`);
  return html`<div ...${p.attrs ?? {}} class=${cls} onClick=${p.onClick} style=${p.onClick ? undefined : 'cursor:default'}>
    <div class="gline gtop">${p.iconFirst && icon}<b class="gtitle" title=${p.titleAttr}>${p.title}</b>${!p.iconFirst && icon}<span class="gfill"></span>${!p.status && state}${p.person && html`<${PersonChip} person=${p.person} />`}${p.open && html`<${OpenArrow} open=${p.open} />`}</div>
    ${p.status && html`<div class="gline gstate">${p.status}</div>`}
    ${(p.context || p.action || p.lead) && html`<div class="gline gcontext">${p.lead ? html`<span class="gctx"><span class="glead">${p.lead}</span><span class="gtext" title=${p.contextTitle}>${p.context}</span></span>` : html`<span class="gtext" title=${p.contextTitle}>${p.context}</span>`}${p.action && html`<span class="gaction">${p.action}</span>`}</div>`}
    ${p.now && html`<div class="gline gnow dim"><span class="gtext" title=${p.nowTitle}>${p.now}</span></div>`}
    ${p.foot && html`<div class="gline gfoot dim"><span class="gtext">${p.foot.left}</span>${p.foot.right && html`<span class="gright">${p.foot.right}</span>`}</div>`}
    ${p.actions && html`<div class="gline gactions" onClick=${(e: Event) => e.stopPropagation()}>${p.actions}</div>`}
    ${p.extra}
  </div>`;
}

export function ExpandingCard(p: CardProps & { more: Children }) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(!open);
  const { more, actions, ...card } = p;
  return Card({
    ...card,
    cls: [p.cls, 'gexpand', open && 'open'].filter(Boolean).join(' '),
    attrs: {
      ...p.attrs,
      role: 'button',
      tabindex: '0',
      'aria-expanded': String(open),
      onKeyDown: (e: KeyboardEvent) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          toggle();
        }
      },
    },
    onClick: toggle,
    extra: [
      open && html`<div class="gmore" onClick=${(e: Event) => e.stopPropagation()}>${more}</div>`,
      actions && html`<div class="gline gactions" onClick=${(e: Event) => e.stopPropagation()}>${actions}</div>`,
    ],
  });
}
