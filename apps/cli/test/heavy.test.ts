import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendStatus, claimBait, dropHeavyTickets, enqueue, ensureLayout, heavyDaemonPass, laneDirs, signOnTrap, unhandled, worktreeLockFile } from '@lobstah/core';
import { stopChildren } from '../../../test/child-process.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import { windowsCommand } from '../src/heavy.js';
import { liveWatcher } from '../src/watchers.js';

const idleHost = fileURLToPath(new URL('../../../test/fixtures/idle-heavy-host.cjs', import.meta.url));
const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const unix = process.platform !== 'win32';
const TEST_MS = 60_000;

let home: string;
let priorHome: string | undefined;
const children: ChildProcess[] = [];

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env, LOBSTAH_HOME: home, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(idleHost)}`, ...extra };
  delete out.CLAUDE_CODE_SESSION_ID;
  delete out.LOBSTAH_HEAVY_TICKET;
  for (const k of ['VITEST_MAX_WORKERS', 'VITEST_MAX_FORKS', 'VITEST_MAX_THREADS']) delete out[k];
  return { ...out, ...extra };
}

function start(script: string, extra: NodeJS.ProcessEnv = {}, cwd = home): { child: ChildProcess; output: () => string; done: Promise<number | null> } {
  const child = spawn(process.execPath, [cli, 'heavy', '--', process.execPath, '-e', script], { env: env(extra), cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let out = '';
  child.stdout!.on('data', (d) => (out += String(d)));
  child.stderr!.on('data', (d) => (out += String(d)));
  const done = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
  return { child, output: () => out, done };
}

async function until(check: () => boolean, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the condition');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const tickets = () => {
  const dir = path.join(home, 'heavy', 'line');
  return fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { seq: number; state: string; pid: number; group?: number })
    : [];
};
const setRunningCap = (n: number) => fs.writeFileSync(path.join(home, 'config.toml'), `[heavy]\nmaxRunning = ${n}\n`);
const sleeper = (ms: number, file?: string) => `${file ? `require('fs').writeFileSync(${JSON.stringify(file)},'');` : ''}setTimeout(()=>{},${ms})`;

function claimHeavyTrap(): { id: string; session: string; worktree: string } {
  ensureLayout();
  const worktree = path.join(home, 'trap-worktree');
  fs.mkdirSync(worktree);
  const session = 'heavy-wake-session';
  const signed = signOnTrap({ worktree, cwd: worktree, repo: 'r', harness: 'codex', sessionId: session, ttlMs: 60_000 });
  if (!('ok' in signed)) throw new Error('could not sign on');
  const id = 'heavy-wake-work';
  enqueue({ id, repo: 'r', brief: 'Check the release' });
  claimBait(signed.ok);
  appendStatus(id, 'work', 'working', 'Started', undefined, undefined, true);
  return { id, session, worktree };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-heavy-cli-'));
  priorHome = process.env.LOBSTAH_HOME;
  process.env.LOBSTAH_HOME = home;
});
afterEach(async () => {
  await stopChildren(children.splice(0));
  for (const t of tickets()) {
    if (t.group) {
      try {
        process.kill(-t.group, 'SIGKILL');
      } catch {
      }
    }
  }
  if (priorHome === undefined) delete process.env.LOBSTAH_HOME;
  else process.env.LOBSTAH_HOME = priorHome;
  removeTempDir(home);
});

describe('starting a command on Windows', () => {
  it('runs an .exe directly, whatever its path holds', () => {
    expect(windowsCommand(['C:\\Program Files\\node.exe', '-e', "a('b')"], 'win32')).toEqual(['C:\\Program Files\\node.exe', ['-e', "a('b')"], false]);
  });

  it('quotes what the shell would split or mangle', () => {
    expect(windowsCommand(['npx', 'vitest', 'run', 'a b.ts', 'say "hi"'], 'win32')).toEqual(['npx', ['vitest', 'run', '"a b.ts"', '"say \\"hi\\""'], true]);
  });

  it('uses no shell elsewhere', () => {
    expect(windowsCommand(['npx', 'a b'], 'linux')).toEqual(['npx', ['a b'], false]);
  });
});

describe('lobstah heavy', () => {
  it('shows thirty days of history as a table or JSON without joining the line', () => {
    fs.mkdirSync(path.join(home, 'heavy'));
    const recent = { command: 'pnpm test', repo: 'r', joinedAt: new Date().toISOString(), endedAt: new Date().toISOString(), waitMs: 500, durationMs: 1000, hostCpuBusyPercent: 42, exit: 0 };
    fs.writeFileSync(path.join(home, 'heavy', 'history.jsonl'), `${JSON.stringify(recent)}\n`);
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'heavy', '--history', ...args], { env: env(), cwd: home, encoding: 'utf8' });
    const table = run();
    expect(table.status, table.stderr).toBe(0);
    expect(table.stdout).toContain('Host CPU');
    expect(table.stdout).toContain('42.0%');
    expect(table.stdout).toContain('0.5s');
    expect(JSON.parse(run('--json').stdout)).toEqual([recent]);
    expect(tickets()).toEqual([]);
  }, TEST_MS);

  it('a foreground run wakes its paused trap through the real park and retains its output', async () => {
    setRunningCap(1);
    const { id, session, worktree } = claimHeavyTrap();
    const holding = path.join(home, 'holding');
    const release = path.join(home, 'release');
    const run = start(`const fs=require('fs');fs.writeFileSync(${JSON.stringify(holding)},'');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log('retained check output');process.exitCode=4}},25)`, {}, worktree);
    await until(() => fs.existsSync(holding));
    appendStatus(id, 'work', 'paused', 'Check in progress', undefined, { waitingOn: 'heavy' });
    expect(unhandled(id, 'work')).toEqual([]);
    const park = spawn(process.execPath, [cli, 'soak', '--wait', '--timeout', '10', '--session', session], { env: env(), cwd: worktree, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(park);
    let output = '';
    park.stdout!.on('data', chunk => { output += String(chunk); });
    const parked = new Promise<number | null>(resolve => park.once('close', resolve));
    await until(() => liveWatcher(session, 'trap') !== undefined);
    fs.writeFileSync(release, '');
    expect(await run.done).toBe(4);
    expect(await parked, output).toBe(0);
    expect(output).toContain(`inbox ${id}`);
    const [message] = unhandled(id, 'work');
    expect(message!.text).toContain('exited 4');
    const log = /^log: (.+)$/m.exec(message!.text)![1]!;
    expect(fs.readFileSync(log, 'utf8')).toContain('retained check output');
    expect(run.output()).toContain('retained check output');
    heavyDaemonPass();
    expect(unhandled(id, 'work')).toHaveLength(1);
  }, TEST_MS);

  it('a background holder and the daemon share one completion receipt for a heavy pause', async () => {
    setRunningCap(1);
    const { id, worktree } = claimHeavyTrap();
    const holding = path.join(home, 'holding');
    const release = path.join(home, 'release');
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(holding)},'');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log('background result');process.exitCode=6}},25)`;
    const launch = spawnSync(process.execPath, [cli, 'heavy', '--bg', '--', process.execPath, '-e', script], { env: env(), cwd: worktree, encoding: 'utf8' });
    expect(launch.status, launch.stderr).toBe(0);
    await until(() => fs.existsSync(holding));
    const holder = tickets()[0]!.pid;
    appendStatus(id, 'work', 'paused', 'Check in progress', undefined, { waitingOn: 'heavy' });
    fs.writeFileSync(release, '');
    await until(() => {
      try { process.kill(holder, 0); return false; } catch { return true; }
    });
    heavyDaemonPass();
    const messages = unhandled(id, 'work');
    expect(messages).toHaveLength(1);
    expect(messages[0]!.text).toContain('exited 6');
    expect(messages[0]!.text).toContain('background result');
  }, TEST_MS);

  it('passes through the exit code, gives the worker limits, and shows an empty line', () => {
    setRunningCap(1);
    const run = spawnSync(process.execPath, [cli, 'heavy', '--', process.execPath, '-e', "console.log(process.env.VITEST_MAX_FORKS, process.env.VITEST_MAX_THREADS, process.env.VITEST_MAX_WORKERS, Boolean(process.env.LOBSTAH_HEAVY_TICKET)); process.exit(7)"], { env: env(), cwd: home, encoding: 'utf8' });
    expect(run.status).toBe(7);
    const n = Math.max(2, Math.floor(os.availableParallelism() / 3));
    expect(run.stdout.trim()).toBe(`${n} ${n} ${n} true`);
    expect(run.stderr).toContain('heavy: running, slot 1 of 1');
    expect(tickets()).toEqual([]);
    const view = spawnSync(process.execPath, [cli, 'heavy'], { env: env(), cwd: home, encoding: 'utf8' });
    expect(view.stdout).toMatch(/^heavy: 0 of 1 running · 0 waiting · CPU \d+% busy · memory normal/);
  }, TEST_MS);

  it('never runs more than the limit, and every parallel start runs', async () => {
    setRunningCap(2);
    const log = path.join(home, 'log');
    const script = `const fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},'+\\n');setTimeout(()=>{fs.appendFileSync(${JSON.stringify(log)},'-\\n')},300)`;
    const runs = Array.from({ length: 6 }, () => start(script));
    const codes = await Promise.all(runs.map((r) => r.done));
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    const events = fs.readFileSync(log, 'utf8').trim().split('\n');
    expect(events.filter((e) => e === '+')).toHaveLength(6);
    let at = 0;
    let peak = 0;
    for (const e of events) {
      at += e === '+' ? 1 : -1;
      peak = Math.max(peak, at);
    }
    expect(peak).toBeLessThanOrEqual(2);
    expect(tickets()).toEqual([]);
  }, TEST_MS);

  it('a nested heavy takes no second slot', () => {
    setRunningCap(1);
    const run = spawnSync(process.execPath, [cli, 'heavy', '--', process.execPath, cli, 'heavy', '--', process.execPath, '-e', "console.log('inner')"], { env: env(), cwd: home, encoding: 'utf8', timeout: 20_000 });
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe('inner');
    expect(run.stderr.match(/running, slot/g)).toHaveLength(1);
  }, TEST_MS);

  it('runs the command without a slot when the line fails, and says so once', () => {
    fs.writeFileSync(path.join(home, 'heavy'), 'in the way');
    const run = spawnSync(process.execPath, [cli, 'heavy', '--', process.execPath, '-e', "console.log('ran'); process.exit(3)"], { env: env(), cwd: home, encoding: 'utf8' });
    expect(run.status).toBe(3);
    expect(run.stdout.trim()).toBe('ran');
    expect(run.stderr.trim().split('\n')).toEqual([expect.stringContaining('running without a slot')]);
  }, TEST_MS);

  it('a command that cannot start fails as 127 and frees its slot', () => {
    const run = spawnSync(process.execPath, [cli, 'heavy', '--', 'no-such-command-for-heavy-test'], { env: env(), cwd: home, encoding: 'utf8' });
    expect(run.status).toBe(unix ? 127 : run.status);
    expect(tickets()).toEqual([]);
  }, TEST_MS);

  it('man tend shows the line while anything is in it, and only then', async () => {
    setRunningCap(1);
    const tend = () => spawnSync(process.execPath, [cli, 'man', 'tend'], { env: env(), cwd: home, encoding: 'utf8' }).stdout;
    expect(tend()).not.toContain('heavy:');
    const holding = path.join(home, 'holding');
    const release = path.join(home, 'release');
    const first = start(`const fs=require('fs');fs.writeFileSync(${JSON.stringify(holding)},'');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(t)},50)`);
    await until(() => fs.existsSync(holding));
    expect(tend()).toMatch(/heavy: 1 of 1 running · 0 waiting/);
    fs.writeFileSync(release, '');
    expect(await first.done).toBe(0);
    expect(tend()).not.toContain('heavy:');
  }, TEST_MS);

  it('a cancelled waiter exits having run nothing', async () => {
    setRunningCap(1);
    const { id, worktree } = claimHeavyTrap();
    const marker = path.join(home, 'ran');
    const holding = path.join(home, 'holding');
    const release = path.join(home, 'release');
    const first = start(`const fs=require('fs');fs.writeFileSync(${JSON.stringify(holding)},'');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer)},25)`);
    await until(() => fs.existsSync(holding));
    const waiter = start(`require('fs').writeFileSync(${JSON.stringify(marker)},'')`, {}, worktree);
    await until(() => waiter.output().includes('heavy: in line,'));
    expect(dropHeavyTickets({ dispatch: id }, 'trap stowed')).toBe(1);
    expect(await waiter.done).toBe(75);
    expect(waiter.output()).toContain('trap stowed');
    expect(fs.existsSync(marker)).toBe(false);
    fs.writeFileSync(release, '');
    expect(await first.done).toBe(0);
  }, TEST_MS);

  describe.skipIf(!unix)('with processes killed', () => {
    it('keeps a verbose owned command and its output alive after the holder is killed', async () => {
      setRunningCap(1);
      const { id, worktree } = claimHeavyTrap();
      const holding = path.join(home, 'holding');
      const completed = path.join(home, 'completed');
      const run = start(`const fs=require('fs');fs.writeFileSync(${JSON.stringify(holding)},'');const timer=setInterval(()=>console.log('still running'),25);setTimeout(()=>{clearInterval(timer);console.log('completed output');fs.writeFileSync(${JSON.stringify(completed)},'')},1000)`, {}, worktree);
      await until(() => fs.existsSync(holding) && tickets()[0]?.group !== undefined);
      appendStatus(id, 'work', 'paused', 'Check running', undefined, { waitingOn: 'heavy' });
      run.child.kill('SIGKILL');
      await run.done;
      await until(() => fs.existsSync(completed) && unhandled(id, 'work').length > 0);
      const [message] = unhandled(id, 'work');
      expect(message!.text).toContain('exited 0');
      const log = /^log: (.+)$/m.exec(message!.text)![1]!;
      expect(fs.readFileSync(log, 'utf8')).toContain('completed output');
      expect(tickets()).toEqual([]);
    }, TEST_MS);

    it('kill -9 of a holder keeps the slot until its command ends', async () => {
      setRunningCap(1);
      const holding = path.join(home, 'holding');
      const release = path.join(home, 'release');
      const first = start(`const fs=require('fs');fs.writeFileSync(${JSON.stringify(holding)},'');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer)},25)`);
      await until(() => fs.existsSync(holding));
      await until(() => tickets()[0]?.group !== undefined);
      const nextRan = path.join(home, 'next');
      const next = start(`require('fs').writeFileSync(${JSON.stringify(nextRan)},'')`);
      await until(() => next.output().includes('heavy: in line,'));
      await new Promise<void>((resolve) => {
        first.child.once('exit', () => resolve());
        first.child.kill('SIGKILL');
      });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(fs.existsSync(nextRan)).toBe(false);
      fs.writeFileSync(release, '');
      await first.done;
      expect(await next.done).toBe(0);
      expect(fs.existsSync(nextRan)).toBe(true);
    }, TEST_MS);

    it('kill -9 of a waiter lets the next one by, and a retry from that session takes its place back', async () => {
      setRunningCap(1);
      const holding = path.join(home, 'holding');
      const first = start(sleeper(30_000, holding));
      await until(() => fs.existsSync(holding));
      const killed = start(sleeper(0), { CLAUDE_CODE_SESSION_ID: 'retry-session' });
      await until(() => tickets().length === 2);
      const killedSeq = Math.max(...tickets().map((t) => t.seq));
      const later = start(sleeper(0), { CLAUDE_CODE_SESSION_ID: 'other-session' });
      await until(() => tickets().length === 3);
      killed.child.kill('SIGKILL');
      await killed.done;
      const retry = start(sleeper(0), { CLAUDE_CODE_SESSION_ID: 'retry-session' });
      await until(() => tickets().find((t) => t.seq === killedSeq)?.pid === retry.child.pid);
      expect(tickets().map((t) => t.seq).sort((a, b) => a - b)).toHaveLength(3);
      first.child.kill('SIGTERM');
      await first.done;
      expect(await retry.done).toBe(0);
      expect(await later.done).toBe(0);
    }, TEST_MS);

    it('passes SIGTERM on to the command and reports its death', async () => {
      setRunningCap(1);
      const holding = path.join(home, 'holding');
      const first = start(sleeper(30_000, holding));
      await until(() => fs.existsSync(holding));
      first.child.kill('SIGTERM');
      expect(await first.done).toBe(143);
      await until(() => tickets().length === 0);
    }, TEST_MS);
  });

  it('--bg in a headless dispatch runs in the foreground instead of returning before the result', () => {
    const wt = path.join(home, 'wt');
    fs.mkdirSync(wt);
    expect(spawnSync('git', ['init', '-q', wt]).status).toBe(0);
    const id = 'heavy-bg-dispatch';
    const active = path.join(laneDirs('work').active, id);
    fs.mkdirSync(active, { recursive: true });
    fs.writeFileSync(path.join(active, 'descriptor.json'), JSON.stringify({ id, repo: 'r', prompt: 'x' }));
    fs.writeFileSync(worktreeLockFile(wt)!, JSON.stringify({ id, lane: 'work', pid: process.pid, at: new Date().toISOString() }));

    const run = spawnSync(process.execPath, [cli, 'heavy', '--bg', '--', process.execPath, '-e', "console.log('the last line'); process.exit(4)"], { env: env(), cwd: wt, encoding: 'utf8' });
    expect(run.status).toBe(4);
    expect(run.stdout).toContain('the last line');
    expect(run.stdout).not.toContain('in the background');
    expect(run.stderr).toContain('runs in the foreground');
    expect(unhandled(id, 'work')).toHaveLength(0);
    expect(tickets()).toHaveLength(0);
  }, TEST_MS);
});
