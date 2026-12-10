import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureLayout, listNotices, postNotice } from '@lobstah/core';
import {
  createAutomaticUpgradeWatch, DAILY_UPGRADE_CHECK_MS, installAutomaticUpgrade, newerWithinMajor,
  readAutomaticUpgradeState, writeAutomaticUpgradeState, type AutomaticUpgradeDeps, restartAutomaticUpgradeDaemon,
} from '../src/automatic-upgrade.js';
import { backupUpgradePaths, globalPackageLink } from '../src/upgrade-backup.js';
import { packageVersion, type ShellCommand, type UpgradeFacts } from '../src/upgrade.js';
import { automaticUpgradeRow } from '../src/doctor.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const priorHome = process.env.LOBSTAH_HOME;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-auto-upgrade-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  if (priorHome === undefined) delete process.env.LOBSTAH_HOME;
  else process.env.LOBSTAH_HOME = priorHome;
  removeTempDir(home);
});

function recordingDeps(overrides: Partial<AutomaticUpgradeDeps> = {}): AutomaticUpgradeDeps {
  return {
    currentVersion: () => '0.8.26', supported: () => true,
    readState: readAutomaticUpgradeState, writeState: writeAutomaticUpgradeState,
    publishedVersion: vi.fn(async () => '0.8.27'), busy: () => false, reserve: () => () => {},
    upgrade: vi.fn(async () => {}), restart: vi.fn(async () => {}),
    notice: (before, after, url) => { postNotice({ kind: 'lobstah-upgraded', text: `lobstah upgraded ${before} → ${after}; what's new: ${url}`, url }); },
    ...overrides,
  };
}

const quietLog = (): void => {};

describe('daily automatic upgrades', () => {
  it('checks once in 24 hours, including across daemon restarts', async () => {
    const deps = recordingDeps({ publishedVersion: vi.fn(async () => '0.8.26') });
    await createAutomaticUpgradeWatch(deps)(0, quietLog);
    await createAutomaticUpgradeWatch(deps)(DAILY_UPGRADE_CHECK_MS - 1, quietLog);
    expect(deps.publishedVersion).toHaveBeenCalledOnce();
    await createAutomaticUpgradeWatch(deps)(DAILY_UPGRADE_CHECK_MS, quietLog);
    expect(deps.publishedVersion).toHaveBeenCalledTimes(2);
  });

  it('defers busy dispatches and retries the cached release at the next quiet pass', async () => {
    let busy = true;
    const deps = recordingDeps({ busy: () => busy });
    const watch = createAutomaticUpgradeWatch(deps);
    await watch(0, quietLog);
    expect(deps.upgrade).not.toHaveBeenCalled();
    busy = false;
    await watch(5000, quietLog);
    expect(deps.publishedVersion).toHaveBeenCalledOnce();
    expect(deps.upgrade).toHaveBeenCalledWith('0.8.27');
    expect(deps.restart).toHaveBeenCalledOnce();
  });

  it('waits for the heavy reservation, then upgrades without another publication check', async () => {
    const release = vi.fn();
    let heavy = true;
    const deps = recordingDeps({ reserve: () => heavy ? undefined : release });
    const watch = createAutomaticUpgradeWatch(deps);
    await watch(0, quietLog);
    expect(deps.upgrade).not.toHaveBeenCalled();
    heavy = false;
    await watch(5000, quietLog);
    expect(deps.upgrade).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(deps.publishedVersion).toHaveBeenCalledOnce();
  });

  it.each(['1.0.0', '0.8.25', '0.8.27-beta.1', 'invalid'])('does not automatically install %s', async (published) => {
    const deps = recordingDeps({ publishedVersion: async () => published });
    await createAutomaticUpgradeWatch(deps)(0, quietLog);
    expect(deps.upgrade).not.toHaveBeenCalled();
    expect(deps.restart).not.toHaveBeenCalled();
  });

  it('allows minor releases within the current major', () => {
    expect(newerWithinMajor('0.8.26', '0.9.0')).toBe(true);
    expect(newerWithinMajor('1.9.0', '1.10.0')).toBe(true);
    expect(newerWithinMajor('0.8.26-dev', '0.8.27')).toBe(false);
  });

  it('posts the release notice before restarting', async () => {
    const deps = recordingDeps({ restart: vi.fn(async () => {
      const notice = listNotices(20).find((item) => item.kind === 'lobstah-upgraded');
      expect(notice?.text).toBe("lobstah upgraded 0.8.26 → 0.8.27; what's new: https://github.com/aequitas-labs/lobstah/releases/tag/v0.8.27");
      expect(notice?.url).toBe('https://github.com/aequitas-labs/lobstah/releases/tag/v0.8.27');
    }) });
    await createAutomaticUpgradeWatch(deps)(0, quietLog);
    expect(deps.restart).toHaveBeenCalledOnce();
  });

  it('records failed checks and waits a day before contacting the registry again', async () => {
    const deps = recordingDeps({ publishedVersion: vi.fn(async () => { throw new Error('Registry unavailable'); }) });
    await createAutomaticUpgradeWatch(deps)(0, quietLog);
    await createAutomaticUpgradeWatch(deps)(5000, quietLog);
    expect(deps.publishedVersion).toHaveBeenCalledOnce();
    expect(readAutomaticUpgradeState().failure).toBe('Registry unavailable');
    expect(deps.upgrade).not.toHaveBeenCalled();
  });

  it('records installation failures without restarting, posting a notice or retrying each tick', async () => {
    const release = vi.fn();
    const deps = recordingDeps({ reserve: () => release, upgrade: vi.fn(async () => { throw new Error('npm permission denied'); }) });
    const watch = createAutomaticUpgradeWatch(deps);
    await watch(0, quietLog);
    await watch(5000, quietLog);
    expect(deps.upgrade).toHaveBeenCalledOnce();
    expect(deps.restart).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(listNotices(20)).toHaveLength(0);
    expect(readAutomaticUpgradeState().failure).toBe('npm permission denied');
    expect(automaticUpgradeRow()).toEqual({
      check: 'automatic upgrade', status: 'warn', detail: 'npm permission denied Run `lobstah upgrade` to retry now.',
    });
    await watch(DAILY_UPGRADE_CHECK_MS, quietLog);
    expect(deps.upgrade).toHaveBeenCalledTimes(2);
  });

  it('clears a previous failure after a successful install', async () => {
    writeAutomaticUpgradeState({ failure: 'old error' });
    await createAutomaticUpgradeWatch(recordingDeps())(0, quietLog);
    expect(readAutomaticUpgradeState().failure).toBeUndefined();
  });

  it('does not race two checks or installs', async () => {
    let finish: ((version: string) => void) | undefined;
    const deps = recordingDeps({ publishedVersion: vi.fn(() => new Promise<string>((resolve) => { finish = resolve; })) });
    const watch = createAutomaticUpgradeWatch(deps);
    const first = watch(0, quietLog);
    await watch(0, quietLog);
    finish!('0.8.27');
    await first;
    expect(deps.publishedVersion).toHaveBeenCalledOnce();
    expect(deps.upgrade).toHaveBeenCalledOnce();
  });

  it('does not check source checkouts or unmanaged daemons', async () => {
    const deps = recordingDeps({ supported: () => false });
    await createAutomaticUpgradeWatch(deps)(0, quietLog);
    expect(deps.publishedVersion).not.toHaveBeenCalled();
  });
});

function installedPackage(root: string, version: string): void {
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'lobstah', version }));
  fs.writeFileSync(path.join(root, 'dist', 'main.js'), version);
}

function packageFacts(root: string): UpgradeFacts {
  return {
    cliVersion: '0.8.26', cli: { kind: 'package', manager: 'npm', packageRoot: root }, plugins: [],
    daemonRestartRefusal: undefined, trustHooksOnUpgrade: true, interactive: false,
  };
}

describe('automatic installation rollback', () => {
  it('restores an install removed by a failed package-manager command', async () => {
    const root = path.join(home, 'node_modules', 'lobstah');
    installedPackage(root, '0.8.26');
    const run = vi.fn(async () => { fs.rmSync(root, { recursive: true }); return false; });
    await expect(installAutomaticUpgrade(packageFacts(root), '0.8.27', path.join(root, 'dist', 'main.js'), {
      backup: () => backupUpgradePaths([root]), run, launcher: () => undefined,
    })).rejects.toThrow('failed');
    expect(packageVersion(root)).toBe('0.8.26');
    expect(fs.readFileSync(path.join(root, 'dist', 'main.js'), 'utf8')).toBe('0.8.26');
    expect(run).toHaveBeenCalledOnce();
  });

  it('pins the exact checked version and restores the CLI if a plugin fails', async () => {
    const root = path.join(home, 'node_modules', 'lobstah');
    installedPackage(root, '0.8.26');
    const facts = packageFacts(root);
    facts.plugins = [{ harness: 'claude', version: '0.8.26', updateCommands: [{ file: 'claude', args: ['plugin', 'update', 'lobstah@lobstah'] }] }];
    const run = vi.fn(async (command: ShellCommand) => {
      if (command.file === 'npm') { installedPackage(root, '0.8.27'); return true; }
      throw new Error('plugin download failed');
    });
    await expect(installAutomaticUpgrade(facts, '0.8.27', path.join(root, 'dist', 'main.js'), {
      backup: () => backupUpgradePaths([root]), run, launcher: () => undefined,
    })).rejects.toThrow('plugin download failed');
    expect(run.mock.calls[0]![0]).toEqual({ file: 'npm', args: ['install', '-g', 'lobstah@0.8.27'] });
    expect(packageVersion(root)).toBe('0.8.26');
  });

  it('verifies the new CLI and leaves Codex trap restarts out of the automatic path', async () => {
    const root = path.join(home, 'node_modules', 'lobstah');
    installedPackage(root, '0.8.26');
    const rememberPlugin = vi.fn();
    const entry = await installAutomaticUpgrade(packageFacts(root), '0.8.27', path.join(root, 'dist', 'main.js'), {
      backup: () => backupUpgradePaths([root]), run: async () => { installedPackage(root, '0.8.27'); return true; },
      launcher: () => undefined, rememberPlugin,
    });
    expect(entry).toBe(fs.realpathSync(path.join(root, 'dist', 'main.js')));
    expect(rememberPlugin).toHaveBeenCalledOnce();
    expect(packageVersion(root)).toBe('0.8.27');
  });

  it('restores both a pnpm package and its global link and launcher without a network rollback', () => {
    const modules = path.join(home, 'node_modules');
    const root = path.join(modules, '.pnpm', 'lobstah@0.8.26', 'node_modules', 'lobstah');
    const link = path.join(modules, 'lobstah');
    const bin = path.join(home, 'bin', 'lobstah');
    installedPackage(root, '0.8.26');
    fs.symlinkSync(root, link, 'junction');
    fs.mkdirSync(path.dirname(bin));
    fs.writeFileSync(bin, 'old launcher');
    expect(globalPackageLink(root)).toBe(path.join(fs.realpathSync(modules), 'lobstah'));
    const backup = backupUpgradePaths([root, link, bin]);
    fs.rmSync(root, { recursive: true });
    fs.unlinkSync(link);
    fs.symlinkSync(path.join(modules, 'new-install'), link, 'junction');
    fs.writeFileSync(bin, 'new launcher');
    backup.restore();
    backup.discard();
    expect(fs.realpathSync(link)).toBe(fs.realpathSync(root));
    expect(packageVersion(link)).toBe('0.8.26');
    expect(fs.readFileSync(bin, 'utf8')).toBe('old launcher');
  });
});

describe('upgraded daemon service', () => {
  it.each(['darwin', 'linux'] as const)('reloads the installed entry and verifies a new daemon on %s', async (platform) => {
    const install = vi.fn(() => ({ loaded: true, detail: '' }));
    const restart = vi.fn(() => ({ ok: true, out: '' }));
    const heartbeat = vi.fn(async () => true);
    await restartAutomaticUpgradeDaemon({ platform, install, restart, heartbeat });
    expect(install).toHaveBeenCalledOnce();
    expect(restart).toHaveBeenCalledTimes(platform === 'linux' ? 1 : 0);
    expect(heartbeat).toHaveBeenCalledOnce();
  });

  it('records service restart failures for doctor', async () => {
    await expect(restartAutomaticUpgradeDaemon({
      platform: 'linux', install: () => ({ loaded: true, detail: '' }),
      restart: () => ({ ok: false, out: 'systemctl restart failed' }), heartbeat: async () => true,
    })).rejects.toThrow('systemctl restart failed');
    expect(readAutomaticUpgradeState().failure).toBe('systemctl restart failed');
  });
});
