import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, SYSTEM_TOOL_PATHS } from '@lobstah/core';
import { removeTempDir } from '../../../test/temp-dir.js';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), execFileSync: execute }));
import { processWorkingDirectories, serverRuntime } from '../src/cull-server-inventory.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-server-inventory-'));
  process.env.LOBSTAH_HOME = home; ensureLayout(); execute.mockReset();
});
afterEach(() => { delete process.env.LOBSTAH_HOME; removeTempDir(home); });

it.runIf(process.platform !== 'win32')('discards incomplete process listings while still inspecting containers', () => {
  execute.mockImplementation((command: string, args: string[]) => {
    if (command === 'ps') return '700001 1 700001 Mon Nov 16 12:00:00 2026 node next dev';
    if (command === SYSTEM_TOOL_PATHS.lsof) throw { status: 1, stdout: '', stderr: 'permission denied' };
    if (command === 'docker' && args[0] === 'ps') return 'abc123';
    if (command === 'docker') return JSON.stringify([{ Id: 'abc123', Name: '/db', State: { Running: true, StartedAt: '2026-11-16T12:00:00Z' }, Mounts: [{ Type: 'bind', Source: path.join(home, 'worktrees/app') }] }]);
    return '';
  });
  const result = serverRuntime.inspect();
  expect(execute).toHaveBeenCalledWith(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', ['-nP', '-d', 'cwd', '-Fpn'], expect.any(Object));
  expect(result.processes).toEqual([]);
  expect(result.containers[0]?.id).toBe('abc123');
  expect(result.warnings).toContain('Could not inspect listening servers; processes kept.');
  expect(execute.mock.calls.every(([, args]) => !args.includes('stop') && !args.includes('kill-session'))).toBe(true);
});

it.runIf(process.platform !== 'win32')('accepts lsof empty selections without turning inspection into an error', () => {
  execute.mockImplementation((command: string) => {
    if (command === 'ps') return '700001 1 700001 Mon Nov 16 12:00:00 2026 node next dev';
    if (command === SYSTEM_TOOL_PATHS.lsof) throw { status: 1, stdout: '', stderr: '' };
    return '';
  });
  expect(serverRuntime.inspect()).toMatchObject({ processes: [{ pid: 700001, ports: [] }], warnings: [] });
});

it('stops a container by exact id with a grace period and never removes it', () => {
  execute.mockReturnValue('abc123');
  serverRuntime.stopContainer('abc123', 5);
  expect(execute).toHaveBeenCalledExactlyOnceWith('docker', ['stop', '--time', '5', 'abc123'], expect.objectContaining({ timeout: 15_000 }));
});

it.runIf(process.platform !== 'win32')('logs a failed cache process probe once and clears it after recovery', async () => {
  const { systemProbeRows } = await import('../src/doctor.js');
  const log = vi.fn();
  execute.mockImplementation(() => { throw { code: 'ENOENT' }; });
  expect(processWorkingDirectories(log)).toBeUndefined();
  expect(processWorkingDirectories(log)).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]?.[0]).toContain('ENOENT');
  expect(systemProbeRows()).toContainEqual(expect.objectContaining({ check: 'cache cleanup probe', status: 'warn', detail: expect.stringContaining('ENOENT') }));
  execute.mockReturnValue('');
  expect(processWorkingDirectories(log)).toEqual([]);
  expect(systemProbeRows()).toEqual([]);
});
