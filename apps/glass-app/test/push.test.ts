import { beforeEach, describe, expect, it, vi } from 'vitest';
import { followNotificationTaps, turnOnNotifications, turnOffNotifications } from '../../../services/wharf/glass/src/app-push.js';
import { WEB_BRIDGE_VERSION } from '../../../services/wharf/glass/src/app-shell.js';

const native = vi.hoisted(() => ({
  platform: 'ios',
  token: 'fcm-initial-device-token',
  listeners: new Map<string, Set<(data: { value: string }) => void>>(),
  json: vi.fn(async () => ({})),
}));

vi.mock('@capacitor/core', async (original) => ({
  ...await original<Record<string, unknown>>(),
  Capacitor: { getPlatform: () => native.platform },
}));
vi.mock('../../../services/wharf/glass/src/api.js', () => ({ json: native.json }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {
  checkPermissions: async () => ({ receive: 'granted' }),
  addListener: async (event: string, callback: (data: { value: string }) => void) => {
    const callbacks = native.listeners.get(event) ?? new Set();
    callbacks.add(callback);
    native.listeners.set(event, callbacks);
    return { remove: async () => { callbacks.delete(callback); } };
  },
  register: async () => { for (const callback of native.listeners.get('registration') ?? []) callback({ value: native.token }); },
  unregister: async () => {},
} }));

beforeEach(() => {
  const savedTokens = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => savedTokens.get(key) ?? null,
    setItem: (key: string, value: string) => { savedTokens.set(key, value); },
    removeItem: (key: string) => { savedTokens.delete(key); },
  });
  native.listeners.clear();
  native.json.mockClear();
  native.token = 'fcm-initial-device-token';
});

describe('FCM registration', () => {
  it.each(['ios', 'android'])('registers and removes a %s FCM token through the same API', async (platform) => {
    native.platform = platform;
    expect(await turnOnNotifications()).toBe('on');
    expect(native.json).toHaveBeenLastCalledWith('/api/glass/push-devices', { provider: 'fcm', platform, token: native.token });
    expect(await turnOffNotifications()).toBe('off');
    expect(native.json).toHaveBeenLastCalledWith('/api/glass/push-devices', { provider: 'fcm', platform, token: native.token }, 'DELETE');
  });

  it('registers refreshed FCM tokens only while this device has notifications on', async () => {
    native.platform = 'ios';
    followNotificationTaps({ shellVersion: '0.1.0', shellBuild: '1', bridgeVersion: WEB_BRIDGE_VERSION, capabilities: ['push'] });
    await turnOnNotifications();
    for (const callback of native.listeners.get('registration') ?? []) callback({ value: 'fcm-refreshed-device-token' });
    await vi.waitFor(() => expect(native.json).toHaveBeenLastCalledWith('/api/glass/push-devices', { provider: 'fcm', platform: 'ios', token: 'fcm-refreshed-device-token' }));
    await turnOffNotifications();
    native.json.mockClear();
    for (const callback of native.listeners.get('registration') ?? []) callback({ value: 'fcm-rotated-after-opt-out' });
    expect(native.json).not.toHaveBeenCalled();
  });
});
