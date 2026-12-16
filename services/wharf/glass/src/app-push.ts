import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import type { PermissionStatus } from '@capacitor/push-notifications';
import { useEffect, useState } from 'preact/hooks';
import { json } from './api.js';
import { supports } from './app-shell.js';
import type { ShellInfo } from './app-shell.js';
import { html } from './common.js';
import { Button } from '../../../../packages/glass-ui/ui/components/button.js';

export type NotificationsState = 'off' | 'on' | 'blocked';
type DevicePlatform = 'android' | 'ios';

const REGISTERED_TOKEN = 'glass-notifications-token';
const DECISION_ROUTE = /^#decision\/[^/?#\s]{1,600}$/;

export function decisionRouteFrom(data: unknown): string | undefined {
  const route = (data as { route?: unknown } | null | undefined)?.route;
  return typeof route === 'string' && DECISION_ROUTE.test(route) ? route : undefined;
}

export function stateFromPermission(permission: PermissionStatus['receive'], registered: boolean): NotificationsState {
  if (permission === 'denied') return 'blocked';
  return permission === 'granted' && registered ? 'on' : 'off';
}

const devicePlatform = (): DevicePlatform => (Capacitor.getPlatform() === 'ios' ? 'ios' : 'android');

export function followNotificationTaps(info: ShellInfo | undefined, open: (route: string) => void = (route) => { location.hash = route; }): void {
  if (!supports(info, 'push')) return;
  void PushNotifications.addListener('registration', ({ value }) => {
    const previous = localStorage.getItem(REGISTERED_TOKEN);
    if (previous && previous !== value) void registerToken(value).catch(() => {});
  });
  void PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const route = decisionRouteFrom(notification.data);
    if (route) open(route);
  });
}

export async function notificationsState(): Promise<NotificationsState> {
  return stateFromPermission((await PushNotifications.checkPermissions()).receive, !!localStorage.getItem(REGISTERED_TOKEN));
}

function deviceToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    const listeners = [
      PushNotifications.addListener('registration', ({ value }) => { stop(); resolve(value); }),
      PushNotifications.addListener('registrationError', ({ error }) => { stop(); reject(new Error(error)); }),
    ];
    const stop = () => listeners.forEach((listener) => void listener.then((handle) => handle.remove()));
    PushNotifications.register().catch((e: unknown) => { stop(); reject(e); });
  });
}

async function registerToken(token: string): Promise<void> {
  await json('/api/glass/push-devices', { provider: 'fcm', platform: devicePlatform(), token });
  localStorage.setItem(REGISTERED_TOKEN, token);
}

export async function turnOnNotifications(): Promise<NotificationsState> {
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted' && permission.receive !== 'denied') permission = await PushNotifications.requestPermissions();
  if (permission.receive !== 'granted') return stateFromPermission(permission.receive, false);
  await registerToken(await deviceToken());
  return 'on';
}

export async function turnOffNotifications(): Promise<NotificationsState> {
  const token = localStorage.getItem(REGISTERED_TOKEN);
  if (token) await json('/api/glass/push-devices', { provider: 'fcm', platform: devicePlatform(), token }, 'DELETE');
  localStorage.removeItem(REGISTERED_TOKEN);
  await PushNotifications.unregister().catch(() => {});
  return 'off';
}

export async function renewNotifications(info: ShellInfo | undefined): Promise<void> {
  if (!supports(info, 'push') || (await notificationsState()) !== 'on') return;
  await deviceToken().then(registerToken).catch(() => {});
}

export function forgetNotifications(info: ShellInfo | undefined): void {
  if (!supports(info, 'push')) return;
  localStorage.removeItem(REGISTERED_TOKEN);
  void PushNotifications.unregister().catch(() => {});
}

const NOTIFICATIONS_COPY: Record<NotificationsState, { detail: string; button?: string }> = {
  off: { detail: 'Get a notification on this phone when a decision is waiting for you', button: 'Turn on notifications' },
  on: { detail: 'This phone gets a notification when a decision is waiting for you', button: 'Turn off notifications' },
  blocked: { detail: "Notifications for spyglass are off in your phone's settings. Turn them on there, then come back" },
};

export function NotificationsSettings({ notify }: { notify: (text: string, bad?: boolean) => void }) {
  const [state, setState] = useState<NotificationsState | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void notificationsState().then(setState, () => setState('off'));
  }, []);
  const change = async () => {
    setBusy(true);
    try {
      setState(state === 'on' ? await turnOffNotifications() : await turnOnNotifications());
    } catch {
      notify(state === 'on' ? "Couldn't turn off notifications. Try again" : "Couldn't turn on notifications. Try again", true);
    } finally {
      setBusy(false);
    }
  };
  const copy = state && NOTIFICATIONS_COPY[state];
  return html`<section class="boat-settings" aria-labelledby="notifications-heading"><h2 id="notifications-heading">Notifications</h2>${copy && html`<p class="dim">${copy.detail}</p>${copy.button && html`<${Button} disabled=${busy} onClick=${() => void change()}>${copy.button}<//>`}`}</section>`;
}
