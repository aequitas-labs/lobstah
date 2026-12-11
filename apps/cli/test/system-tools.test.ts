import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { codexThreadHolders, codexThreadLockFile, systemToolPaths } from '@lobstah/core';
import { otherProcessWorkingDirectories } from '@lobstah/worktree';
import { codexThreadOf } from '../src/tidy-panes.js';
import { runDoctor, systemProbeRows } from '../src/doctor.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const { execute, executeAsync } = vi.hoisted(() => ({ execute: vi.fn(), executeAsync: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFileSync: execute,
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: executeAsync }),
}));

const thread = '01a26157-4c9b-7903-a989-87dae84e6bae';
const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof';
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-system-tools-'));
  vi.stubEnv('LOBSTAH_HOME', home);
  execute.mockReset();
  executeAsync.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  removeTempDir(home);
});

it('uses absolute system paths only on macOS', () => {
  expect(systemToolPaths('darwin')).toEqual({ sysctl: '/usr/sbin/sysctl', lsof: '/usr/sbin/lsof' });
  expect(systemToolPaths('linux')).toEqual({ sysctl: 'sysctl', lsof: 'lsof' });
  expect(systemToolPaths('win32')).toEqual({ sysctl: 'sysctl', lsof: 'lsof' });
});

it.runIf(process.platform !== 'win32')('uses the system lsof for session lock holders and pane thread writers', () => {
  const env = { CODEX_HOME: home };
  const lock = codexThreadLockFile(thread, env);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '');
  execute.mockReturnValue(`${process.pid}\n`);
  expect(codexThreadHolders(thread, env)).toEqual([process.pid]);
  expect(execute).toHaveBeenLastCalledWith(lsof, ['-t', lock], expect.objectContaining({ timeout: 5000 }));
  execute.mockReturnValue(`n${lock}\n`);
  expect(codexThreadOf(process.pid)).toEqual({ threadId: thread, writer: true });
  expect(execute).toHaveBeenLastCalledWith(lsof, ['-p', String(process.pid), '-Fn'], expect.objectContaining({ timeout: 5000 }));
});

it.runIf(process.platform !== 'win32')('records worktree probe failures, logs changes once, and clears them on recovery', async () => {
  const log = vi.fn();
  executeAsync.mockRejectedValue({ code: 'ENOENT' });
  expect(await otherProcessWorkingDirectories(log)).toBeUndefined();
  expect(await otherProcessWorkingDirectories(log)).toBeUndefined();
  expect(executeAsync).toHaveBeenCalledWith(lsof, ['-nP', '-d', 'cwd', '-Fpn'], expect.objectContaining({ timeout: 15_000 }));
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]?.[0]).toContain('ENOENT');
  expect(systemProbeRows()).toContainEqual({ check: 'worktree cleanup probe', status: 'warn', detail: expect.stringContaining('ENOENT') });
  executeAsync.mockRejectedValue({ code: 1, stderr: '', stdout: '' });
  expect(await otherProcessWorkingDirectories(log)).toEqual([]);
  expect(systemProbeRows()).toEqual([]);
  expect(log).toHaveBeenLastCalledWith('worktree-processes: probe recovered');
});

it.runIf(process.platform !== 'win32')('shows memory and cleanup probe failures in doctor', async () => {
  fs.writeFileSync(path.join(home, 'config.toml'), '');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  execute.mockImplementation(() => { throw new Error('probe unavailable'); });
  executeAsync.mockRejectedValue(new Error('worktree probe unavailable'));
  await otherProcessWorkingDirectories();
  const { memoryPressure } = await import('@lobstah/core');
  memoryPressure('darwin');
  expect(systemProbeRows()).toContainEqual(expect.objectContaining({ check: 'memory probe', status: 'warn', detail: expect.stringContaining('probe unavailable') }));
  const rows = await runDoctor();
  expect(rows).toContainEqual(expect.objectContaining({ check: 'worktree cleanup probe', status: 'warn', detail: expect.stringContaining('worktree probe unavailable') }));
  expect(rows).toContainEqual(expect.objectContaining({ check: 'cache cleanup probe', status: 'warn', detail: expect.stringContaining('probe unavailable') }));
  if (process.platform === 'darwin') expect(rows).toContainEqual(expect.objectContaining({ check: 'memory probe', status: 'warn' }));
  expect(log).toHaveBeenCalled();
});
