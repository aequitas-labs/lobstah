import { render } from 'preact';
import { createWharfBackend } from '../../../../packages/glass-ui/ui/backends/wharf.js';
import type { WharfBackend } from '../../../../packages/glass-ui/ui/backends/wharf.js';
import { createMirrorBackend } from '../../../../packages/glass-ui/ui/backends/mirror.js';
import type { MirrorBackend } from '../../../../packages/glass-ui/ui/backends/mirror.js';
import { Age } from '../../../../packages/glass-ui/ui/components/common.js';
import { startGlassPage } from '../../../../packages/glass-ui/ui/start.js';
import type { GlassPage } from '../../../../packages/glass-ui/ui/start.js';
import { HttpError, json } from './api.js';
import { AuthScreen, authDestination, authEntry } from './auth-screen.js';
import { coverAppViewport, decisionBadge, followReadingSurface, nativeShell, supports, versionLine } from './app-shell.js';
import type { ShellInfo } from './app-shell.js';
import { NotificationsSettings, followNotificationTaps, forgetNotifications, renewNotifications } from './app-push.js';
import { connectWidget, disconnectWidget, refreshWidget } from './app-widget.js';
import { connectShare, disconnectShare } from './app-share.js';
import { followMessageShortcut } from './app-shortcuts.js';
import { APP_SIGN_IN_RETURN, finishAppSignIn, forgetAppSignIn, inGlassApp, pendingAppSignInMatches, startAppSignIn } from './app-sign-in.js';
import type { AuthState } from './auth-screen.js';
import { Boats } from './boats.js';
import { CardDetail } from '../../../../packages/glass-ui/ui/components/canonical-card.js';
import { html } from './common.js';
import { DeviceConsent } from './device.js';
import { PasskeyPairing } from './pairing.js';
import { glassSocket } from './socket.js';
import { Button } from '../../../../packages/glass-ui/ui/components/button.js';
import { ITEM_ICON } from '../../../../packages/glass-ui/ui/components/icons.js';

type HostedBackend = WharfBackend | MirrorBackend;

interface Session {
  page: GlassPage;
  backend: HostedBackend;
  stop(): void;
}

let session: Session | undefined;
let shell: ShellInfo | undefined;
let hadSession = false;
const WHARF_FOOTER = 'wharf · PR watches and repair run on your boats';
let notice: { text: string; bad: boolean } | undefined;

function translateLink(): { kind: 'dispatch' | 'trap'; id: string } | undefined {
  const hash = location.hash;
  const item = /^#(job|trap)\/([A-Za-z0-9_-]{1,128})$/.exec(hash);
  const view = { '#jobs': '#dispatches', '#job': '#dispatches', '#trap': '#traps', '#review': '#reviews' }[item ? '#' + item[1] : hash];
  if (/^#review\/[A-Za-z0-9_-]{1,128}$/.test(hash)) history.replaceState(null, '', '#reviews');
  else if (view) history.replaceState(null, '', view);
  return item ? { kind: item[1] === 'job' ? 'dispatch' : 'trap', id: item[2]! } : undefined;
}

function showAuth(state: AuthState, returnLink?: string): void {
  const device = authDestination(location).pathname === '/device';
  render(html`<${AuthScreen} state=${state} authenticate=${authenticate} device=${device} returnLink=${returnLink} review=${inGlassApp()} />`, document.body);
}

const BROWSER_RETURN_GRACE_MS = 1500;

function resetWhenBrowserCloses(): void {
  const returned = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', returned);
    setTimeout(() => {
      if (!authBusy) return;
      authBusy = false;
      showAuth('signin');
    }, BROWSER_RETURN_GRACE_MS);
  };
  document.addEventListener('visibilitychange', returned);
}

async function authenticateInApp(destination: URL): Promise<void> {
  try {
    if ((await startAppSignIn(destination)) === 'cancelled') {
      authBusy = false;
      showAuth('cancelled');
    } else resetWhenBrowserCloses();
  } catch (e) {
    forgetAppSignIn();
    authBusy = false;
    showAuth(e instanceof HttpError && e.status === 403 ? 'denied' : 'error');
  }
}

async function finishInApp(): Promise<void> {
  const result = await finishAppSignIn(location.search);
  if ('destination' in result) location.replace(result.destination);
  else if (sessionHint() === 'in') location.replace('/');
  else showAuth(result.failure);
}

let authBusy = false;
async function authenticate(): Promise<void> {
  if (authBusy) return;
  authBusy = true;
  showAuth('connecting');
  if (inGlassApp()) return authenticateInApp(authDestination(location));
  try {
    const destination = authDestination(location);
    const failure = new URL('/api/auth/error', location.origin);
    failure.searchParams.set('returnTo', destination.pathname + destination.search + destination.hash);
    const result = await json<{ url: string }>('/api/auth/sign-in/social', {
      provider: 'github',
      callbackURL: destination.href,
      errorCallbackURL: failure.href,
    });
    location.assign(result.url);
  } catch (e) {
    showAuth(e instanceof HttpError && e.status === 403 ? 'denied' : 'error');
    authBusy = false;
  }
}

function end(state: AuthState): void {
  session?.stop();
  session = undefined;
  void decisionBadge(shell)(0);
  showAuth(state);
}

function notify(text: string, bad = false): void {
  notice = { text, bad };
  session?.page.repaint();
}

async function action(path: string, body: unknown): Promise<boolean> {
  try {
    await json('/api/glass/' + path, body);
    notify(path === 'requests' ? 'Queued for the helm; it expires in 10 minutes.' : path.endsWith('/revoke') ? 'Boat revoked.' : 'Saved.');
    await session?.page.refresh();
    return true;
  } catch (e) {
    notify((e as Error).message, true);
    return false;
  }
}

async function signOut(): Promise<void> {
  forgetAppSignIn();
  forgetNotifications(shell);
  disconnectWidget(shell);
  disconnectShare(shell);
  const live = session;
  live?.stop();
  session = undefined;
  try {
    await json('/api/auth/sign-out', {});
    void decisionBadge(shell)(0);
    showAuth('signed-out');
  } catch (e) {
    notify((e as Error).message, true);
    if (live) start();
  }
}

async function deleteAccount(): Promise<void> {
  try {
    await json('/api/glass/account', { confirm: true }, 'DELETE');
    end('signed-out');
  } catch (e) {
    notify((e as Error).message, true);
  }
}

function MirrorChips({ backend }: { backend: MirrorBackend }) {
  return backend
    .boats()
    .map(
      (b) =>
        html`<span key=${b.boat} class=${b.stale ? 'chip warn' : 'chip dim'} title=${b.stale ? 'asleep: its rows are read-only' : 'mirrored from this boat'}>${b.name} · mirrored ${Age(b.at)} ago${b.stale ? ' · asleep' : ''}</span>`,
    );
}

function HostedCard({ backend }: { backend: HostedBackend }): ReturnType<typeof html> | null {
  const match = /^#card\/(c\d{1,15})$/.exec(location.hash);
  if (!match) return null;
  return html`<section class="card"><${Button} onClick=${() => {
    location.hash = '#deck';
  }}>Close card<//><${CardDetail}
    id=${match[1]}
    load=${(id: string) => json<import('../../../../packages/core/src/backend-model.js').GlassCard>(`/api/glass/cards/${encodeURIComponent(id)}`)}
    open=${(item: import('../../../../packages/core/src/backend-model.js').GlassCardItem) => {
      location.hash = `#${item.kind}/${item.id}`;
    }}
    boatName=${(id: string) => backend.account()?.boats.find((boat) => boat.id === id)?.name}
  /></section>`;
}

function start(mirror = false): void {
  const signedOut = (status: 401 | 403) => end(status === 403 ? 'denied' : hadSession ? 'expired' : 'signin');
  let page: GlassPage | undefined;
  let mirrorBackend: MirrorBackend | undefined;
  const socket = glassSocket({
    live: (open) => page?.live(open),
    refresh: () => void page?.refresh(),
    snapshot: (pushed) => {
      if (mirrorBackend) page?.apply(mirrorBackend.applySnapshot(pushed));
    },
  });
  const wharf = createWharfBackend({ onSignedOut: signedOut });
  const backend: HostedBackend = mirror ? (mirrorBackend = createMirrorBackend({ wharf, onSignedOut: signedOut, socket })) : wharf;
  const pending = translateLink();
  const follow = () => {
    const item = translateLink();
    if (item) page?.open(item);
  };
  window.addEventListener('hashchange', follow);
  page = startGlassPage(backend, {
    chips: () => [
      'boats' in backend
        ? html`<${MirrorChips} backend=${backend} />`
        : html`<span class="chip">${backend.account()?.helmLive ? 'helm live' : 'no helm signed on'}</span>`,
      html`<${Button} onClick=${() => void signOut()}>${ITEM_ICON.signOut}Sign out<//>`,
    ],
    banner: () => [
      notice && html`<div class=${notice.bad ? 'bad' : 'ok'} role=${notice.bad ? 'alert' : 'status'}>${notice.text}</div>`,
      html`<${HostedCard} backend=${backend} />`,
    ],
    boats: () =>
      html`<${Boats} boats=${backend.account()?.boats ?? []} mirrors=${mirror ? (backend as MirrorBackend).boats() : []} action=${action} deleteAccount=${deleteAccount} settings=${supports(shell, 'push') ? html`<${NotificationsSettings} notify=${notify} />` : null} />`,
    footer: shell ? `${WHARF_FOOTER} · ${versionLine(shell)}` : WHARF_FOOTER,
    badge: (count: number) => {
      refreshWidget(shell);
      return decisionBadge(shell)(count);
    },
    fleet: () =>
      'boats' in backend
        ? html`<${MirrorChips} backend=${backend} />`
        : html`<span class="chip">helm ${backend.account()?.helmLive ? 'live' : 'unknown / no live lease'}</span>`,
    signOut: () => void signOut(),
    asleep: () => mirror && (backend as MirrorBackend).boats().some((b) => b.stale),
  });
  if (pending) page.open(pending);
  const live = page;
  const stopReadingSurface = followReadingSurface(shell);
  const stopMessageShortcut = followMessageShortcut(shell);
  socket.connect();
  hadSession = true;
  document.title = 'lobstah spyglass';
  session = {
    page: live,
    backend,
    stop() {
      live.stop();
      stopReadingSurface();
      stopMessageShortcut();
      socket.close();
      window.removeEventListener('hashchange', follow);
    },
  };
}

function sessionHint(): string | undefined {
  return document.querySelector<HTMLMetaElement>('meta[name="lobstah-session"]')?.content;
}

function showPairing(): void {
  hadSession = true;
  render(html`<${PasskeyPairing} signedOut=${(status: 401 | 403) => end(status === 403 ? 'denied' : 'expired')} />`, document.body);
}

function showDevice(): void {
  hadSession = true;
  render(html`<${DeviceConsent} signedOut=${(status: 401 | 403) => end(status === 403 ? 'denied' : 'expired')} />`, document.body);
}

async function boot(): Promise<void> {
  if (inGlassApp()) coverAppViewport(document);
  if (location.pathname === APP_SIGN_IN_RETURN) {
    if (inGlassApp() || pendingAppSignInMatches(location.search)) return finishInApp();
    return showAuth('return-to-app', location.href);
  }
  const entry = authEntry(location);
  if (entry) return showAuth(entry);
  const hint = sessionHint();
  if (hint === 'out') return showAuth('signin');
  if (hint === 'denied') return showAuth('denied');
  try {
    await json('/api/glass');
    if (location.pathname === '/device') return showDevice();
    if (location.pathname === '/passkey') return showPairing();
    const mirrored = await json<{ boats?: unknown }>('/api/glass/mirror').catch(() => undefined);
    shell = await nativeShell();
    followNotificationTaps(shell);
    void renewNotifications(shell);
    void connectWidget(shell);
    void connectShare(shell);
    start(Array.isArray(mirrored?.boats) && mirrored.boats.length > 0);
  } catch (e) {
    showAuth(e instanceof HttpError ? (e.status === 403 ? 'denied' : e.status === 401 ? 'signin' : 'error') : 'error');
  }
}

void boot();
