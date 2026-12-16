import { useState } from 'preact/hooks';
import { HttpError, json } from './api.js';
import { html } from './common.js';

export type ReviewSignInFailure = 'rejected' | 'limited' | 'error';

const FAILURE_COPY: Record<ReviewSignInFailure, string> = {
  rejected: "That password didn't work. Check it and try again.",
  limited: 'Too many tries. Wait a few minutes and try again.',
  error: "Sign-in didn't finish. Try again in a moment.",
};

export async function signInForReview(password: string): Promise<ReviewSignInFailure | null> {
  try {
    const result = await json<{ destination: string }>('/api/auth/review/sign-in', { credential: password });
    location.replace(result.destination);
    return null;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) return 'rejected';
    if (e instanceof HttpError && e.status === 429) return 'limited';
    return 'error';
  }
}

export function ReviewSignIn({ submit = signInForReview }: { submit?: (password: string) => Promise<ReviewSignInFailure | null> }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReviewSignInFailure | null>(null);
  if (!open) return html`<button class="auth-review-link" type="button" onClick=${() => setOpen(true)}>App Review sign-in</button>`;
  const send = async (event: Event) => {
    event.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setFailure(null);
    const outcome = await submit(password);
    if (!outcome) return;
    setFailure(outcome);
    setBusy(false);
  };
  return html`<form class="auth-review" onSubmit=${send}><label>App Review password<input type="password" autocomplete="current-password" autofocus value=${password} onInput=${(event: Event) => setPassword((event.currentTarget as HTMLInputElement).value)} /></label>${
    failure && html`<p class="auth-review-error" role="alert">${FAILURE_COPY[failure]}</p>`
  }<button class="auth-github" type="submit" disabled=${busy || !password}>${busy ? 'Signing in…' : 'Sign in'}</button></form>`;
}
