import fs from 'node:fs';
import path from 'node:path';
import { lobstahHome } from './paths.js';

export const DEVICE_GROUPS = ['ios', 'android'] as const;
export type DeviceGroup = (typeof DEVICE_GROUPS)[number];

export type DeviceDescriptions = Record<string, string>;
export type DevicePool = Record<DeviceGroup, DeviceDescriptions>;

export interface PooledDevice {
  name: string;
  group: DeviceGroup;
  description: string;
}

export interface DeviceLease {
  device: string;
  trapId?: string;
  dispatchId?: string;
  udid: string;
  leasedAt: string;
}

export interface DeviceView extends PooledDevice {
  present: boolean;
  booted: boolean;
  lease?: { trap?: string; dispatch?: string; since: string };
}

export function parseDevicePool(raw: unknown): DevicePool {
  const pool: DevicePool = { ios: {}, android: {} };
  if (raw === undefined) return pool;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('[devices] must be a table');
  for (const [group, entries] of Object.entries(raw as Record<string, unknown>)) {
    if (!(DEVICE_GROUPS as readonly string[]).includes(group)) throw new Error(`[devices.${group}] is not a device group; use [devices.ios] or [devices.android]`);
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error(`[devices.${group}] must be a table of device name = "description"`);
    for (const [name, description] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof description !== 'string') throw new Error(`[devices.${group}]."${name}" must be a description string`);
      pool[group as DeviceGroup][name] = description;
    }
  }
  return pool;
}

export function pooledDevices(pool: DevicePool): PooledDevice[] {
  return DEVICE_GROUPS.flatMap((group) => Object.entries(pool[group]).map(([name, description]) => ({ name, group, description })));
}

export function pooledDevice(pool: DevicePool, name: string): PooledDevice | undefined {
  return pooledDevices(pool).find((device) => device.name === name);
}

export function devicesDir(): string {
  return path.join(lobstahHome(), 'devices');
}

function deviceLeaseFile(device: string): string {
  return path.join(devicesDir(), `${encodeURIComponent(device)}.lease`);
}

export function readDeviceLease(device: string): DeviceLease | undefined {
  try {
    return JSON.parse(fs.readFileSync(deviceLeaseFile(device), 'utf8')) as DeviceLease;
  } catch {
    return undefined;
  }
}

export function listDeviceLeases(): DeviceLease[] {
  let files: string[];
  try {
    files = fs.readdirSync(devicesDir()).filter((file) => file.endsWith('.lease'));
  } catch {
    return [];
  }
  return files.map((file) => readDeviceLease(decodeURIComponent(file.slice(0, -'.lease'.length)))).filter((lease): lease is DeviceLease => !!lease);
}

export function createDeviceLease(lease: DeviceLease): boolean {
  fs.mkdirSync(devicesDir(), { recursive: true });
  try {
    fs.writeFileSync(deviceLeaseFile(lease.device), JSON.stringify(lease), { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

export function removeDeviceLease(device: string): void {
  fs.rmSync(deviceLeaseFile(device), { force: true });
}
