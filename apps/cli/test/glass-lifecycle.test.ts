import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { glassLines, glassPort, probeGlass, readGlassState, stopGlass } from '../src/glass-lifecycle.js';
import { killAndWait, reservePort, type ReservedPort } from './reserved-port.js';
import { stopChildren } from '../../../test/child-process.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const trackChildren = fileURLToPath(new URL('../../../test/fixtures/track-glass-children.cjs', import.meta.url));
let home: string;
let port: number;
let reserved: ReservedPort[];
let started: Set<number>;

const childEnv = (): NodeJS.ProcessEnv => ({
  ...process.env, LOBSTAH_HOME: home,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(trackChildren)}`,
});

function trackSpawnedChildren(): void {
  const file = path.join(home, 'test-glass-pids');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) {
    const pid = Number(line);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) started.add(pid);
  }
}

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: childEnv(),
    timeout: 15_000,
  });
}

function runAsync(...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cli, ...args],
      { encoding: 'utf8', env: childEnv(), timeout: 15_000 },
      (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout, stderr }),
    );
  });
}

async function reserve(): Promise<number> {
  const r = await reservePort();
  reserved.push(r);
  return r.port;
}

async function track(p: number) {
  const state = readGlassState();
  if (state?.port === p && state.pid !== process.pid) started.add(state.pid);
  const info = await probeGlass(p, 2000);
  if (info?.pid && info.pid !== process.pid) started.add(info.pid);
  return info;
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-glass-life-'));
  reserved = [];
  started = new Set();
  port = await reserve();
  process.env.LOBSTAH_HOME = home;
  fs.writeFileSync(path.join(home, 'config.toml'), `[glass]\nport = ${port}\n`);
});

afterEach(async () => {
  try {
    for (const r of reserved) await track(r.port);
  } finally {
    trackSpawnedChildren();
    try {
      await Promise.all([...started].map(killAndWait));
    } finally {
      for (const r of reserved) r.release();
      removeTempDir(home);
      delete process.env.LOBSTAH_HOME;
      delete process.env.LOBSTAH_GLASS_PORT;
    }
  }
});

describe('glass process lifecycle', () => {
  it('retains the child PID for cleanup when the launcher dies before readiness', async () => {
    const lifecycle = new URL('../dist/glass-lifecycle.js', import.meta.url).href;
    const program = `process.argv[1]=${JSON.stringify(cli)};const {startDetachedGlass}=await import(${JSON.stringify(lifecycle)});await startDetachedGlass(${port});`;
    const launcher = spawn(process.execPath, ['--input-type=module', '-e', program], {
      env: { ...childEnv(), LOBSTAH_TEST_GLASS_START_DELAY_MS: '120000' }, stdio: 'ignore',
    });
    try {
      const deadline = Date.now() + 45_000;
      while (started.size === 0 && Date.now() < deadline) {
        trackSpawnedChildren();
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      await stopChildren([launcher]);
      expect(readGlassState()).toBeUndefined();
      trackSpawnedChildren();
      expect(started.size).toBe(1);
      for (const pid of started) {
        await killAndWait(pid);
        expect(() => process.kill(pid, 0)).toThrow();
      }
    } finally {
      await stopChildren([launcher]);
    }
  }, 60_000);

  it('tracks an unresponsive detached server from its state file for teardown', async () => {
    const glass = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const file = path.join(home, 'state', 'glass.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: glass.pid, port, version: 'test', startedAt: new Date().toISOString() }));
    try {
      expect(await track(port)).toBeUndefined();
      expect(started.has(glass.pid!)).toBe(true);
      await Promise.all([...started].map(killAndWait));
      expect(() => process.kill(glass.pid!, 0)).toThrow();
    } finally {
      await stopChildren([glass]);
    }
  });

  it('detaches, answers, reports already running, then stops and removes state', async () => {
    const first = await runAsync('glass', '--detach');
    const answering = await track(port);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(`glass: http://127.0.0.1:${port}`);
    expect(first.stdout).not.toContain('already');
    const state = readGlassState();
    expect(state).toMatchObject({ port, version: expect.any(String), startedAt: expect.any(String) });
    expect(answering).toMatchObject({ pid: state?.pid });
    expect(fs.readdirSync(path.join(home, 'state')).filter((f) => f.startsWith('glass.json'))).toEqual(['glass.json']);
    expect(fs.readFileSync(path.join(home, 'logs', 'glass.log'), 'utf8')).toBeDefined();

    const second = await runAsync('glass');
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain('already: running');
    expect((await runAsync('glass', '--detach')).stdout).toContain('already: running');
    expect(readGlassState()?.pid).toBe(state?.pid);
    expect((await runAsync('glass', 'status')).stdout).toContain('glass: running');
    expect((await runAsync('doctor')).stdout).toMatch(/glass.*answering/);
    const otherPort = await reserve();
    expect((await runAsync('glass', '--detach', '--port', String(otherPort))).status).not.toBe(0);
    expect(readGlassState()?.pid).toBe(state?.pid);

    const stop = await runAsync('glass', 'stop');
    expect(stop.status, stop.stderr).toBe(0);
    expect(fs.existsSync(path.join(home, 'state', 'glass.json'))).toBe(false);
    expect(await probeGlass(port)).toBeUndefined();
  }, 30_000);

  it('bare man helm signs on without starting the glass', async () => {
    const helm = run('man', 'helm', '--session', 'glass-test-helm');
    expect(helm.status, helm.stderr).toBe(0);
    expect(helm.stdout).not.toContain('glass:');
    expect(await probeGlass(port)).toBeUndefined();
    expect(run('doctor').stdout).toMatch(/glass.*not answering/);
    expect(run('man', 'relieve', '--session', 'glass-test-helm').status).toBe(0);
    expect(await probeGlass(port)).toBeUndefined();
  }, 30_000);

  it('removes a dead-pid state file without signaling another process', () => {
    const file = path.join(home, 'state', 'glass.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: 99_999_999, port, version: 'old', startedAt: new Date().toISOString() }));
    expect(run('glass', 'status').status).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('prints the stale version remedy', () => {
    expect(glassLines(port, { service: 'lobstah-glass', pid: 1, version: '0.0.0' })).toMatchObject({
      stale: '0.0.0 (run lobstah glass stop && lobstah glass --detach)',
    });
  });

  it('--detach restarts a tracked detached glass that runs another version', async () => {
    const old = spawn(
      process.execPath,
      ['-e', `require('http').createServer((q, s) => s.end(JSON.stringify({ service: 'lobstah-glass', version: '0.0.1', pid: process.pid }))).listen(${port}, '127.0.0.1')`],
      { stdio: 'ignore' },
    );
    try {
      let info = await probeGlass(port);
      for (let i = 0; !info && i < 50; i++) info = await new Promise((r) => setTimeout(r, 100)).then(() => probeGlass(port));
      expect(info).toMatchObject({ version: '0.0.1', pid: old.pid });
      const file = path.join(home, 'state', 'glass.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ pid: old.pid, port, version: '0.0.1', startedAt: new Date().toISOString() }));
      const detach = await runAsync('glass', '--detach');
      const fresh = await track(port);
      expect(detach.status, detach.stderr).toBe(0);
      expect(detach.stdout).toContain(`restarted: v0.0.1 → v${fresh!.version}`);
      expect(detach.stdout).not.toContain('already');
      expect(fresh!.pid).not.toBe(old.pid);
      expect(readGlassState()?.pid).toBe(fresh!.pid);
    } finally {
      await stopChildren([old]);
    }
  });

  it('doctor and glass status flag a glass that runs another version than the CLI', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ service: 'lobstah-glass', version: '0.0.1', pid: process.pid }));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      expect((await runAsync('doctor')).stdout).toMatch(/glass,warn,.*answering \(v0\.0\.1\); CLI is v.*: run lobstah glass restart/);
      const status = (await runAsync('glass', 'status')).stdout;
      expect(status).toContain('version: 0.0.1');
      expect(status).toMatch(/stale: "?CLI is v.*: run lobstah glass restart/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);

  it('uses the configured port unless the environment overrides it', () => {
    expect(glassPort()).toBe(port);
    process.env.LOBSTAH_GLASS_PORT = String(port === 65535 ? port - 1 : port + 1);
    expect(glassPort()).not.toBe(port);
    delete process.env.LOBSTAH_GLASS_PORT;
  });

  it('recognizes an older glass through its read-only data endpoint', async () => {
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', req.url === '/data' ? 'application/json' : 'text/html');
      res.end(req.url === '/data' ? JSON.stringify({ version: '0.4.0', dispatches: [], helms: [] }) : '<title>spyglass</title>');
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      expect(await probeGlass(port)).toMatchObject({ version: '0.4.0', service: 'lobstah-glass' });
      expect(glassLines(port, (await probeGlass(port))!, true).stale).toContain('0.4.0');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  function glassAnsweringLate(pid: number, unanswered: number) {
    let cut = 0;
    return http.createServer((req, res) => {
      if (req.url === '/api/version' && cut++ < unanswered) return void req.socket.destroy();
      res.setHeader('content-type', 'application/json');
      res.end(
        req.url === '/data'
          ? JSON.stringify({ version: '0.5.7', dispatches: [], helms: [] })
          : JSON.stringify({ service: 'lobstah-glass', version: '0.5.7', pid }),
      );
    });
  }

  it('a version request that gets no answer is not an older glass', async () => {
    const server = glassAnsweringLate(process.pid, 1);
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      expect(await probeGlass(port)).toBeUndefined();
      expect(await probeGlass(port)).toMatchObject({ pid: process.pid });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('stop still stops a glass whose version request got no answer once', async () => {
    const glass = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const server = glassAnsweringLate(glass.pid!, 1);
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    const file = path.join(home, 'state', 'glass.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: glass.pid, port, version: '0.5.7', startedAt: new Date().toISOString() }));
    try {
      expect(await stopGlass()).toMatchObject({ stopped: true, pid: glass.pid });
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      await stopChildren([glass]);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('does not signal a live PID when the answering glass reports a different PID', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ service: 'lobstah-glass', version: '0.5.7', pid: 1 }));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    const file = path.join(home, 'state', 'glass.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port, version: '0.5.7', startedAt: new Date().toISOString() }));
    try {
      expect((await stopGlass()).stopped).toBe(false);
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it('a plain read never deletes the state file; stop and status remove a bad one', async () => {
    const file = path.join(home, 'state', 'glass.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"pid": 12');
    expect(readGlassState()).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ pid: 99_999_999, port, version: 'old', startedAt: new Date().toISOString() }));
    expect(readGlassState()).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    expect((await stopGlass()).stopped).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, 'not json');
    expect(run('glass', 'status').status).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('--detach on a port another glass holds reports it, writes no state, and leaves no child behind', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ service: 'lobstah-glass', version: '0.5.7', pid: process.pid }));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const detach = await runAsync('glass', '--detach');
      expect(detach.status, detach.stderr).toBe(0);
      expect(detach.stdout).toContain('already: running');
      expect(fs.existsSync(path.join(home, 'state', 'glass.json'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(await probeGlass(port)).toBeUndefined();
  });
});
