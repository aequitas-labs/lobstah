import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureLayout, listTraps, processStartedAt, takeHelm, type HarnessProcess, type TrapRegistration } from '@lobstah/core';
import { removeTempDir } from '../../../test/temp-dir.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const SESSION = '11111111-2222-4333-8444-000000000077';

let tmp: string;
let home: string;
let primary: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-stow-codex-')));
  home = path.join(tmp, 'home');
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  const origin = path.join(tmp, 'origin.git');
  primary = path.join(tmp, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, primary], { stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: primary });
  execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: primary, stdio: 'ignore' });
  fs.writeFileSync(path.join(home, 'config.toml'), `[repos.r]\npath = '${primary}'\ntrunk = 'main'\n`);
});
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  removeTempDir(tmp);
  delete process.env.LOBSTAH_HOME;
});

function lobstah(cwd: string, ...args: string[]) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('CODEX') && k !== 'TERM_PROGRAM' && k !== '__CFBundleIdentifier' && k !== 'LOBSTAH_TRAP_TICKET'),
  );
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...base, LOBSTAH_HOME: home }, input: '', timeout: 60_000 });
}

async function codexProcess(ignoreInterrupt = false): Promise<HarnessProcess> {
  const body = `${ignoreInterrupt ? "process.on('SIGINT', () => {});" : ''} setInterval(() => {}, 1000); console.log('up');`;
  const child = spawn(process.execPath, ['-e', body], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  await new Promise((resolve) => child.stdout!.once('data', resolve));
  return { pid: child.pid!, startedAt: processStartedAt(child.pid!)! };
}

function codexTrap(proc: HarnessProcess, harness: 'claude' | 'codex' = 'codex'): TrapRegistration {
  const res = lobstah(primary, 'soak', '--session', SESSION, '--harness', harness, '--name', 'grey-tern');
  expect(res.status, res.stderr).toBe(0);
  const reg = listTraps().find((t) => t.name === 'grey-tern')!;
  const file = path.join(home, 'soaking', `${reg.trapId}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...reg, harnessProcess: proc }, null, 2));
  return reg;
}

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
const waitExit = (child: ChildProcess) => (exited(child) ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve)));

describe('stow ends the trap’s harness process', () => {
  it.skipIf(process.platform === 'win32')('captures the Claude process at sign-on without CLAUDE_CODE_SESSION_ID', async () => {
    const body = `
      process.title = 'claude';
      const { spawnSync } = require('node:child_process');
      delete process.env.CLAUDE_CODE_SESSION_ID;
      const result = spawnSync(process.execPath, [process.argv[1], 'soak', '--session', process.argv[3], '--harness', 'claude', '--name', 'grey-tern'], {
        cwd: process.argv[2], env: process.env, encoding: 'utf8', input: '',
      });
      console.log(JSON.stringify({ status: result.status, stderr: result.stderr }));
      setInterval(() => {}, 1000);
    `;
    const env = { ...process.env };
    delete env.LOBSTAH_TRAP_TICKET;
    const child = spawn(process.execPath, ['-e', body, cli, primary, SESSION], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(child);
    const output = await new Promise<Buffer>((resolve) => child.stdout!.once('data', resolve));
    expect(JSON.parse(output.toString())).toMatchObject({ status: 0 });
    expect(listTraps()[0]?.harnessProcess).toEqual({ pid: child.pid, startedAt: processStartedAt(child.pid!) });
    const result = lobstah(tmp, 'stow', '--wt', 'grey-tern');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`process: ended (claude pid ${child.pid})`);
    await waitExit(child);
  }, 60_000);

  it.each(['claude', 'codex'] as const)('a stow from outside the trap interrupts its %s process', async (harness) => {
    const proc = await codexProcess();
    codexTrap(proc, harness);
    const res = lobstah(tmp, 'stow', '--wt', 'grey-tern');
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`process: ended (${harness} pid ${proc.pid})`);
    await waitExit(children[0]!);
  }, 60_000);

  it('a process that ignores the interrupt is killed after the grace', async () => {
    const proc = await codexProcess(true);
    codexTrap(proc);
    const res = lobstah(tmp, 'stow', '--wt', 'grey-tern');
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`process: ${process.platform === 'win32' ? 'ended' : 'killed'} (codex pid ${proc.pid})`);
    await waitExit(children[0]!);
  }, 60_000);

  it('a helm stow from the target worktree still ends its Claude process', async () => {
    const proc = await codexProcess();
    const reg = codexTrap(proc, 'claude');
    const helm = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    takeHelm({ sessionId: helm, grounds: { name: 'home', repos: ['r'] }, ttlMs: 60_000 });
    const res = lobstah(reg.worktree, 'stow', '--wt', 'grey-tern', '--session', helm);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`process: ended (claude pid ${proc.pid})`);
    await waitExit(children[0]!);
  }, 60_000);

  it.each(['claude', 'codex'] as const)('a %s trap that stows itself keeps its session running', async (harness) => {
    const proc = await codexProcess();
    const reg = codexTrap(proc, harness);
    const res = lobstah(reg.worktree, 'stow', '--session', SESSION);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).not.toContain('process:');
    expect(exited(children[0]!)).toBe(false);
  }, 60_000);
});
