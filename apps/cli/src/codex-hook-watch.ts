import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  endHarnessProcess, hasOpenCatch, listTraps, loadConfig, lobstahHome, postNotice, readTrap, stowTrap, trapLabel, trapRepoLabel,
  TrapStartingError, type TrapRegistration,
} from '@lobstah/core';
import { refreshLobstahCodexHookTrust, trustHooksOnUpgradeChoice, type LobstahHookTrustRefresh } from './codex-hook-autotrust.js';
import { listCodexHooks } from './codex-hook-list.js';
import { trustForCodexServer } from './codex-server.js';
import { installedCodexPlugin } from './plugin-version.js';

const FINGERPRINT_FILE = 'codex-plugin-fingerprint';
const PENDING_RESTARTS_FILE = 'codex-hook-restarts.json';

export function codexPluginFingerprint(opts: { env?: NodeJS.ProcessEnv; home?: string } = {}): string | undefined {
  const plugin = installedCodexPlugin(opts);
  if (!plugin) return undefined;
  const hash = createHash('sha256').update(plugin.version);
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) hash.update(path.relative(plugin.root, file)).update('\0').update(fs.readFileSync(file)).update('\0');
    }
  };
  walk(plugin.root);
  return hash.digest('hex');
}

type PluginChangedAtByTrap = Record<string, string>;

const pendingRestartsFile = (): string => path.join(lobstahHome(), PENDING_RESTARTS_FILE);

export function rememberAutomaticPluginUpgrade(opts: { env?: NodeJS.ProcessEnv; home?: string } = {}): void {
  const fingerprint = codexPluginFingerprint(opts);
  if (fingerprint) fs.writeFileSync(path.join(lobstahHome(), FINGERPRINT_FILE), fingerprint);
  fs.rmSync(pendingRestartsFile(), { force: true });
}

export function pendingCodexTrapRestarts(): PluginChangedAtByTrap {
  try {
    return JSON.parse(fs.readFileSync(pendingRestartsFile(), 'utf8')) as PluginChangedAtByTrap;
  } catch {
    return {};
  }
}

function writePendingRestarts(pending: PluginChangedAtByTrap): void {
  if (Object.keys(pending).length === 0) fs.rmSync(pendingRestartsFile(), { force: true });
  else fs.writeFileSync(pendingRestartsFile(), JSON.stringify(pending));
}

const restartableNow = (trap: TrapRegistration): boolean => !hasOpenCatch(trap) && !trap.hostedCatch;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface CodexHookWatchDeps {
  fingerprint?: () => string | undefined;
  refreshServerTrust?: (trap: TrapRegistration) => Promise<void>;
  trustHooksOnUpgrade?: () => boolean;
  refreshLobstahTrust?: () => LobstahHookTrustRefresh;
  restartTrap?: (trap: TrapRegistration) => Promise<void>;
}

export function createCodexHookWatch(deps: CodexHookWatchDeps = {}): (now: number, log: (message: string) => void) => Promise<void> | undefined {
  let running = false;
  const restarting = new Set<string>();

  const restartWaitingTraps = (log: (message: string) => void): void => {
    const pending = pendingCodexTrapRestarts();
    let changed = false;
    for (const [trapId, pluginChangedAt] of Object.entries(pending)) {
      if (restarting.has(trapId)) continue;
      const trap = readTrap(trapId);
      const alreadyOnNewPlugin = !trap || Date.parse(trap.signedOnAt) >= Date.parse(pluginChangedAt);
      if (!alreadyOnNewPlugin && !restartableNow(trap)) {
        postNotice({
          kind: 'codex-hooks-stale',
          text: `Codex refuses lobstah's hooks in ${trapRepoLabel(trap)} since the plugin changed. It is waiting on a plugin-change restart because ${trap.hostedCatch ? `its hosted catch ${trap.hostedCatch} is open` : `dispatch ${trap.claimed} is still open`}. Check its session; the helm chooses when to restart it.`,
          refId: trap.claimed ?? trap.trapId,
          repo: trap.repo,
          grounds: trap.configured?.grounds,
          dedupeKey: `codex-hooks-waiting-${trapId}-${pluginChangedAt}`,
        });
        continue;
      }
      delete pending[trapId];
      changed = true;
      if (alreadyOnNewPlugin) continue;
      restarting.add(trapId);
      void (deps.restartTrap ?? restartOnNewPlugin)(trap)
        .then(() => log(`restarted Codex trap ${trapLabel(trap)} on lobstah's updated plugin`))
        .catch((error: unknown) => {
          if (error instanceof TrapStartingError) {
            log(`Codex trap ${trapLabel(trap)} already has a plugin-change restart under way`);
            return;
          }
          log(`could not restart Codex trap ${trapLabel(trap)} on lobstah's updated plugin: ${errorText(error)}`);
          postStaleHooksNotice([trap], `${trapId}-${pluginChangedAt}`);
        })
        .finally(() => restarting.delete(trapId));
    }
    if (changed) writePendingRestarts(pending);
  };

  return (now, log) => {
    if (running) return undefined;
    restartWaitingTraps(log);
    const current = (deps.fingerprint ?? codexPluginFingerprint)();
    if (!current) return undefined;
    const file = path.join(lobstahHome(), FINGERPRINT_FILE);
    let known: string | undefined;
    try {
      known = fs.readFileSync(file, 'utf8');
    } catch {
    }
    if (known === current) return undefined;
    if (known === undefined) {
      fs.writeFileSync(file, current);
      return undefined;
    }
    const changedAt = now;
    const traps = listTraps().filter((trap) => trap.harness === 'codex' && Date.parse(trap.signedOnAt) < changedAt);
    running = true;
    return (async () => {
      const lobstahHooksTrusted = (deps.trustHooksOnUpgrade ?? (() => trustHooksOnUpgradeChoice() === true))() && trustLobstahHooks(deps, log);
      let refreshed = true;
      for (const trap of traps.filter((t) => t.codexServer)) {
        try {
          await (deps.refreshServerTrust ?? refreshServerTrust)(trap);
          log(`lobstah's Codex plugin changed: refreshed hook trust for trap ${trap.name ?? trap.trapId} on the shared server`);
        } catch (error) {
          refreshed = false;
          log(`could not refresh hook trust for trap ${trap.name ?? trap.trapId}, will retry: ${errorText(error)}`);
        }
      }
      const stuck = traps.filter((t) => !t.codexServer);
      if (stuck.length && lobstahHooksTrusted) {
        const pending = pendingCodexTrapRestarts();
        for (const trap of stuck) pending[trap.trapId] ??= new Date(changedAt).toISOString();
        writePendingRestarts(pending);
        log(`lobstah's Codex plugin changed: restarting ${stuck.length} trap(s) in their own Codex TUI on the new plugin, each once it is idle`);
        restartWaitingTraps(log);
      } else if (stuck.length) {
        postStaleHooksNotice(stuck, current.slice(0, 16));
        log(`lobstah's Codex plugin changed: ${stuck.length} trap(s) in their own Codex TUI need a re-throw for their hooks to run`);
      }
      if (refreshed) fs.writeFileSync(file, current);
    })().finally(() => {
      running = false;
    });
  };
}

function trustLobstahHooks(deps: CodexHookWatchDeps, log: (message: string) => void): boolean {
  try {
    const refresh = (deps.refreshLobstahTrust ?? refreshLobstahCodexHookTrust)();
    if (refresh.outcome === 'refreshed') log(`lobstah's Codex plugin changed: trusted its ${refresh.hooks} hooks in ${refresh.configFile}${refresh.backup ? ` (backup: ${refresh.backup})` : ''}`);
    return refresh.outcome !== 'no-plugin';
  } catch (error) {
    log(`could not trust lobstah's updated Codex hooks: ${errorText(error)}`);
    return false;
  }
}

function postStaleHooksNotice(traps: readonly TrapRegistration[], dedupeSuffix: string): void {
  postNotice({
    kind: 'codex-hooks-stale',
    text:
      `lobstah's Codex plugin changed, so Codex now refuses lobstah's hooks in ${traps.map(trapRepoLabel).join(', ')}: ` +
      `they were trusted for the old plugin when they started. They can't park or report liveness until restarted. ` +
      `Restore each with \`lobstah stow --wt <id>\`, then \`lobstah man throw <name>\`: the re-throw resumes the same thread with trust for the new plugin.`,
    dedupeKey: `codex-hooks-stale-${dedupeSuffix}`,
  });
}

async function refreshServerTrust(trap: TrapRegistration): Promise<void> {
  trustForCodexServer(trap.worktree, trap.trapId, await listCodexHooks(trap.worktree));
}

export async function restartOnNewPlugin(trap: TrapRegistration): Promise<void> {
  stowTrap(trap.trapId, "restarting on lobstah's updated Codex plugin");
  if (trap.harnessProcess && (await endHarnessProcess(trap.harnessProcess)) === 'survived') {
    throw new Error(`Codex process ${trap.harnessProcess.pid} is still running`);
  }
  const { throwTrap } = await import('./throw.js');
  await throwTrap({ cfg: loadConfig(), address: `wt:${trap.trapId}`, stopStale: true });
}
