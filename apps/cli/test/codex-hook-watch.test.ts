import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { appendStatus, claimBait, enqueue, ensureLayout, listNotices, listTraps, signOnTrap, stowTrap, TrapStartingError, type TrapRegistration } from '@lobstah/core';
import type { LobstahHookTrustRefresh } from '../src/codex-hook-autotrust.js';
import { codexPluginFingerprint, createCodexHookWatch, pendingCodexTrapRestarts, rememberAutomaticPluginUpgrade } from '../src/codex-hook-watch.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-codex-hook-watch-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

function codexTrap(name: string, over: Partial<TrapRegistration> = {}): void {
  const worktree = path.join(home, name);
  fs.mkdirSync(worktree);
  const signed = signOnTrap({ worktree, cwd: worktree, repo: 'web', harness: 'codex', sessionId: `${name}-thread`, ttlMs: 60_000, ...over });
  if (!('ok' in signed)) throw new Error('unexpected hold');
}
const stale = () => listNotices(50).filter((n) => n.kind === 'codex-hooks-stale');

describe("when lobstah's Codex plugin changes", () => {
  it('refreshes trust for shared-server traps, and tells the helm once which TUI traps need a re-throw', async () => {
    codexTrap('server-trap', { codexServer: true });
    codexTrap('tui-trap');
    let plugin = 'v1';
    const refreshServerTrust = vi.fn(async () => {});
    const watch = createCodexHookWatch({ fingerprint: () => plugin, refreshServerTrust });
    const later = Date.now() + 60_000;
    expect(watch(later, () => {})).toBeUndefined();
    expect(watch(later, () => {})).toBeUndefined();
    plugin = 'v2';
    await watch(later, () => {});
    expect(refreshServerTrust.mock.calls.map(([trap]) => (trap as TrapRegistration).sessionId)).toEqual(['server-trap-thread']);
    expect(stale()).toHaveLength(1);
    expect(stale()[0]!.text).toContain('man throw');
    expect(watch(later, () => {})).toBeUndefined();
    expect(stale()).toHaveLength(1);
  });

  it('tries a failed refresh again on the next tick', async () => {
    codexTrap('server-trap', { codexServer: true });
    let plugin = 'v1';
    const refreshServerTrust = vi.fn().mockRejectedValueOnce(new Error('server starting')).mockResolvedValue(undefined);
    const watch = createCodexHookWatch({ fingerprint: () => plugin, refreshServerTrust });
    const later = Date.now() + 60_000;
    watch(later, () => {});
    plugin = 'v2';
    await watch(later, () => {});
    await watch(later, () => {});
    expect(refreshServerTrust).toHaveBeenCalledTimes(2);
    expect(watch(later, () => {})).toBeUndefined();
  });

  it('with auto-trust off, leaves TUI traps for a person to re-throw', async () => {
    codexTrap('tui-trap');
    let plugin = 'v1';
    const restartTrap = vi.fn(async () => {});
    const refreshLobstahTrust = vi.fn();
    const watch = createCodexHookWatch({ fingerprint: () => plugin, refreshServerTrust: async () => {}, trustHooksOnUpgrade: () => false, refreshLobstahTrust, restartTrap });
    const later = Date.now() + 60_000;
    watch(later, () => {});
    plugin = 'v2';
    await watch(later, () => {});
    expect(refreshLobstahTrust).not.toHaveBeenCalled();
    expect(restartTrap).not.toHaveBeenCalled();
    expect(stale()).toHaveLength(1);
  });
});

describe("when lobstah's Codex plugin changes with auto-trust on", () => {
  beforeEach(() => fs.writeFileSync(path.join(home, 'config.toml'), `[repos.web]\npath = ${JSON.stringify(home)}\n`));

  function busy(name: string): string {
    const trap = listTraps().find((t) => t.sessionId === `${name}-thread`)!;
    enqueue({ id: `${name}-job`, repo: 'web', for: `wt:${trap.trapId}`, brief: 'work' });
    claimBait(trap);
    return trap.trapId;
  }

  function autoTrustWatch(restartTrap: (trap: TrapRegistration) => Promise<void>, refreshLobstahTrust = vi.fn((): LobstahHookTrustRefresh => ({ outcome: 'refreshed', hooks: 7, configFile: 'config.toml' }))) {
    let plugin = 'v1';
    const watch = createCodexHookWatch({ fingerprint: () => plugin, refreshServerTrust: async () => {}, trustHooksOnUpgrade: () => true, refreshLobstahTrust, restartTrap });
    return { watch, refreshLobstahTrust, update: () => { plugin = 'v2'; } };
  }

  it('trusts the new hooks, re-throws idle TUI traps at once and a busy one once its catch ends, with an immediate waiting notice', async () => {
    codexTrap('idle-trap');
    codexTrap('busy-trap');
    codexTrap('server-trap', { codexServer: true });
    const busyTrapId = busy('busy-trap');
    const restartTrap = vi.fn(async (_trap: TrapRegistration) => {});
    const { watch, refreshLobstahTrust, update } = autoTrustWatch(restartTrap);
    const later = Date.now() + 60_000;
    watch(later, () => {});
    update();
    await watch(later, () => {});
    expect(refreshLobstahTrust).toHaveBeenCalledTimes(1);
    expect(stale()).toHaveLength(1);
    expect(stale()[0].text).toContain('dispatch busy-trap-job is still open');
    expect(restartTrap.mock.calls.map(([trap]) => trap.sessionId)).toEqual(['idle-trap-thread']);
    expect(Object.keys(pendingCodexTrapRestarts())).toEqual([busyTrapId]);
    watch(later, () => {});
    expect(restartTrap).toHaveBeenCalledTimes(1);
    appendStatus('busy-trap-job', 'work', 'done', 'finished');
    watch(later, () => {});
    expect(restartTrap.mock.calls.map(([trap]) => trap.sessionId)).toEqual(['idle-trap-thread', 'busy-trap-thread']);
    expect(pendingCodexTrapRestarts()).toEqual({});
  });

  it('drops a waiting restart once the trap signs off or comes back on the new plugin', async () => {
    codexTrap('busy-trap');
    const busyTrapId = busy('busy-trap');
    const restartTrap = vi.fn(async () => {});
    const { watch, update } = autoTrustWatch(restartTrap);
    const later = Date.now() + 60_000;
    watch(later, () => {});
    update();
    await watch(later, () => {});
    expect(Object.keys(pendingCodexTrapRestarts())).toEqual([busyTrapId]);
    stowTrap(busyTrapId, 'signed off');
    watch(later, () => {});
    expect(pendingCodexTrapRestarts()).toEqual({});
    expect(restartTrap).not.toHaveBeenCalled();
  });

  it('tells the helm when a restart fails, so a person can re-throw that trap', async () => {
    codexTrap('idle-trap');
    const { watch, update } = autoTrustWatch(async () => { throw new Error('Codex process 42 is still running'); });
    const later = Date.now() + 60_000;
    const log: string[] = [];
    watch(later, () => {});
    update();
    await watch(later, (line) => log.push(line));
    await vi.waitFor(() => expect(stale()).toHaveLength(1));
    expect(log.join('\n')).toContain('Codex process 42 is still running');
  });

  it('treats a reserved restart as already under way without a stale notice', async () => {
    codexTrap('idle-trap');
    const { watch, update } = autoTrustWatch(async () => { throw new TrapStartingError('reserved'); });
    const later = Date.now() + 60_000;
    const log: string[] = [];
    watch(later, () => {});
    update();
    await watch(later, line => log.push(line));
    await vi.waitFor(() => expect(log.join(' ')).toContain('already has a plugin-change restart under way'));
    expect(stale()).toHaveLength(0);
  });

  it('falls back to the stale notice when the trust rewrite fails', async () => {
    codexTrap('idle-trap');
    const restartTrap = vi.fn(async () => {});
    const { watch, update } = autoTrustWatch(restartTrap, vi.fn((): LobstahHookTrustRefresh => { throw new Error('config.toml is not valid TOML'); }));
    const later = Date.now() + 60_000;
    watch(later, () => {});
    update();
    await watch(later, () => {});
    expect(restartTrap).not.toHaveBeenCalled();
    expect(stale()).toHaveLength(1);
  });
});

describe("lobstah's Codex plugin fingerprint", () => {
  it('leaves running traps on their plugin after an automatic upgrade', async () => {
    codexTrap('tui-trap');
    const codexHome = path.join(home, 'codex');
    const root = path.join(codexHome, 'plugins', 'cache', 'lobstah', 'lobstah', '0.8.27');
    fs.mkdirSync(path.join(root, '.codex-plugin'), { recursive: true });
    fs.writeFileSync(path.join(codexHome, 'config.toml'), '[plugins."lobstah@lobstah"]\nenabled = true\n');
    fs.writeFileSync(path.join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'lobstah', version: '0.8.27' }));
    fs.writeFileSync(path.join(home, 'codex-plugin-fingerprint'), 'previous-plugin');
    const env = { CODEX_HOME: codexHome };
    const restartTrap = vi.fn(async () => {});
    rememberAutomaticPluginUpgrade({ env });
    const watch = createCodexHookWatch({ fingerprint: () => codexPluginFingerprint({ env }), restartTrap, trustHooksOnUpgrade: () => true });
    await watch(Date.now() + 60_000, () => {});
    expect(restartTrap).not.toHaveBeenCalled();
    expect(listTraps()).toHaveLength(1);
    expect(pendingCodexTrapRestarts()).toEqual({});
    expect(stale()).toHaveLength(0);
  });

  it("fingerprints the plugin's files, so any change to them shows", () => {
    const codexHome = path.join(home, 'codex');
    const root = path.join(codexHome, 'plugins', 'cache', 'lobstah', 'lobstah', '0.8.7');
    fs.mkdirSync(path.join(root, '.codex-plugin'), { recursive: true });
    fs.mkdirSync(path.join(root, 'skills', 'trap'), { recursive: true });
    fs.writeFileSync(path.join(codexHome, 'config.toml'), '[plugins."lobstah@lobstah"]\nenabled = true\n');
    fs.writeFileSync(path.join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'lobstah', version: '0.8.7' }));
    fs.writeFileSync(path.join(root, 'skills', 'trap', 'SKILL.md'), 'one');
    const env = { CODEX_HOME: codexHome };
    const before = codexPluginFingerprint({ env });
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    expect(codexPluginFingerprint({ env })).toBe(before);
    fs.writeFileSync(path.join(root, 'skills', 'trap', 'SKILL.md'), 'two');
    expect(codexPluginFingerprint({ env })).not.toBe(before);
    expect(codexPluginFingerprint({ env: { CODEX_HOME: path.join(home, 'none') } })).toBeUndefined();
  });
});
