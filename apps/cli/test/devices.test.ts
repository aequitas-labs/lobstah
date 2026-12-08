import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claimBait, createDeviceLease, enqueue, ensureLayout, readDeviceLease, signOnTrap, type DevicePool, type TrapRegistration } from '@lobstah/core';
import {
  claimDevice,
  deviceViews,
  planDeviceCull,
  releaseDevice,
  releaseDevicesOnReport,
  runDeviceCull,
  type AndroidVirtualDevice,
  type DeviceTools,
  type Simulator,
} from '../src/devices.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const HOUR_MS = 3_600_000;
const NOW = Date.parse('2026-12-08T12:00:00Z');

const pool: DevicePool = {
  ios: { 'iPhone 17 Pro': 'iPhone 17 Pro, iOS 26.3', 'iPhone Air': 'iPhone Air, iOS 26.3' },
  android: { bao_test: 'Pixel 5, API 35' },
};

interface FakeDeviceTools extends DeviceTools {
  calls: string[];
  simulatorList: Simulator[];
  androidList: AndroidVirtualDevice[];
  serials: string[];
}

function fakeTools(simulatorList: Simulator[] = [], androidList: AndroidVirtualDevice[] = []): FakeDeviceTools {
  const tools: FakeDeviceTools = {
    calls: [],
    simulatorList,
    androidList,
    serials: [],
    simulators: () => tools.simulatorList,
    androidVirtualDevices: () => tools.androidList,
    emulatorSerials: () => tools.serials,
    emulatorCommand: () => 'emulator',
    eraseSimulator: (udid) => void tools.calls.push(`erase ${udid}`),
    bootSimulator: (udid) => {
      tools.calls.push(`boot ${udid}`);
      tools.simulatorList = tools.simulatorList.map((simulator) => (simulator.udid === udid ? { ...simulator, booted: true } : simulator));
    },
    shutdownSimulator: (udid) => {
      tools.calls.push(`shutdown ${udid}`);
      tools.simulatorList = tools.simulatorList.map((simulator) => (simulator.udid === udid ? { ...simulator, booted: false } : simulator));
    },
    deleteSimulator: (udid) => void tools.calls.push(`delete ${udid}`),
    deleteAndroidVirtualDevice: (name) => void tools.calls.push(`delete avd ${name}`),
  };
  return tools;
}

const simulator = (name: string, udid: string, fields: Partial<Simulator> = {}): Simulator => ({ name, udid, runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-3', available: true, booted: false, createdAt: NOW - 100 * HOUR_MS, ...fields });
const androidDevice = (name: string, fields: Partial<AndroidVirtualDevice> = {}): AndroidVirtualDevice => ({ name, booted: false, createdAt: NOW - 100 * HOUR_MS, ...fields });

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-devices-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function signedOnTrap(sessionId: string): TrapRegistration {
  const worktree = path.join(home, sessionId);
  fs.mkdirSync(worktree, { recursive: true });
  const signed = signOnTrap({ sessionId, harness: 'claude', repo: 'web', worktree, cwd: worktree, ttlMs: 60_000 });
  if (!('ok' in signed)) throw new Error('unexpected hold');
  return signed.ok;
}

describe('iOS device leases', () => {
  it('leases, erases and boots a free simulator, then refuses another trap', () => {
    const tools = fakeTools([simulator('iPhone 17 Pro', 'UDID-PRO')]);
    const first = signedOnTrap('session-a');
    const second = signedOnTrap('session-b');

    expect(claimDevice(pool, 'iPhone 17 Pro', { trapId: first.trapId, dispatchId: 'dispatch-a' }, tools, NOW)).toEqual({ group: 'ios', name: 'iPhone 17 Pro', udid: 'UDID-PRO' });
    expect(tools.calls).toEqual(['erase UDID-PRO', 'boot UDID-PRO']);
    expect(readDeviceLease('iPhone 17 Pro')).toMatchObject({ trapId: first.trapId, dispatchId: 'dispatch-a', udid: 'UDID-PRO' });

    expect(() => claimDevice(pool, 'iPhone 17 Pro', { trapId: second.trapId, dispatchId: 'dispatch-b' }, tools, NOW)).toThrow(/is leased by .* for dispatch dispatch-a/);
    expect(tools.calls).toEqual(['erase UDID-PRO', 'boot UDID-PRO']);
    expect(deviceViews(pool, tools).find((view) => view.name === 'iPhone 17 Pro')).toMatchObject({ present: true, booted: true, lease: { dispatch: 'dispatch-a' } });
  });

  it('takes over a lease whose trap has signed off', () => {
    const tools = fakeTools([simulator('iPhone 17 Pro', 'UDID-PRO')]);
    createDeviceLease({ device: 'iPhone 17 Pro', trapId: 'deadbeef', udid: 'UDID-PRO', leasedAt: new Date(NOW).toISOString() });
    const trap = signedOnTrap('session-a');
    expect(claimDevice(pool, 'iPhone 17 Pro', { trapId: trap.trapId }, tools, NOW)).toMatchObject({ udid: 'UDID-PRO' });
    expect(readDeviceLease('iPhone 17 Pro')?.trapId).toBe(trap.trapId);
  });

  it('refuses names outside the pool and names missing from the machine', () => {
    const tools = fakeTools([]);
    expect(() => claimDevice(pool, 'iPhone 9', {}, tools, NOW)).toThrow('"iPhone 9" is not in the device pool');
    expect(() => claimDevice(pool, 'iPhone Air', {}, tools, NOW)).toThrow('no simulator named "iPhone Air"');
    expect(readDeviceLease('iPhone Air')).toBeUndefined();
    expect(deviceViews(pool, tools).map((view) => [view.name, view.present])).toEqual([
      ['iPhone 17 Pro', false],
      ['iPhone Air', false],
      ['bao_test', false],
    ]);
  });

  it('release shuts the leased simulator down by UDID and drops the lease', () => {
    const tools = fakeTools([simulator('iPhone 17 Pro', 'UDID-PRO')]);
    claimDevice(pool, 'iPhone 17 Pro', {}, tools, NOW);
    expect(releaseDevice(pool, 'iPhone 17 Pro', tools)?.udid).toBe('UDID-PRO');
    expect(tools.calls.at(-1)).toBe('shutdown UDID-PRO');
    expect(readDeviceLease('iPhone 17 Pro')).toBeUndefined();
  });
});

describe('Android claims', () => {
  it('prints a read-only emulator command on a free port and writes no lease', () => {
    const tools = fakeTools([], [androidDevice('bao_test')]);
    tools.serials = ['emulator-5554'];
    expect(claimDevice(pool, 'bao_test', { trapId: 'aaaa0000' }, tools, NOW)).toEqual({ group: 'android', name: 'bao_test', command: 'emulator -avd bao_test -read-only -port 5556', serial: 'emulator-5556' });
    expect(claimDevice(pool, 'bao_test', { trapId: 'bbbb0000' }, tools, NOW)).toMatchObject({ serial: 'emulator-5556' });
    expect(readDeviceLease('bao_test')).toBeUndefined();
  });
});

describe('release on report', () => {
  it('releases the trap\'s leases on done, failed, paused and needs-decision, not on working', () => {
    const tools = fakeTools([simulator('iPhone 17 Pro', 'UDID-PRO'), simulator('iPhone Air', 'UDID-AIR')]);
    const trap = signedOnTrap('session-a');
    const other = signedOnTrap('session-b');
    claimDevice(pool, 'iPhone 17 Pro', { trapId: trap.trapId }, tools, NOW);
    claimDevice(pool, 'iPhone Air', { trapId: other.trapId }, tools, NOW);

    expect(releaseDevicesOnReport('working', trap.trapId, tools)).toEqual([]);
    expect(releaseDevicesOnReport('blocked', trap.trapId, tools)).toEqual([]);
    expect(readDeviceLease('iPhone 17 Pro')).toBeDefined();
    for (const verb of ['done', 'failed', 'paused', 'needs-decision'] as const) {
      if (!readDeviceLease('iPhone 17 Pro')) claimDevice(pool, 'iPhone 17 Pro', { trapId: trap.trapId }, tools, NOW);
      expect(releaseDevicesOnReport(verb, trap.trapId, tools), verb).toEqual(['iPhone 17 Pro']);
      expect(readDeviceLease('iPhone 17 Pro'), verb).toBeUndefined();
    }
    expect(readDeviceLease('iPhone Air')?.trapId).toBe(other.trapId);
    expect(tools.calls.filter((call) => call === 'shutdown UDID-PRO')).toHaveLength(4);
  });

  it('lobstah report done drops the reporting trap\'s lease', () => {
    const trap = signedOnTrap('session-a');
    const dispatch = 'aaaaaaaa-1111-2222-3333-444444444444';
    enqueue({ id: dispatch, repo: 'web', brief: 'device work' });
    expect(claimBait(trap)?.id).toBe(dispatch);
    createDeviceLease({ device: 'iPhone 17 Pro', trapId: trap.trapId, dispatchId: dispatch, udid: 'UDID-NOT-ON-THIS-MACHINE', leasedAt: new Date().toISOString() });
    const env: NodeJS.ProcessEnv = { ...process.env, LOBSTAH_HOME: home };
    delete env.CLAUDE_CODE_SESSION_ID;
    const result = spawnSync(process.execPath, [cli, 'report', dispatch, 'done', 'finished'], { encoding: 'utf8', env, timeout: 30_000, cwd: home });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('devicesReleased: iPhone 17 Pro');
    expect(readDeviceLease('iPhone 17 Pro')).toBeUndefined();
  });
});

describe('device cull', () => {
  it('selects only old, shut-down devices outside the pool', () => {
    const simulators = [
      simulator('iPhone 17 Pro', 'IN-POOL'),
      simulator('iPhone 17 Pro', 'IN-POOL-OTHER-RUNTIME', { runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-1' }),
      simulator('bright-shore-pr-prep', 'TOO-NEW', { createdAt: NOW - 47 * HOUR_MS }),
      simulator('mossy-buoy', 'BOOTED', { booted: true }),
      simulator('BAS-1854 merge validation', 'STALE'),
      simulator('bao_test', 'ANDROID-NAME-ON-IOS'),
    ];
    const androidDevices = [androidDevice('bao_test'), androidDevice('ume_shell_17', { createdAt: NOW - 2 * HOUR_MS }), androidDevice('old_wear', { booted: true }), androidDevice('pr_683_avd')];
    expect(planDeviceCull(pool, simulators, androidDevices, NOW)).toEqual([
      { group: 'ios', name: 'BAS-1854 merge validation', id: 'STALE', ageHours: 100 },
      { group: 'ios', name: 'bao_test', id: 'ANDROID-NAME-ON-IOS', ageHours: 100 },
      { group: 'android', name: 'pr_683_avd', id: 'pr_683_avd', ageHours: 100 },
    ]);
  });

  it('lists in a dry run and deletes with apply', () => {
    const tools = fakeTools([simulator('mossy-buoy', 'STALE')], [androidDevice('pr_683_avd')]);
    const dryRun = runDeviceCull(pool, false, tools, NOW);
    expect(dryRun).toContain('devices[2]{group,name,id,ageHours}:');
    expect(tools.calls).toEqual([]);
    expect(runDeviceCull(pool, true, tools, NOW)).toContain('devices deleted: 2');
    expect(tools.calls).toEqual(['delete STALE', 'delete avd pr_683_avd']);
  });
});
