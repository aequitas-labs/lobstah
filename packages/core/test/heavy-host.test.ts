import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cpuBusyPercent, heavyAdmissionAllowed, heavyHostView, hostCpuTicks, memoryPressure, readHeavyAdmission, sampleHeavyHost } from '../src/heavy-host.js';
import type { HeavyAdmissionState, MemoryPressure } from '../src/heavy-host.js';
import { checkHeavyLine, heavyHistory, joinHeavyLine, releaseHeavyTicket } from '../src/heavy.js';
import { DEFAULT_HEAVY, loadConfig } from '../src/config.js';
import { primeHeavyHost } from '../../../test/heavy-host.js';
import { removeTempDir } from '../../../test/temp-dir.js';

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), execFileSync: vi.fn() }));

const now = Date.parse('2026-12-08T19:00:00Z');
const state = (busy = 20, pressure: MemoryPressure = 'normal', lastAdmissionAt?: number): HeavyAdmissionState => ({
  samples: [
    { at: now - 30_000, idleMs: 0, totalMs: 0, memoryPressure: 'normal' },
    { at: now, idleMs: 100 - busy, totalMs: 100, memoryPressure: pressure },
  ],
  ...(lastAdmissionAt === undefined ? {} : { lastAdmissionAt }),
});
let home: string;
const prior = process.env.LOBSTAH_HOME;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-heavy-host-'));
  process.env.LOBSTAH_HOME = home;
  vi.mocked(execFileSync).mockReturnValue('1');
});
afterEach(() => {
  vi.restoreAllMocks();
  if (prior === undefined) delete process.env.LOBSTAH_HOME;
  else process.env.LOBSTAH_HOME = prior;
  removeTempDir(home);
});

describe('host CPU admission', () => {
  it('measures busy ticks across every core, excluding idle ticks', () => {
    vi.spyOn(os, 'cpus').mockReturnValue([
      { model: '', speed: 0, times: { user: 100, nice: 0, sys: 0, irq: 0, idle: 0 } },
      { model: '', speed: 0, times: { user: 0, nice: 0, sys: 0, irq: 0, idle: 100 } },
    ]);
    expect(hostCpuTicks()).toEqual({ idleMs: 100, totalMs: 200 });
    expect(cpuBusyPercent({ idleMs: 0, totalMs: 0 }, hostCpuTicks())).toBe(50);
    expect(cpuBusyPercent(hostCpuTicks(), hostCpuTicks())).toBeUndefined();
    expect(cpuBusyPercent(hostCpuTicks(), { idleMs: 0, totalMs: 0 })).toBeUndefined();
  });

  it('needs thirty seconds of ticks, no known memory pressure, and CPU strictly below the threshold', () => {
    expect(heavyAdmissionAllowed({ samples: [] }, now, 0, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed({ samples: [state().samples[1]!] }, now, 0, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed(state(69), now, 0, DEFAULT_HEAVY)).toBe(true);
    expect(heavyAdmissionAllowed(state(70), now, 0, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed(state(95), now, 0, DEFAULT_HEAVY)).toBe(false);
    for (const pressure of ['warning', 'critical'] as const) {
      expect(heavyAdmissionAllowed(state(0, pressure), now, 0, DEFAULT_HEAVY)).toBe(false);
    }
    expect(heavyAdmissionAllowed(state(), now + 30_001, 0, DEFAULT_HEAVY)).toBe(false);
  });

  it('admits unknown memory while keeping CPU, spacing, and the running cap', () => {
    expect(heavyAdmissionAllowed(state(20, 'unknown'), now, 7, DEFAULT_HEAVY)).toBe(true);
    expect(heavyAdmissionAllowed(state(20, 'unknown'), now, 8, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed(state(90, 'unknown'), now, 0, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed(state(20, 'unknown', now - 1), now, 0, DEFAULT_HEAVY)).toBe(false);
  });

  it('starts a queued job when the shared sample has unknown memory', () => {
    primeHeavyHost(home, now);
    const file = path.join(home, 'heavy', 'host.json');
    const admission = readHeavyAdmission();
    admission.samples.at(-1)!.memoryPressure = 'unknown';
    fs.writeFileSync(file, JSON.stringify(admission));
    const ticket = joinHeavyLine({ pid: process.pid, command: 'pnpm test' }, now);
    expect(checkHeavyLine(ticket.seq, now).kind).toBe('run');
  });

  it('calls the macOS memory tool by absolute path and logs failures once per change', () => {
    const execute = vi.mocked(execFileSync);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    execute.mockImplementation(() => { throw new Error('spawn /usr/sbin/sysctl ENOENT'); });
    expect(memoryPressure('darwin')).toBe('unknown');
    expect(memoryPressure('darwin')).toBe('unknown');
    expect(execute).toHaveBeenCalledWith('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], expect.objectContaining({ timeout: 1000 }));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain('ENOENT');
    execute.mockReturnValue('unrecognized');
    expect(memoryPressure('darwin')).toBe('unknown');
    expect(log).toHaveBeenCalledTimes(2);
    execute.mockReturnValue('1');
    expect(memoryPressure('darwin')).toBe('normal');
    expect(log).toHaveBeenLastCalledWith('heavy-memory: probe recovered');
  });

  it('spaces admissions thirty seconds apart and enforces the running cap', () => {
    expect(heavyAdmissionAllowed(state(20, 'normal', now - 29_999), now, 0, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed(state(20, 'normal', now - 30_000), now, 7, DEFAULT_HEAVY)).toBe(true);
    expect(heavyAdmissionAllowed(state(), now, 8, DEFAULT_HEAVY)).toBe(false);
    expect(heavyAdmissionAllowed(state(), now, 2, { cpuBusyPercent: 10, maxRunning: 3 })).toBe(false);
    expect(heavyAdmissionAllowed(state(), now, 2, { cpuBusyPercent: 50, maxRunning: 3 })).toBe(true);
  });

  it('interpolates a thirty-second window between samples', () => {
    const samples = [
      { at: now - 40_000, idleMs: 0, totalMs: 0, memoryPressure: 'normal' as const },
      { at: now - 20_000, idleMs: 200, totalMs: 200, memoryPressure: 'normal' as const },
      { at: now, idleMs: 200, totalMs: 400, memoryPressure: 'normal' as const },
    ];
    expect(heavyHostView({ samples }, now).cpuBusyPercent).toBeCloseTo(100 * 200 / 300);
  });

  it('keeps the window when another process sampled while this caller waited for the line', () => {
    primeHeavyHost(home, now);
    const nowBeforeTheLock = now - 5000;
    const primed = readHeavyAdmission();
    expect(sampleHeavyHost(nowBeforeTheLock)).toEqual(primed);
    expect(heavyHostView(primed, nowBeforeTheLock)).toEqual({ cpuBusyPercent: 20, memoryPressure: 'normal' });
    const ticket = joinHeavyLine({ pid: process.pid, command: 'pnpm test' }, nowBeforeTheLock);
    expect(checkHeavyLine(ticket.seq, nowBeforeTheLock).kind).toBe('run');
  });

  it('starts the window over when the clock moved back by more than the window', () => {
    primeHeavyHost(home, now);
    const clockMovedBack = now - 30_001;
    expect(sampleHeavyHost(clockMovedBack).samples).toHaveLength(1);
    expect(heavyAdmissionAllowed(readHeavyAdmission(), clockMovedBack, 0, DEFAULT_HEAVY)).toBe(false);
  });

  it('blocks Linux memory reclaim pressure and low available memory', () => {
    const read = fs.readFileSync;
    let available = 2000;
    let pressure = 'some avg10=0.00\nfull avg10=0.00\n';
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (file === '/proc/meminfo') return `MemTotal: 10000 kB\nMemAvailable: ${available} kB\n`;
      if (file === '/proc/pressure/memory') return pressure;
      return Reflect.apply(read, fs, [file, ...args]);
    }) as typeof fs.readFileSync);
    expect(memoryPressure('linux')).toBe('normal');
    pressure = 'some avg10=0.10\nfull avg10=0.01\n';
    expect(memoryPressure('linux')).toBe('warning');
    pressure = 'some avg10=10.00\nfull avg10=0.00\n';
    expect(memoryPressure('linux')).toBe('warning');
    pressure = 'some avg10=0.00\nfull avg10=0.00\n';
    available = 999;
    expect(memoryPressure('linux')).toBe('warning');
    available = 499;
    expect(memoryPressure('linux')).toBe('critical');
  });

  it('gates Windows work using CPU ticks and the free-memory fallback', () => {
    let userMs = 0, idleMs = 0, freeBytes = 200;
    vi.spyOn(os, 'cpus').mockImplementation(() => Array.from({ length: 2 }, () => ({
      model: 'Windows CPU', speed: 0, times: { user: userMs, nice: 0, sys: 0, irq: 0, idle: idleMs },
    })));
    vi.spyOn(os, 'freemem').mockImplementation(() => freeBytes);
    vi.spyOn(os, 'totalmem').mockReturnValue(1000);
    const before = hostCpuTicks();
    const windowsState = (): HeavyAdmissionState => ({ samples: [
      { ...before, at: now - 30_000, memoryPressure: 'normal' },
      { ...hostCpuTicks(), at: now, memoryPressure: memoryPressure('win32') },
    ] });
    userMs = 100;
    idleMs = 400;
    expect(heavyHostView(windowsState(), now)).toEqual({ cpuBusyPercent: 20, memoryPressure: 'normal' });
    expect(heavyAdmissionAllowed(windowsState(), now, 0, DEFAULT_HEAVY)).toBe(true);
    freeBytes = 99;
    expect(memoryPressure('win32')).toBe('warning');
    expect(heavyAdmissionAllowed(windowsState(), now, 0, DEFAULT_HEAVY)).toBe(false);
    freeBytes = 49;
    expect(memoryPressure('win32')).toBe('critical');
    expect(heavyAdmissionAllowed(windowsState(), now, 0, DEFAULT_HEAVY)).toBe(false);
    freeBytes = 200;
    userMs = 400;
    idleMs = 100;
    expect(heavyAdmissionAllowed(windowsState(), now, 0, DEFAULT_HEAVY)).toBe(false);
  });

  it('persists the shared admission clock even when the preceding command has finished', () => {
    primeHeavyHost(home, now);
    const a = joinHeavyLine({ pid: process.pid, command: 'first' }, now);
    const b = joinHeavyLine({ pid: process.pid, command: 'second' }, now);
    expect(checkHeavyLine(b.seq, now)).toMatchObject({ kind: 'wait', position: 2 });
    expect(checkHeavyLine(a.seq, now).kind).toBe('run');
    expect(readHeavyAdmission().lastAdmissionAt).toBe(now);
    releaseHeavyTicket(a.seq, 0, now + 100);
    expect(checkHeavyLine(b.seq, now + 100).kind).toBe('wait');
    primeHeavyHost(home, now + 30_000, now);
    expect(checkHeavyLine(b.seq, now + 30_000).kind).toBe('run');
  });

  it('reuses samples within a second, and discards pre-sleep or pre-reboot ticks', () => {
    primeHeavyHost(home, now);
    expect(sampleHeavyHost(now + 500).samples).toHaveLength(2);
    const fresh = sampleHeavyHost(now + 60_000);
    expect(fresh.samples).toHaveLength(1);
    expect(heavyHostView(fresh, now + 60_000).cpuBusyPercent).toBeUndefined();
    expect(sampleHeavyHost(now).samples).toHaveLength(1);
  });

  it('validates the CPU threshold and safety cap', () => {
    expect(loadConfig().heavy).toMatchObject({ cpuBusyPercent: 70, maxRunning: 8 });
    for (const config of ['cpuBusyPercent = 0', 'cpuBusyPercent = 101', 'cpuBusyPercent = "high"', 'maxRunning = 0', 'maxRunning = 1.5']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[heavy]\n${config}\n`);
      expect(() => loadConfig()).toThrow();
    }
  });

  it('excludes removed global and per-repo slot fields from the effective config', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[heavy]\nslots = 0\nmaxRunning = 4\nworkers = 3\n[heavy.repos.r]\nslots = 0\n');
    const heavy = loadConfig().heavy;
    expect(heavy).not.toHaveProperty('slots');
    expect(heavy.repos.r).not.toHaveProperty('slots');
    expect(heavy).toMatchObject({ maxRunning: 4, workers: 3 });
    primeHeavyHost(home, now);
    const ticket = joinHeavyLine({ pid: process.pid, command: 'pnpm test', repo: 'r' }, now);
    expect(checkHeavyLine(ticket.seq, now).kind).toBe('run');
  });
});

describe('heavy history', () => {
  let hostTicks: { busy: number; idle: number };
  beforeEach(() => {
    hostTicks = { busy: 1000, idle: 1000 };
    vi.spyOn(os, 'cpus').mockImplementation(() => [
      { model: '', speed: 0, times: { user: hostTicks.busy, nice: 0, sys: 0, irq: 0, idle: hostTicks.idle } },
    ]);
  });

  it('records wait, duration, exit and host CPU, and retains thirty days instead of a byte limit', () => {
    primeHeavyHost(home, now);
    const ticket = joinHeavyLine({ pid: process.pid, command: 'pnpm test', repo: 'r' }, now - 5000);
    primeHeavyHost(home, now);
    expect(checkHeavyLine(ticket.seq, now).kind).toBe('run');
    hostTicks = { busy: 1300, idle: 1100 };
    const file = path.join(home, 'heavy', 'history.jsonl');
    const old = { command: 'old', joinedAt: '2026-10-01T00:00:00Z', endedAt: '2026-10-01T00:00:01Z' };
    const retained = { command: 'retained'.repeat(150_000), joinedAt: new Date(now - 86_400_000).toISOString(), endedAt: new Date(now - 86_400_000).toISOString() };
    fs.writeFileSync(file, `${JSON.stringify(old)}\ninvalid\n${JSON.stringify(retained)}\n`);
    releaseHeavyTicket(ticket.seq, 4, now + 2000);
    const history = heavyHistory(now + 2000);
    expect(history).toHaveLength(2);
    expect(history[0]!.command).toBe(retained.command);
    expect(history[1]).toMatchObject({ command: 'pnpm test', waitMs: 5000, durationMs: 2000, exit: 4 });
    expect(history[1]!.hostCpuBusyPercent).toBe(75);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('"command":"old"');
  });

  it('records no host CPU when the host ticks did not advance during the run', () => {
    primeHeavyHost(home, now);
    const ticket = joinHeavyLine({ pid: process.pid, command: 'pnpm test', repo: 'r' }, now);
    expect(checkHeavyLine(ticket.seq, now).kind).toBe('run');
    releaseHeavyTicket(ticket.seq, 0, now + 10);
    const [run] = heavyHistory(now + 10);
    expect(run).toMatchObject({ command: 'pnpm test', exit: 0 });
    expect(run).not.toHaveProperty('hostCpuBusyPercent');
  });
});
