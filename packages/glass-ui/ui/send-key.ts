import { html } from './html.js';

export const touchOnly = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(hover: none) and (pointer: coarse)').matches;

export function isMac(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad/i.test(nav.userAgentData?.platform || nav.platform || '');
}

export function isSendKey(e: KeyboardEvent): boolean {
  if (e.key !== 'Enter' || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return false;
  return e.ctrlKey !== e.metaKey && (e.ctrlKey || isMac());
}

export const onSendKey =
  (enabled: () => boolean, send: () => void) =>
  (e: KeyboardEvent): void => {
    if (!isSendKey(e)) return;
    e.preventDefault();
    if (enabled()) send();
  };

export const SendHint = () => html`<span class="sendhint" aria-hidden="true">${isMac() ? '⌘↵ to send' : 'Ctrl+↵ to send'}</span>`;

export const sendShortcut = (): string => (isMac() ? 'Meta+Enter Control+Enter' : 'Control+Enter');
