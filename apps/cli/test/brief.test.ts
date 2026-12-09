import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { ensureLayout, loadConfig, resolveGrounds, signOnTrap, takeHelm } from '@lobstah/core';
import { buildBriefContext } from '../src/brief.js';
import { serveGlass } from '../src/glass.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-brief-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
  delete process.env.LOBSTAH_GLASS_PORT;
});

describe('man brief — the session-start sign-on offer', () => {
  it('a non-holder, non-soaking session gets both sign-on lines with its id', async () => {
    const ctx = await buildBriefContext('sess-1234', home);
    expect(ctx).toContain('session id sess-1234');
    expect(ctx).toContain('to take the helm:    lobstah man helm --session sess-1234');
    expect(ctx).toContain('to work as a trap:   lobstah soak --session sess-1234');
    expect(ctx).toContain('from a primary checkout it creates one');
    expect(ctx.split('\n').length).toBeLessThanOrEqual(6);
  });

  it('with a live helm on the grounds, names the holder and offers only soak and --take', async () => {
    const cfg = loadConfig();
    takeHelm({ sessionId: 'holder-abcdef', grounds: resolveGrounds(cfg), ttlMs: cfg.helm.ttlSecs * 1000 });
    const ctx = await buildBriefContext('sess-5678', home);
    expect(ctx).toContain('held by');
    expect(ctx).toContain('holder-a');
    expect(ctx).toContain('lobstah soak --session sess-5678');
    expect(ctx).toContain('lobstah man helm --take --session sess-5678');
    expect(ctx).not.toContain('to take the helm:');
  });

  it('the helm holder gets its charter, not the sign-on offer', async () => {
    const cfg = loadConfig();
    takeHelm({ sessionId: 'holder-abcdef', grounds: resolveGrounds(cfg), ttlMs: cfg.helm.ttlSecs * 1000 });
    const ctx = await buildBriefContext('holder-abcdef', home);
    expect(ctx).toContain('you hold the helm');
    expect(ctx).not.toContain('to work as a trap');
  });

  it('prints the URL only when a glass is answering', async () => {
    const server = serveGlass(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    process.env.LOBSTAH_GLASS_PORT = String(port);
    try {
      expect(await buildBriefContext('sess-1234', home)).toContain(`Glass: http://127.0.0.1:${port}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(await buildBriefContext('sess-1234', home)).not.toContain('Glass:');
    delete process.env.LOBSTAH_GLASS_PORT;
  });
});

interface TrapDevicePoolCase {
  name: string;
  config: string;
  expectedLines: string[];
}

const trapDevicePoolCases: TrapDevicePoolCase[] = [
  { name: 'no pool', config: '', expectedLines: [] },
  {
    name: 'iOS only',
    config: '[devices.ios]\n"iPhone 17" = "iPhone simulator"\n',
    expectedLines: ['Fixed pool of iOS simulators: `lobstah device ls` / `lobstah device claim <name>`.'],
  },
  {
    name: 'Android only',
    config: '[devices.android]\nPixel = "Android emulator"\n',
    expectedLines: ['Fixed pool of Android emulators: `lobstah device ls` / `lobstah device claim <name>`.'],
  },
  {
    name: 'both platforms',
    config: '[devices.ios]\n"iPhone 17" = "iPhone simulator"\n[devices.android]\nPixel = "Android emulator"\n',
    expectedLines: ['Fixed pool of iOS simulators and Android emulators: `lobstah device ls` / `lobstah device claim <name>`.'],
  },
];

describe('trap session-start device pool', () => {
  it.each(trapDevicePoolCases)('$name', async ({ config, expectedLines }: TrapDevicePoolCase) => {
    fs.writeFileSync(path.join(home, 'config.toml'), config);
    const worktree = path.join(home, 'worktree');
    fs.mkdirSync(worktree);
    signOnTrap({ sessionId: 'trap-session', harness: 'codex', worktree, cwd: worktree, ttlMs: 60_000 });

    const context = await buildBriefContext('trap-session', worktree);

    expect(context).toContain('this session mans trap');
    expect(context.split('\n').filter((line: string) => line.includes('device'))).toEqual(expectedLines);
  });
});
