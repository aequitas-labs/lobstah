import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import { systemToolPaths } from './system-tools.js';
import { recordSystemProbe, systemProbeError } from './system-probes.js';

export type MemoryPressure = 'normal' | 'warning' | 'critical' | 'unknown';

export interface HostCpuTicks {
  idleMs: number;
  totalMs: number;
}

export interface HeavyHostSample extends HostCpuTicks {
  at: number;
  memoryPressure: MemoryPressure;
}

export interface HeavyAdmissionState {
  samples: HeavyHostSample[];
  lastAdmissionAt?: number;
}

export interface HeavyHostView {
  cpuBusyPercent?: number;
  memoryPressure: MemoryPressure;
}

export const HEAVY_CPU_WINDOW_MS = 30_000;
const SAMPLE_INTERVAL_MS = 1000;
const hostFile = (): string => path.join(lobstahHome(), 'heavy', 'host.json');

export function hostCpuTicks(): HostCpuTicks {
  return os.cpus().reduce((sum, cpu) => ({
    idleMs: sum.idleMs + cpu.times.idle,
    totalMs: sum.totalMs + Object.values(cpu.times).reduce((total, value) => total + value, 0),
  }), { idleMs: 0, totalMs: 0 });
}

export function cpuBusyPercent(before: HostCpuTicks, after: HostCpuTicks): number | undefined {
  const total = after.totalMs - before.totalMs;
  const idle = after.idleMs - before.idleMs;
  if (total <= 0 || idle < 0 || idle > total) return undefined;
  return 100 * (total - idle) / total;
}

export function memoryPressure(platform: NodeJS.Platform = process.platform): MemoryPressure {
  try {
    const pressure = probeMemoryPressure(platform);
    recordSystemProbe('heavy-memory');
    return pressure;
  } catch (error) {
    recordSystemProbe('heavy-memory', `${systemProbeError(error)}; heavy jobs keep the normal running cap`);
    return 'unknown';
  }
}

function probeMemoryPressure(platform: NodeJS.Platform): MemoryPressure {
  if (platform === 'darwin') {
    const level = execFileSync(systemToolPaths(platform).sysctl, ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (level === '1') return 'normal';
    if (level === '2') return 'warning';
    if (level === '4') return 'critical';
    throw new Error(`Memory probe returned an unrecognized pressure level: ${JSON.stringify(level)}`);
  }
  if (platform === 'linux') {
    const info = fs.readFileSync('/proc/meminfo', 'utf8');
    const available = Number(/^MemAvailable:\s+(\d+)/m.exec(info)?.[1]);
    const total = Number(/^MemTotal:\s+(\d+)/m.exec(info)?.[1]);
    if (!(total > 0) || !Number.isFinite(available)) throw new Error('/proc/meminfo is missing usable MemTotal or MemAvailable');
    if (available / total < 0.05) return 'critical';
    if (available / total < 0.1) return 'warning';
    try {
      const pressure = fs.readFileSync('/proc/pressure/memory', 'utf8');
      const full = Number(/^full avg10=([\d.]+)/m.exec(pressure)?.[1]);
      const some = Number(/^some avg10=([\d.]+)/m.exec(pressure)?.[1]);
      if (full > 0 || some >= 10) return 'warning';
    } catch {
    }
    return 'normal';
  }
  const free = os.freemem() / os.totalmem();
  return free >= 0.1 ? 'normal' : free >= 0.05 ? 'warning' : 'critical';
}

export function readHeavyAdmission(): HeavyAdmissionState {
  try {
    const state = JSON.parse(fs.readFileSync(hostFile(), 'utf8')) as HeavyAdmissionState;
    if (!Array.isArray(state.samples)) return { samples: [] };
    return { ...state, samples: state.samples.filter(sample => [sample.at, sample.idleMs, sample.totalMs].every(Number.isFinite)) };
  } catch {
    return { samples: [] };
  }
}

export function writeHeavyAdmission(state: HeavyAdmissionState): void {
  const file = hostFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = uniqueTempPath(file);
  fs.writeFileSync(temp, JSON.stringify(state));
  atomicRenameSync(temp, file);
}

function takenWhileCallerWaited(sample: { at: number }, now: number): boolean {
  return sample.at > now && sample.at - now <= HEAVY_CPU_WINDOW_MS;
}

export function sampleHeavyHost(now: number): HeavyAdmissionState {
  const state = readHeavyAdmission();
  const last = state.samples.at(-1);
  if (last && takenWhileCallerWaited(last, now)) return state;
  if (last && now >= last.at && now - last.at < SAMPLE_INTERVAL_MS) return state;
  const ticks = hostCpuTicks();
  const reset = last && (now < last.at || ticks.totalMs < last.totalMs || now - last.at > HEAVY_CPU_WINDOW_MS);
  const samples = reset ? [] : state.samples;
  const baseline = samples.map(sample => sample.at <= now - HEAVY_CPU_WINDOW_MS).lastIndexOf(true);
  const recent = baseline >= 0 ? samples.slice(baseline) : samples;
  const next = { ...state, samples: [...recent, { ...ticks, at: now, memoryPressure: memoryPressure() }] };
  writeHeavyAdmission(next);
  return next;
}

export function heavyHostView(state: HeavyAdmissionState, now: number): HeavyHostView {
  const latest = state.samples.at(-1);
  if (!latest || Math.abs(now - latest.at) > HEAVY_CPU_WINDOW_MS) return { memoryPressure: 'unknown' };
  const cutoff = latest.at - HEAVY_CPU_WINDOW_MS;
  const index = state.samples.map(sample => sample.at <= cutoff).lastIndexOf(true);
  const baseline = state.samples[index];
  const next = state.samples[index + 1];
  if (!baseline || !next) return { memoryPressure: latest.memoryPressure };
  const fraction = (cutoff - baseline.at) / (next.at - baseline.at);
  const ticks = {
    idleMs: baseline.idleMs + fraction * (next.idleMs - baseline.idleMs),
    totalMs: baseline.totalMs + fraction * (next.totalMs - baseline.totalMs),
  };
  return { memoryPressure: latest.memoryPressure, cpuBusyPercent: cpuBusyPercent(ticks, latest) };
}

export function heavyAdmissionAllowed(state: HeavyAdmissionState, now: number, running: number, limit: { cpuBusyPercent: number; maxRunning: number }): boolean {
  const host = heavyHostView(state, now);
  return host.cpuBusyPercent !== undefined && host.cpuBusyPercent < limit.cpuBusyPercent && (host.memoryPressure === 'normal' || host.memoryPressure === 'unknown') &&
    running < limit.maxRunning && (state.lastAdmissionAt === undefined || now - state.lastAdmissionAt >= HEAVY_CPU_WINDOW_MS);
}
