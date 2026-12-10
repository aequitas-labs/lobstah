import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  atomicRenameSync, hasOpenCatch, listTraps, lobstahHome, lobstahVersion, postNotice, reserveAutomaticUpgrade, uniqueTempPath,
} from '@lobstah/core';
import { rememberAutomaticPluginUpgrade } from './codex-hook-watch.js';
import { installedClaudePlugin, installedCodexPlugin } from './plugin-version.js';
import { activeDispatchCount, awaitHeartbeat, readHeartbeat } from './restart.js';
import { installService, restartService, serviceInstalled } from './service.js';
import { backupUpgradePaths, globalPackageLink, type UpgradeBackup } from './upgrade-backup.js';
import { commandText, gatherUpgradeFacts, packageVersion, upgradeDeps, upgradeLobstah, type ShellCommand, type UpgradeFacts } from './upgrade.js';

export const DAILY_UPGRADE_CHECK_MS = 24 * 60 * 60_000;

export interface AutomaticUpgradeState {
  checkedAt?: number;
  available?: string;
  attempted?: string;
  failure?: string;
}

const stateFile = (): string => path.join(lobstahHome(), 'automatic-upgrade.json');

export function readAutomaticUpgradeState(): AutomaticUpgradeState {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as AutomaticUpgradeState;
  } catch {
    return {};
  }
}

export function writeAutomaticUpgradeState(state: AutomaticUpgradeState): void {
  fs.mkdirSync(lobstahHome(), { recursive: true });
  const tmp = uniqueTempPath(stateFile());
  fs.writeFileSync(tmp, JSON.stringify(state));
  atomicRenameSync(tmp, stateFile());
}

function stableVersion(version: string): number[] | undefined {
  return /^\d+\.\d+\.\d+$/.test(version) ? version.split('.').map(Number) : undefined;
}

export function newerWithinMajor(current: string, published: string): boolean {
  const before = stableVersion(current);
  const after = stableVersion(published);
  if (!before || !after || before[0] !== after[0]) return false;
  return after[1]! > before[1]! || (after[1] === before[1] && after[2]! > before[2]!);
}

async function publishedVersion(): Promise<string> {
  const response = await fetch('https://registry.npmjs.org/lobstah/latest', { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`npm registry returned ${response.status}`);
  const release = await response.json() as { version?: string };
  if (!release.version || !stableVersion(release.version)) throw new Error('npm registry did not return a stable lobstah version');
  return release.version;
}

export interface AutomaticUpgradeDeps {
  currentVersion(): string;
  supported(): boolean;
  readState(): AutomaticUpgradeState;
  writeState(state: AutomaticUpgradeState): void;
  publishedVersion(): Promise<string>;
  busy(): boolean;
  reserve(now: number): (() => void) | undefined;
  upgrade(version: string): Promise<void>;
  notice(before: string, after: string, url: string): void;
  restart(): Promise<void>;
}

export function createAutomaticUpgradeWatch(overrides: Partial<AutomaticUpgradeDeps> = {}): (now: number, log: (message: string) => void) => Promise<void> {
  const scriptPath = process.argv[1] ?? '';
  let upgradedEntry = scriptPath;
  const deps: AutomaticUpgradeDeps = {
    currentVersion: lobstahVersion,
    supported: () => serviceInstalled('daemon') && gatherUpgradeFacts({ scriptPath, cliVersion: lobstahVersion(), force: false }).cli.kind === 'package',
    readState: readAutomaticUpgradeState,
    writeState: writeAutomaticUpgradeState,
    publishedVersion,
    busy: () => activeDispatchCount() > 0 || listTraps().some((trap) => hasOpenCatch(trap) || !!trap.hostedCatch),
    reserve: reserveAutomaticUpgrade,
    upgrade: async (version) => {
      const facts = gatherUpgradeFacts({ scriptPath, cliVersion: lobstahVersion(), force: false });
      upgradedEntry = await installAutomaticUpgrade(facts, version, scriptPath);
    },
    notice: (before, after, url) => {
      postNotice({ kind: 'lobstah-upgraded', text: `lobstah upgraded ${before} → ${after}; what's new: ${url}`, url, dedupeKey: `lobstah-upgraded-${after}` });
    },
    restart: () => restartUpgradedDaemon(upgradedEntry),
    ...overrides,
  };
  let running = false;
  let supported: boolean | undefined;
  return async (now, log) => {
    if (running) return;
    running = true;
    try {
      if (!(supported ??= deps.supported())) return;
      let state = deps.readState();
      const current = deps.currentVersion();
      if (state.checkedAt === undefined || now - state.checkedAt >= DAILY_UPGRADE_CHECK_MS) {
        state = { ...state, checkedAt: now, available: undefined, attempted: undefined };
        deps.writeState(state);
        try {
          state.available = await deps.publishedVersion();
          deps.writeState(state);
        } catch (error) {
          state.failure = error instanceof Error ? error.message : String(error);
          deps.writeState(state);
          log(`automatic upgrade check failed: ${state.failure}`);
          return;
        }
      }
      const version = state.available;
      if (!version || !newerWithinMajor(current, version) || state.attempted === version || deps.busy()) return;
      const release = deps.reserve(now);
      if (!release) return;
      try {
        if (deps.busy()) return;
        state = { ...state, attempted: version };
        deps.writeState(state);
        await deps.upgrade(version);
        state = { ...state, failure: undefined };
        deps.writeState(state);
        const url = `https://github.com/aequitas-labs/lobstah/releases/tag/v${version}`;
        deps.notice(current, version, url);
        log(`lobstah upgraded ${current} → ${version}`);
        await deps.restart();
      } catch (error) {
        state.failure = error instanceof Error ? error.message : String(error);
        deps.writeState(state);
        log(`automatic upgrade failed: ${state.failure}`);
      } finally {
        release();
      }
    } finally {
      running = false;
    }
  };
}

function cliLauncher(): string | undefined {
  return (process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, 'lobstah')).find((file) => {
    try { fs.accessSync(file, fs.constants.X_OK); return true; }
    catch { return false; }
  });
}

function pluginBackupPaths(): string[] {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
  return [
    path.join(claudeHome, 'plugins', 'installed_plugins.json'),
    path.join(claudeHome, 'plugins', 'cache', 'lobstah'),
    path.join(codexHome, 'plugins', 'cache', 'lobstah'),
    path.join(codexHome, 'config.toml'),
  ];
}

export interface AutomaticInstallDeps {
  backup(paths: readonly string[]): UpgradeBackup;
  run(command: ShellCommand): Promise<boolean>;
  pluginVersion(harness: 'claude' | 'codex'): string | undefined;
  rememberPlugin(): void;
  launcher(): string | undefined;
}

export async function installAutomaticUpgrade(facts: UpgradeFacts, version: string, scriptPath: string, overrides: Partial<AutomaticInstallDeps> = {}): Promise<string> {
  if (!newerWithinMajor(facts.cliVersion, version)) throw new Error(`Automatic upgrades must stay within major version ${facts.cliVersion.split('.')[0]}.`);
  if (facts.cli.kind !== 'package') throw new Error('Automatic upgrades require a package-manager install.');
  if (facts.plugins.some((plugin) => !plugin.updateCommands)) throw new Error('A plugin command is missing. Run `lobstah upgrade` in a terminal.');
  const deps: AutomaticInstallDeps = {
    backup: backupUpgradePaths,
    run: runUpgradeCommand,
    pluginVersion: (harness) => harness === 'claude' ? installedClaudePlugin({ env: { ...process.env, CLAUDE_PLUGIN_ROOT: undefined } })?.version : installedCodexPlugin()?.version,
    rememberPlugin: rememberAutomaticPluginUpgrade,
    launcher: cliLauncher,
    ...overrides,
  };
  const packageRoot = facts.cli.packageRoot;
  const packageLink = globalPackageLink(packageRoot);
  const launcher = deps.launcher();
  const backup = deps.backup([packageRoot, ...(packageLink !== packageRoot ? [packageLink] : []), ...(launcher ? [launcher] : []), ...pluginBackupPaths()]);
  try {
    const report = await upgradeLobstah({ ...facts, automaticVersion: version, interactive: false }, { dryRun: false }, {
      ...upgradeDeps(scriptPath), run: deps.run, installedCliVersion: () => packageVersion(packageLink), installedPluginVersion: deps.pluginVersion,
    });
    if (report.failed) throw new Error(report.lines.join('\n'));
    if (packageVersion(packageLink) !== version) throw new Error(`The installer did not install lobstah ${version}.`);
    for (const plugin of facts.plugins) {
      const installed = deps.pluginVersion(plugin.harness);
      if (!installed || installed.split('.')[0] !== version.split('.')[0]) throw new Error(`${plugin.harness} plugin must stay within major version ${version.split('.')[0]}.`);
    }
    const entry = path.join(fs.realpathSync(packageLink), 'dist', 'main.js');
    deps.rememberPlugin();
    backup.discard();
    return entry;
  } catch (error) {
    try {
      backup.restore();
      backup.discard();
    } catch (restoreError) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; could not restore the previous install: ${String(restoreError)}`);
    }
    throw error;
  }
}

function runUpgradeCommand(command: ShellCommand): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, command.args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60_000, shell: process.platform === 'win32' });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4000);
    });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(true) : reject(new Error(`${commandText(command)} failed: ${output.trim() || `exit ${code}`}`)));
  });
}

function restartUpgradedDaemon(entry: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '__upgrade-restart'], { detached: true, stdio: 'inherit', env: process.env });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Daemon restart exited with ${code}. Run \`lobstah daemon restart\`.`)));
    child.unref();
  });
}

export interface AutomaticRestartDeps {
  platform: NodeJS.Platform;
  install(): { loaded: boolean; detail: string };
  restart(): { ok: boolean; out: string };
  heartbeat(): Promise<boolean>;
}

export async function restartAutomaticUpgradeDaemon(overrides: Partial<AutomaticRestartDeps> = {}): Promise<void> {
  const startedAt = Date.now();
  const previousPid = readHeartbeat()?.pid;
  const deps: AutomaticRestartDeps = {
    platform: process.platform,
    install: () => installService('daemon'),
    restart: () => restartService('daemon'),
    heartbeat: async () => (await awaitHeartbeat(startedAt, previousPid))?.version === lobstahVersion(),
    ...overrides,
  };
  try {
    const install = deps.install();
    if (!install.loaded) throw new Error(install.detail);
    if (deps.platform !== 'darwin') {
      const restart = deps.restart();
      if (!restart.ok) throw new Error(restart.out);
    }
    if (!await deps.heartbeat()) throw new Error('The upgraded daemon did not report in. Run `lobstah daemon restart`.');
  } catch (error) {
    writeAutomaticUpgradeState({ ...readAutomaticUpgradeState(), failure: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
