import { afterEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { render } from 'preact';
import { ReviewSignIn, signInForReview } from '../../../services/wharf/glass/src/review-sign-in.js';
import type { ReviewSignInFailure } from '../../../services/wharf/glass/src/review-sign-in.js';
import { html } from '../../../services/wharf/glass/src/common.js';

function glassWindow(): Window {
  const window = new Window({ url: 'https://glass.lobstah.dev/' });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', window.location);
  vi.stubGlobal('Event', window.Event);
  return window;
}

function answering(status: number, body: unknown) {
  const sent: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
  return sent;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App Review sign-in', () => {
  it('sends the password to wharf and opens the glass on success', async () => {
    const window = glassWindow();
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    const sent = answering(200, { destination: '/' });
    expect(await signInForReview('review-password')).toBeNull();
    expect(sent).toEqual([{ url: '/api/auth/review/sign-in', body: { credential: 'review-password' } }]);
    expect(replace).toHaveBeenCalledWith('/');
  });

  it('tells a wrong password apart from too many tries and from a failure', async () => {
    glassWindow();
    answering(401, { code: 'UNAUTHORIZED' });
    expect(await signInForReview('wrong')).toBe('rejected');
    answering(429, { message: 'Too many requests' });
    expect(await signInForReview('wrong')).toBe('limited');
    answering(503, { error: 'wharf unavailable' });
    expect(await signInForReview('wrong')).toBe('error');
  });

  it('starts as a link, then asks for the password and says what went wrong', async () => {
    const window = glassWindow();
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    const tried: string[] = [];
    const submit = async (password: string): Promise<ReviewSignInFailure | null> => { tried.push(password); return 'rejected'; };
    render(html`<${ReviewSignIn} submit=${submit} />`, host as unknown as Element);
    expect(host.querySelector('input')).toBeNull();
    const link = host.querySelector('button.auth-review-link')!;
    expect(link.textContent).toBe('App Review sign-in');
    (link as unknown as HTMLButtonElement).click();
    await settled();
    const input = host.querySelector('input[type="password"]') as unknown as HTMLInputElement;
    expect(host.querySelector('label')!.textContent).toBe('App Review password');
    input.value = 'review-password';
    input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
    await settled();
    host.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event);
    await settled();
    expect(tried).toEqual(['review-password']);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("That password didn't work. Check it and try again.");
    render(null, host as unknown as Element);
  });
});
