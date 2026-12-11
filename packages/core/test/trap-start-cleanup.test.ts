import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { removeTempDir } from '../../../test/temp-dir.js';

const terminal = vi.hoisted(() => ({ run: vi.fn<(args: string[]) => string>() }));
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, execFileSync: vi.fn((command, args, options) => command === 'tmux'
    ? terminal.run(args as string[])
    : actual.execFileSync(command, args, options)) };
});

import {
  captureProcess, dropReservation, endReservationLaunch, ensureLayout, expireReservations, harnessProcessAlive,
  processStartedAt, readReservation, rememberReservationHarness, rememberReservationWindow, reserveTrap, signOnTrap, trapPaneLog, withdrawReservation,
  type HarnessProcess,
} from '../src/index.js';

let home: string;
let child: ChildProcess;
let harnessProcess: HarnessProcess;
const window = { tmuxPane: '%7', tmuxSocket: '/tmp/lobstah' };

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-start-cleanup-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  child = spawn(process.execPath, ['-e', "process.title = 'claude'; setInterval(() => {}, 1000); console.log('ready');"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout!.once('data', resolve));
  harnessProcess = { pid: child.pid!, startedAt: processStartedAt(child.pid!)! };
  terminal.run.mockReset().mockImplementation((args) => {
    const command = args.slice(2);
    if (command[0] === 'list-panes') return `%7|${harnessProcessAlive(harnessProcess) ? '0' : '1'}\n`;
    if (command[0] === 'capture-pane') return 'start refused\n';
    if (command[0] === 'if-shell') {
      const logs = fs.readdirSync(path.join(home, 'logs', 'traps'));
      expect(fs.readFileSync(path.join(home, 'logs', 'traps', logs[0]!), 'utf8')).toContain('start refused');
    }
    return '';
  });
});

afterEach(() => {
  child.kill('SIGKILL');
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

it.skipIf(process.platform === 'win32')('records the harness pid after the launch preface records its shell', async () => {
  const { reservation, ticket } = reserveTrap({ repo: 'r', harness: 'claude' });
  rememberReservationWindow(ticket, window, captureProcess(process.pid));
  rememberReservationHarness(ticket);
  expect(readReservation(reservation.trapId)?.harnessProcess).toEqual(harnessProcess);
  await withdrawReservation(reservation.trapId);
  expect(harnessProcessAlive(harnessProcess)).toBe(false);
});

it.skipIf(process.platform === 'win32')('finds the launched harness during cleanup if the launcher never polled it', async () => {
  const { reservation, ticket } = reserveTrap({ repo: 'r', harness: 'claude' });
  rememberReservationWindow(ticket, window, captureProcess(process.pid));
  expect(readReservation(reservation.trapId)?.harnessProcess).toBeUndefined();
  await withdrawReservation(reservation.trapId);
  expect(harnessProcessAlive(harnessProcess)).toBe(false);
});

it.each(['failed', 'expired', 'withdrawn'] as const)('%s starts end the launched process and save the pane tail before closing', async (outcome) => {
  const { reservation, ticket } = reserveTrap({ repo: 'r', harness: 'claude', startSecs: 1 });
  expect(rememberReservationWindow(ticket, window, harnessProcess)).toBe(true);
  const file = path.join(home, 'soaking', `${reservation.trapId}.starting`);
  fs.writeFileSync(file, JSON.stringify({ ...readReservation(reservation.trapId), harnessProcess }));
  expect(readReservation(reservation.trapId)).toMatchObject({ window, launcherProcess: harnessProcess, harnessProcess });
  if (outcome === 'expired') await expireReservations(Date.parse(reservation.deadline) + 1);
  else if (outcome === 'withdrawn') await withdrawReservation(reservation.trapId);
  else await endReservationLaunch(dropReservation(reservation.trapId)!);
  expect(harnessProcessAlive(harnessProcess)).toBe(false);
  expect(fs.readFileSync(trapPaneLog(reservation.trapId), 'utf8')).toContain('start refused');
  expect(terminal.run.mock.calls.some(([args]) => args.includes('if-shell'))).toBe(true);
}, 60_000);

it('keeps a process that signed on while expiry was being handled', async () => {
  const { reservation } = reserveTrap({ repo: 'r', harness: 'claude', startSecs: 1 });
  const worktree = path.join(home, 'worktree');
  fs.mkdirSync(worktree);
  signOnTrap({ worktree, cwd: worktree, sessionId: 'signed-on', harness: 'claude', trapId: reservation.trapId, harnessProcess, ttlMs: 60_000 });
  await endReservationLaunch({ ...reservation, harnessProcess, window });
  expect(harnessProcessAlive(harnessProcess)).toBe(true);
  expect(terminal.run).not.toHaveBeenCalled();
}, 60_000);

it('does not signal a reused harness pid', async () => {
  const { reservation } = reserveTrap({ repo: 'r' });
  await endReservationLaunch({ ...reservation, harnessProcess: { ...harnessProcess, startedAt: 'another process' }, window });
  expect(harnessProcessAlive(harnessProcess)).toBe(true);
  expect(terminal.run.mock.calls.some(([args]) => args.includes('if-shell'))).toBe(false);
}, 60_000);
