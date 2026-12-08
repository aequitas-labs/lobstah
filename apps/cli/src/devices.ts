import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createDeviceLease,
  listDeviceLeases,
  pooledDevice,
  pooledDevices,
  readDeviceLease,
  readTrap,
  removeDeviceLease,
  toonTable,
  type DeviceGroup,
  type DeviceLease,
  type DevicePool,
  type DeviceView,
  type PooledDevice,
  type Verb,
} from '@lobstah/core';

const HOUR_MS = 3_600_000;
export const DEVICE_CULL_MIN_AGE_HOURS = 48;
const FIRST_EMULATOR_PORT = 5554;
const LAST_EMULATOR_PORT = 5682;
const VIEW_CACHE_MS = 60_000;

export interface Simulator {
  udid: string;
  name: string;
  runtime: string;
  available: boolean;
  booted: boolean;
  createdAt: number;
}

export interface AndroidVirtualDevice {
  name: string;
  booted: boolean;
  createdAt: number;
}

export interface DeviceTools {
  simulators(): Simulator[];
  androidVirtualDevices(): AndroidVirtualDevice[];
  emulatorSerials(): string[];
  emulatorCommand(): string;
  eraseSimulator(udid: string): void;
  bootSimulator(udid: string): void;
  shutdownSimulator(udid: string): void;
  deleteSimulator(udid: string): void;
  deleteAndroidVirtualDevice(name: string): void;
}

export interface DeviceHolder {
  trapId?: string;
  dispatchId?: string;
}

export type DeviceClaim =
  | { group: 'ios'; name: string; udid: string }
  | { group: 'android'; name: string; command: string; serial: string };

export interface DeviceCullItem {
  group: DeviceGroup;
  name: string;
  id: string;
  ageHours: number;
}

export class DeviceError extends Error {}

const RELEASING_VERBS: readonly Verb[] = ['done', 'failed', 'paused', 'needs-decision'];

function birthTime(target: string): number {
  try {
    const stat = fs.statSync(target);
    return stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
  } catch {
    return Date.now();
  }
}

function androidSdkRoot(): string {
  return process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? (process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Android/sdk') : path.join(os.homedir(), 'Android/Sdk'));
}

function sdkTool(relativePath: string, bareName: string): string {
  const inSdk = path.join(androidSdkRoot(), relativePath);
  return fs.existsSync(inSdk) ? inSdk : bareName;
}

function androidVirtualDeviceHome(): string {
  if (process.env.ANDROID_AVD_HOME) return process.env.ANDROID_AVD_HOME;
  return path.join(process.env.ANDROID_USER_HOME ?? path.join(os.homedir(), '.android'), 'avd');
}

function runningEmulatorNames(): Set<string> {
  let listing: string;
  try {
    listing = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 10_000 });
  } catch {
    return new Set();
  }
  const names = new Set<string>();
  for (const line of listing.split('\n')) {
    if (!/(?:^|\/)(?:emulator|qemu-system-[^\s/]+)(?:\s|$)/.test(line)) continue;
    const match = /(?:^|\s)(?:-avd\s+|@)([A-Za-z0-9._-]+)/.exec(line);
    if (match) names.add(match[1]!);
  }
  return names;
}

interface SimctlListing {
  devices: Record<string, Array<{ udid: string; name: string; state: string; isAvailable?: boolean; dataPath?: string }>>;
}

const simctl = (args: string[], timeout = 120_000): string => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });

export const systemDeviceTools: DeviceTools = {
  simulators() {
    if (process.platform !== 'darwin') return [];
    let listing: SimctlListing;
    try {
      listing = JSON.parse(simctl(['list', 'devices', '--json'], 30_000)) as SimctlListing;
    } catch {
      return [];
    }
    return Object.entries(listing.devices).flatMap(([runtime, devices]) =>
      devices.map((device) => ({
        udid: device.udid,
        name: device.name,
        runtime,
        available: device.isAvailable !== false,
        booted: device.state === 'Booted',
        createdAt: birthTime(device.dataPath ? path.dirname(device.dataPath) : path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', device.udid)),
      })),
    );
  },
  androidVirtualDevices() {
    const home = androidVirtualDeviceHome();
    let files: string[];
    try {
      files = fs.readdirSync(home).filter((file) => file.endsWith('.ini'));
    } catch {
      return [];
    }
    const running = runningEmulatorNames();
    return files.map((file) => {
      const name = file.slice(0, -'.ini'.length);
      let devicePath = path.join(home, `${name}.avd`);
      try {
        const declared = /^path=(.+)$/m.exec(fs.readFileSync(path.join(home, file), 'utf8'))?.[1]?.trim();
        if (declared) devicePath = declared;
      } catch {}
      return { name, booted: running.has(name), createdAt: birthTime(fs.existsSync(devicePath) ? devicePath : path.join(home, file)) };
    });
  },
  emulatorSerials() {
    try {
      return execFileSync(sdkTool('platform-tools/adb', 'adb'), ['devices'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n')
        .map((line) => line.split('\t')[0]!.trim())
        .filter((serial) => serial.startsWith('emulator-'));
    } catch {
      return [];
    }
  },
  emulatorCommand() {
    return sdkTool('emulator/emulator', 'emulator');
  },
  eraseSimulator(udid) {
    simctl(['erase', udid]);
  },
  bootSimulator(udid) {
    simctl(['boot', udid]);
  },
  shutdownSimulator(udid) {
    simctl(['shutdown', udid], 60_000);
  },
  deleteSimulator(udid) {
    simctl(['delete', udid]);
  },
  deleteAndroidVirtualDevice(name) {
    execFileSync(sdkTool('cmdline-tools/latest/bin/avdmanager', 'avdmanager'), ['delete', 'avd', '-n', name], { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  },
};

export function poolSimulator(simulators: readonly Simulator[], name: string): Simulator | undefined {
  return simulators
    .filter((simulator) => simulator.name === name)
    .sort((a, b) => Number(b.available) - Number(a.available) || Number(b.booted) - Number(a.booted) || b.runtime.localeCompare(a.runtime, undefined, { numeric: true }))[0];
}

function trapLabel(trapId: string | undefined): string | undefined {
  if (!trapId) return undefined;
  return readTrap(trapId)?.name ?? `wt:${trapId}`;
}

export function deviceViews(pool: DevicePool, tools: DeviceTools = systemDeviceTools): DeviceView[] {
  const devices = pooledDevices(pool);
  const simulators = devices.some((device) => device.group === 'ios') ? tools.simulators() : [];
  const androidVirtualDevices = devices.some((device) => device.group === 'android') ? tools.androidVirtualDevices() : [];
  return devices.map((device) => {
    const lease = device.group === 'ios' ? readDeviceLease(device.name) : undefined;
    const simulator = device.group === 'ios' ? poolSimulator(simulators, device.name) : undefined;
    const androidVirtualDevice = device.group === 'android' ? androidVirtualDevices.find((avd) => avd.name === device.name) : undefined;
    return {
      ...device,
      present: !!(simulator ?? androidVirtualDevice),
      booted: !!(simulator?.booted ?? androidVirtualDevice?.booted),
      ...(lease ? { lease: { trap: trapLabel(lease.trapId), dispatch: lease.dispatchId, since: lease.leasedAt } } : {}),
    };
  });
}

let cachedViews: { at: number; views: DeviceView[] } | undefined;

export function cachedDeviceViews(pool: DevicePool, now = Date.now()): DeviceView[] {
  if (pooledDevices(pool).length === 0) return [];
  if (!cachedViews || now - cachedViews.at > VIEW_CACHE_MS) cachedViews = { at: now, views: deviceViews(pool) };
  const leases = new Map(listDeviceLeases().map((lease) => [lease.device, lease]));
  return cachedViews.views.map((view) => {
    const lease = leases.get(view.name);
    return { name: view.name, group: view.group, description: view.description, present: view.present, booted: view.booted, ...(lease ? { lease: { trap: trapLabel(lease.trapId), dispatch: lease.dispatchId, since: lease.leasedAt } } : {}) };
  });
}

export function deviceStateText(view: DeviceView): string {
  const held = view.lease ? `leased by ${view.lease.trap ?? 'a person'}${view.lease.dispatch ? ` for ${view.lease.dispatch.slice(0, 8)}` : ''}` : 'free';
  return view.booted ? `${held}, booted` : held;
}

export function formatDeviceList(views: readonly DeviceView[]): string {
  return toonTable(
    'devices',
    views.map((view) => ({ name: view.name, group: view.group, description: view.description, state: deviceStateText(view), onMachine: view.present ? 'yes' : 'missing' })),
    ['name', 'group', 'description', 'state', 'onMachine'],
  );
}

function requirePooled(pool: DevicePool, name: string): PooledDevice {
  const device = pooledDevice(pool, name);
  if (!device) {
    const names = pooledDevices(pool).map((entry) => entry.name);
    throw new DeviceError(names.length ? `"${name}" is not in the device pool. Pick one of: ${names.join(', ')}` : 'the device pool is empty; add [devices.ios] or [devices.android] to the lobstah config');
  }
  return device;
}

function heldByOther(lease: DeviceLease, holder: DeviceHolder): boolean {
  if (lease.trapId && lease.trapId === holder.trapId) return false;
  if (lease.trapId && !readTrap(lease.trapId)) return false;
  return true;
}

function leaseHolderText(lease: DeviceLease): string {
  return `${trapLabel(lease.trapId) ?? 'a person'}${lease.dispatchId ? ` for dispatch ${lease.dispatchId}` : ''}`;
}

function claimSimulator(device: PooledDevice, holder: DeviceHolder, tools: DeviceTools, now: number): DeviceClaim {
  const simulator = poolSimulator(tools.simulators(), device.name);
  if (!simulator) throw new DeviceError(`no simulator named "${device.name}" on this machine`);
  const lease: DeviceLease = { device: device.name, udid: simulator.udid, leasedAt: new Date(now).toISOString(), ...(holder.trapId ? { trapId: holder.trapId } : {}), ...(holder.dispatchId ? { dispatchId: holder.dispatchId } : {}) };
  if (!createDeviceLease(lease)) {
    const existing = readDeviceLease(device.name);
    if (existing && heldByOther(existing, holder)) throw new DeviceError(`${device.name} is leased by ${leaseHolderText(existing)}. Pick another device from lobstah device ls.`);
    removeDeviceLease(device.name);
    if (!createDeviceLease(lease)) throw new DeviceError(`${device.name} was just leased by another trap. Pick another device from lobstah device ls.`);
  }
  try {
    if (simulator.booted) tools.shutdownSimulator(simulator.udid);
    tools.eraseSimulator(simulator.udid);
    tools.bootSimulator(simulator.udid);
  } catch (error) {
    removeDeviceLease(device.name);
    throw error;
  }
  return { group: 'ios', name: device.name, udid: simulator.udid };
}

function claimEmulator(device: PooledDevice, tools: DeviceTools): DeviceClaim {
  if (!tools.androidVirtualDevices().some((avd) => avd.name === device.name)) throw new DeviceError(`no Android virtual device named "${device.name}" on this machine`);
  const taken = new Set(tools.emulatorSerials());
  let port = FIRST_EMULATOR_PORT;
  while (taken.has(`emulator-${port}`) && port < LAST_EMULATOR_PORT) port += 2;
  return { group: 'android', name: device.name, command: `${tools.emulatorCommand()} -avd ${device.name} -read-only -port ${port}`, serial: `emulator-${port}` };
}

export function claimDevice(pool: DevicePool, name: string, holder: DeviceHolder, tools: DeviceTools = systemDeviceTools, now = Date.now()): DeviceClaim {
  const device = requirePooled(pool, name);
  return device.group === 'ios' ? claimSimulator(device, holder, tools, now) : claimEmulator(device, tools);
}

function shutDownLeased(lease: DeviceLease, tools: DeviceTools): void {
  const booted = tools.simulators().find((simulator) => simulator.udid === lease.udid)?.booted ?? false;
  if (booted) tools.shutdownSimulator(lease.udid);
}

export function releaseDevice(pool: DevicePool, name: string, tools: DeviceTools = systemDeviceTools): DeviceLease | undefined {
  const device = requirePooled(pool, name);
  if (device.group === 'android') throw new DeviceError(`${name} is an Android device; Android claims are not leased. Stop your emulator with adb -s <serial> emu kill.`);
  const lease = readDeviceLease(name);
  if (!lease) return undefined;
  shutDownLeased(lease, tools);
  removeDeviceLease(name);
  return lease;
}

export function releaseTrapDevices(trapId: string, tools: DeviceTools = systemDeviceTools): string[] {
  const released: string[] = [];
  for (const lease of listDeviceLeases().filter((entry) => entry.trapId === trapId)) {
    try {
      shutDownLeased(lease, tools);
    } catch {}
    removeDeviceLease(lease.device);
    released.push(lease.device);
  }
  return released;
}

export function releaseDevicesOnReport(verb: Verb, trapId: string | undefined, tools: DeviceTools = systemDeviceTools): string[] {
  if (!trapId || !RELEASING_VERBS.includes(verb)) return [];
  return releaseTrapDevices(trapId, tools);
}

export function planDeviceCull(pool: DevicePool, simulators: readonly Simulator[], androidVirtualDevices: readonly AndroidVirtualDevice[], now = Date.now()): DeviceCullItem[] {
  const ageHours = (createdAt: number) => Math.floor((now - createdAt) / HOUR_MS);
  const cullable = (name: string, group: DeviceGroup, booted: boolean, createdAt: number) =>
    !(name in pool[group]) && !booted && ageHours(createdAt) >= DEVICE_CULL_MIN_AGE_HOURS;
  return [
    ...simulators.filter((simulator) => cullable(simulator.name, 'ios', simulator.booted, simulator.createdAt)).map((simulator) => ({ group: 'ios' as const, name: simulator.name, id: simulator.udid, ageHours: ageHours(simulator.createdAt) })),
    ...androidVirtualDevices.filter((avd) => cullable(avd.name, 'android', avd.booted, avd.createdAt)).map((avd) => ({ group: 'android' as const, name: avd.name, id: avd.name, ageHours: ageHours(avd.createdAt) })),
  ];
}

export function runDeviceCull(pool: DevicePool, apply: boolean, tools: DeviceTools = systemDeviceTools, now = Date.now()): string {
  const plan = planDeviceCull(pool, tools.simulators(), tools.androidVirtualDevices(), now);
  const lines = [toonTable('devices', plan.map((item) => ({ group: item.group, name: item.name, id: item.id, ageHours: item.ageHours })), ['group', 'name', 'id', 'ageHours'])];
  if (!apply) return lines.join('\n');
  const failed: string[] = [];
  for (const item of plan) {
    try {
      if (item.group === 'ios') tools.deleteSimulator(item.id);
      else tools.deleteAndroidVirtualDevice(item.id);
    } catch (error) {
      failed.push(`${item.name} (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`);
    }
  }
  lines.push(`devices deleted: ${plan.length - failed.length}` + (failed.length ? `; failed: ${failed.join(', ')}` : ''));
  return lines.join('\n');
}
