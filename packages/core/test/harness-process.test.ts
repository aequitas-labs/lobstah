import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

import { captureHarnessProcess, captureLaunchedHarness, harnessAncestorPid } from '../src/harness-process.js';

const startedAt = '2026-12-11T05:00:00.000Z';
const windows = process.platform === 'win32';

function processRows(rows: Array<[number, number, string]>): void {
  vi.mocked(execFileSync).mockImplementation((_file, args) => {
    const argv = args as string[];
    const table = windows ? !argv.at(-1)!.includes('-Filter') : argv.includes('-A');
    if (!table) return windows ? startedAt : `S ${startedAt}\n`;
    return rows.map(([pid, parent, name]) => windows ? `${pid} ${parent} ${startedAt} ${name}\n` : `${pid} ${parent} ${name}\n`).join('');
  });
}

const harnessName = (harness: string): string => windows ? `${harness}.exe` : `/bin/${harness}`;

beforeEach(() => vi.stubEnv('LOBSTAH_TEST_RUNNER_PID', ''));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.each(['claude', 'codex'])('captures a %s ancestor through a shell without a session environment variable', (harness) => {
  processRows([[process.ppid, 120, 'sh'], [120, 1, harnessName(harness)]]);
  expect(captureHarnessProcess(harness)).toEqual({ pid: 120, startedAt });
});

it('never climbs past the test runner to the harness that started it', () => {
  processRows([[process.ppid, 120, 'sh'], [120, 130, 'node'], [130, 1, harnessName('claude')]]);
  vi.stubEnv('LOBSTAH_TEST_RUNNER_PID', '120');
  expect(captureHarnessProcess('claude')).toBeUndefined();
  expect(harnessAncestorPid()).toBeUndefined();
});

it('does not record a different harness ancestor for an explicit sign-on', () => {
  processRows([[process.ppid, 120, 'sh'], [120, 1, harnessName('codex')]]);
  expect(captureHarnessProcess('claude')).toBeUndefined();
});

it.each(['claude', 'codex'])('finds the launched %s process below its recorded shell', (harness) => {
  processRows([[120, 1, 'zsh'], [121, 120, 'sh'], [122, 121, harnessName(harness)], [123, 1, harnessName(harness)]]);
  expect(captureLaunchedHarness({ pid: 120, startedAt })).toEqual({ pid: 122, startedAt });
});

it('does not follow descendants after the launcher pid is reused', () => {
  processRows([]);
  expect(captureLaunchedHarness({ pid: 120, startedAt: 'an older process' })).toBeUndefined();
  expect(execFileSync).toHaveBeenCalledTimes(1);
});
