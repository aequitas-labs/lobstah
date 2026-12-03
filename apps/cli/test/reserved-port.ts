import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const FIRST = 20_000;
const COUNT = 10_000;
const lockDir = path.join(os.tmpdir(), 'lobstah-test-ports');

export interface ReservedPort {
  port: number;
  release(): void;
}

export async function reservePort(): Promise<ReservedPort> {
  fs.mkdirSync(lockDir, { recursive: true });
  const start = Math.floor(Math.random() * COUNT);
  for (let i = 0; i < COUNT; i++) {
    const port = FIRST + ((start + i) % COUNT);
    const lock = path.join(lockDir, `${port}.lock`);
    if (!takeLock(lock)) continue;
    if (await bindable(port)) return { port, release: () => fs.rmSync(lock, { force: true }) };
    fs.rmSync(lock, { force: true });
  }
  throw new Error(`no free test port in ${FIRST}–${FIRST + COUNT - 1}`);
}

function takeLock(lock: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const owner = Number.parseInt(readOrEmpty(lock), 10);
    if (!Number.isInteger(owner) || owner <= 0 || pidAlive(owner)) return false;
    fs.rmSync(lock, { force: true });
  }
  return false;
}

function readOrEmpty(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function bindable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true)));
  });
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function killAndWait(pid: number): Promise<void> {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (!pidAlive(pid)) return;
    try {
      process.kill(pid, signal);
    } catch {
    }
    const deadline = Date.now() + 5000;
    while (pidAlive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (pidAlive(pid)) throw new Error(`test process ${pid} did not exit`);
}
