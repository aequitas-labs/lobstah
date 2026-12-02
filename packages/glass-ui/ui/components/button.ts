import { useState } from 'preact/hooks';
import type { Children } from '../html.js';
import { html } from '../html.js';
import { showToast } from './toast.js';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'icon' | 'icon-flat' | 'menu';
export type ButtonSize = 'md' | 'lg';

export type ButtonAction = (event: Event) => Promise<string | undefined | void> | string | undefined | void;

export const buttonClass = (variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra?: string | false | null): string =>
  ['btn', variant === 'icon-flat' && 'btn-icon', `btn-${variant}`, size === 'lg' && 'btn-lg', extra].filter(Boolean).join(' ');

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  href?: string;
  label?: string;
  pressed?: boolean;
  class?: string | false;
  type?: 'button' | 'submit';
  action?: ButtonAction;
  pending?: boolean;
  sending?: string;
  preserveLabel?: boolean;
  pendingTitle?: string;
  showError?: boolean;
  onError?: (message: string) => void;
  done?: string;
  onClick?: (event: Event) => void;
  children?: Children;
  [attr: string]: unknown;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  href,
  label,
  pressed,
  class: extra,
  type = 'button',
  action,
  pending = false,
  sending = 'Sending…',
  preserveLabel = false,
  pendingTitle,
  showError = true,
  onError,
  done,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const [localBusy, setBusy] = useState(false);
  const busy = localBusy || pending;
  const [error, setError] = useState<string>();
  const { disabled, ...attributes } = rest;
  const cls = buttonClass(variant, size, [extra, pressed && 'on'].filter(Boolean).join(' ') || undefined);
  const named = label ? { 'aria-label': label, title: (rest.title as string | undefined) ?? label } : {};
  const toggle = pressed === undefined ? {} : { 'aria-pressed': pressed ? 'true' : 'false' };
  const reportError = (message: string) => {
    if (onError) onError(message);
    else setError(message);
  };
  const run = action
    ? async (event: Event) => {
        event.preventDefault();
        if (busy || disabled) return;
        setBusy(true);
        setError(undefined);
        try {
          const refusal = await action(event);
          if (refusal) reportError(refusal);
          else if (done) showToast(done);
        } catch (error) {
          reportError(error instanceof Error ? error.message : 'The action could not be completed.');
        } finally {
          setBusy(false);
        }
      }
    : undefined;
  const spinner = html`<span class="runicon" aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><g class="runspin"><circle cx="8" cy="8" r="6" stroke-opacity="0.3"/><path d="M8 2a6 6 0 0 1 6 6"/></g><circle class="rundot" cx="8" cy="8" r="4" fill="currentColor" stroke="none"/></svg></span>`;
  const buttonChildren = busy ? html`${spinner}${preserveLabel ? children : sending}` : children;
  const title = busy && pendingTitle ? pendingTitle : ((attributes.title as string | undefined) ?? (named.title as string | undefined));
  const control =
    href !== undefined
      ? html`<a class=${cls} href=${href} ...${named} ...${attributes} title=${title} aria-busy=${busy ? 'true' : undefined} onClick=${onClick}>${buttonChildren}</a>`
      : html`<button type=${type} class=${cls} ...${named} ...${toggle} ...${attributes} title=${title} disabled=${disabled || busy} aria-busy=${busy ? 'true' : undefined} onClick=${action ? run : onClick}>${buttonChildren}</button>`;
  return href !== undefined ? control : html`${control}${showError && error && html`<span class="bad" role="alert">${error}</span>`}`;
}
