import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { COMPILED_BINARY, lobstahHome, onPath, readTrap, trapLabel } from '@lobstah/core';
import { codexPluginInstallCommands } from './codex-plugin-install.js';
import {
  askTrustHooksOnUpgradeOnce, refreshLobstahCodexHookTrust, saveTrustHooksOnUpgrade, trustHooksOnUpgradeChoice, TRUST_HOOKS_QUESTION,
  type LobstahHookTrustRefresh,
} from './codex-hook-autotrust.js';
import { createCodexHookWatch, pendingCodexTrapRestarts, restartOnNewPlugin } from './codex-hook-watch.js';
import { confirm } from './grants-cli.js';
import { installedClaudePlugin, installedCodexPlugin, UPDATE_COMMAND, type InstalledPlugin, type PluginHarness } from './plugin-version.js';
import { activeDispatchCounts, awaitHeartbeat, readHeartbeat, restartRefusal, RESTART_WAIT_MS } from './restart.js';
import { restartService, serviceInstalled } from './service.js';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface ShellCommand {
  file: string;
  args: string[];
}

export type CliInstall =
  | { kind: 'package'; manager: PackageManager; packageRoot: string }
  | { kind: 'standalone-binary' }
  | { kind: 'source-checkout'; packageRoot: string }
  | { kind: 'unrecognized'; packageRoot: string };

export interface CliLocation {
  compiledBinary: boolean;
  packageRoot: string;
}

export interface InstalledPluginFacts {
  harness: PluginHarness;
  version: string;
  updateCommands: ShellCommand[] | undefined;
}

export interface UpgradeFacts {
  cliVersion: string;
  cli: CliInstall;
  plugins: InstalledPluginFacts[];
  daemonRestartRefusal: string | undefined;
  trustHooksOnUpgrade: boolean | undefined;
  interactive: boolean;
  automaticVersion?: string;
}

export type UpgradeTarget = 'cli' | 'claudePlugin' | 'codexPlugin' | 'codexHooks' | 'codexTraps' | 'daemon';

export type UpgradeStep =
  | { kind: 'install-cli'; target: 'cli'; manager: PackageManager; command: ShellCommand }
  | { kind: 'update-plugin'; target: UpgradeTarget; harness: PluginHarness; version: string; commands: ShellCommand[] }
  | { kind: 'trust-codex-hooks'; target: 'codexHooks'; askFirst: boolean }
  | { kind: 'restart-daemon'; target: 'daemon' }
  | { kind: 'skip'; target: UpgradeTarget; reason: string };

export type CodexHookTrustResult = LobstahHookTrustRefresh | { outcome: 'failed'; error: string };

export interface CodexHooksRefresh {
  trust: CodexHookTrustResult;
  restarted: string[];
  notRestarted: string[];
  waitingForCatch: string[];
}

export type DaemonRestart = { outcome: 'restarted'; version: string | undefined } | { outcome: 'failed'; detail: string };

export interface UpgradeDeps {
  run: (command: ShellCommand) => boolean | Promise<boolean>;
  installedCliVersion: () => string | undefined;
  installedPluginVersion: (harness: PluginHarness) => string | undefined;
  codexPluginCommands: (version: string) => ShellCommand[] | undefined;
  askTrustHooks: () => boolean;
  refreshCodexHooks: () => Promise<CodexHooksRefresh>;
  restartDaemon: () => Promise<DaemonRestart>;
}

export interface UpgradeReport {
  lines: string[];
  failed: boolean;
}

interface StepOutcome {
  lines: Array<[UpgradeTarget, string]>;
  failed: boolean;
}

const INSTALL_LATEST_CLI: Record<PackageManager, ShellCommand> = {
  npm: { file: 'npm', args: ['install', '-g', 'lobstah@latest'] },
  pnpm: { file: 'pnpm', args: ['add', '-g', 'lobstah@latest'] },
  yarn: { file: 'yarn', args: ['global', 'add', 'lobstah@latest'] },
  bun: { file: 'bun', args: ['add', '-g', 'lobstah@latest'] },
};

const MANAGER_BY_FOLDER: ReadonlyArray<readonly [string, PackageManager]> = [
  ['.bun', 'bun'],
  ['.pnpm', 'pnpm'],
  ['pnpm', 'pnpm'],
  ['yarn', 'yarn'],
];

const PLUGIN_TARGET: Record<PluginHarness, UpgradeTarget> = { claude: 'claudePlugin', codex: 'codexPlugin' };

const PLUGIN_UPDATE_BY_HAND: Record<PluginHarness, string> = {
  claude: "lobstah can't find the claude command. Run /plugin update lobstah@lobstah in Claude Code.",
  codex: `lobstah can't find the codex command. Run ${UPDATE_COMMAND.codex} yourself.`,
};

const CLAUDE_PLUGIN_UPDATE: ShellCommand[] = [
  { file: 'claude', args: ['plugin', 'marketplace', 'update', 'lobstah'] },
  { file: 'claude', args: ['plugin', 'update', 'lobstah@lobstah'] },
];

const realPathOrResolved = (target: string): string => {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

export const commandText = (command: ShellCommand): string => [command.file, ...command.args].join(' ');

export function cliPackageRoot(scriptPath: string): string {
  return path.dirname(path.dirname(realPathOrResolved(scriptPath)));
}

export function packageVersion(packageRoot: string): string | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { name?: string; version?: string };
    return manifest.name === 'lobstah' ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

export function detectCliInstall(location: CliLocation, npmGlobalRoot: () => string | undefined): CliInstall {
  if (location.compiledBinary) return { kind: 'standalone-binary' };
  const { packageRoot } = location;
  const modulesFolder = path.dirname(packageRoot);
  if (path.basename(modulesFolder) !== 'node_modules') return { kind: 'source-checkout', packageRoot };
  const folders = packageRoot.split(path.sep);
  const managerByFolder = MANAGER_BY_FOLDER.find(([folder]) => folders.includes(folder));
  if (managerByFolder) return { kind: 'package', manager: managerByFolder[1], packageRoot };
  const npmRoot = npmGlobalRoot();
  if (npmRoot !== undefined && realPathOrResolved(npmRoot) === realPathOrResolved(modulesFolder)) return { kind: 'package', manager: 'npm', packageRoot };
  return { kind: 'unrecognized', packageRoot };
}

export function pluginUpdateCommands(harness: PluginHarness, version: string): ShellCommand[] | undefined {
  if (harness === 'claude') return onPath('claude') ? CLAUDE_PLUGIN_UPDATE : undefined;
  return codexPluginInstallCommands(version);
}

const skip = (target: UpgradeTarget, reason: string): UpgradeStep => ({ kind: 'skip', target, reason });

function cliStep(cli: CliInstall, version?: string): UpgradeStep {
  switch (cli.kind) {
    case 'package':
      return { kind: 'install-cli', target: 'cli', manager: cli.manager, command: {
        file: INSTALL_LATEST_CLI[cli.manager].file,
        args: INSTALL_LATEST_CLI[cli.manager].args.map((arg) => arg === 'lobstah@latest' && version ? `lobstah@${version}` : arg),
      } };
    case 'standalone-binary':
      return skip('cli', 'This lobstah is a standalone binary. Download the latest release to upgrade it.');
    case 'source-checkout':
      return skip('cli', `This lobstah runs from a source checkout in ${cli.packageRoot}. Pull and rebuild it to upgrade.`);
    case 'unrecognized':
      return skip('cli', `lobstah in ${cli.packageRoot} wasn't installed by npm or pnpm or yarn or bun. Upgrade it the way you installed it.`);
  }
}

function pluginStep(plugin: InstalledPluginFacts): UpgradeStep {
  const target = PLUGIN_TARGET[plugin.harness];
  if (!plugin.updateCommands) return skip(target, PLUGIN_UPDATE_BY_HAND[plugin.harness]);
  return { kind: 'update-plugin', target, harness: plugin.harness, version: plugin.version, commands: plugin.updateCommands };
}

function codexHooksStep(trustHooksOnUpgrade: boolean | undefined, interactive: boolean): UpgradeStep {
  if (trustHooksOnUpgrade === true) return { kind: 'trust-codex-hooks', target: 'codexHooks', askFirst: false };
  if (trustHooksOnUpgrade === false) {
    return skip('codexHooks', "Off ([codex] trustHooksOnUpgrade = false). Codex asks you to review lobstah's hooks after its plugin changes.");
  }
  if (interactive) return { kind: 'trust-codex-hooks', target: 'codexHooks', askFirst: true };
  return skip('codexHooks', '[codex] trustHooksOnUpgrade is unset and stays unset. Run `lobstah upgrade` in a terminal to choose.');
}

export function planUpgrade(facts: UpgradeFacts): UpgradeStep[] {
  const steps: UpgradeStep[] = [cliStep(facts.cli, facts.automaticVersion), ...facts.plugins.map(pluginStep)];
  if (!facts.automaticVersion) {
    if (facts.plugins.some((plugin) => plugin.harness === 'codex')) steps.push(codexHooksStep(facts.trustHooksOnUpgrade, facts.interactive));
    steps.push(facts.daemonRestartRefusal ? skip('daemon', facts.daemonRestartRefusal) : { kind: 'restart-daemon', target: 'daemon' });
  }
  return steps;
}

const RETRUST_ACTION = "trust lobstah's Codex hooks again and restart idle Codex traps on the new plugin";

export function plannedAction(step: UpgradeStep, cliVersion: string): string {
  switch (step.kind) {
    case 'install-cli':
      return `run ${commandText(step.command)} (now v${cliVersion})`;
    case 'update-plugin':
      return `run ${step.commands.map(commandText).join(' && ')} (now v${step.version})`;
    case 'trust-codex-hooks':
      return step.askFirst ? `ask "${TRUST_HOOKS_QUESTION}" If yes, ${RETRUST_ACTION}` : RETRUST_ACTION;
    case 'restart-daemon':
      return 'restart';
    case 'skip':
      return `skip. ${step.reason}`;
  }
}

const versionChange = (before: string, after: string | undefined): string =>
  after === undefined ? `v${before} → unknown version` : after === before ? `v${after}, already the latest` : `v${before} → v${after}`;

function trustText(trust: CodexHookTrustResult): string {
  switch (trust.outcome) {
    case 'refreshed':
      return `trusted again (${trust.hooks} hooks)`;
    case 'unchanged':
      return 'already trusted';
    case 'no-plugin':
      return 'no lobstah hooks to trust';
    case 'failed':
      return `couldn't trust them: ${trust.error}`;
  }
}

function trapRestartText(refresh: CodexHooksRefresh): string | undefined {
  const parts = [
    refresh.restarted.length ? `restarted ${refresh.restarted.join(' and ')}` : undefined,
    refresh.notRestarted.length ? `couldn't restart ${refresh.notRestarted.join(' and ')}` : undefined,
    refresh.waitingForCatch.length ? `${refresh.waitingForCatch.join(' and ')} restart when their catch ends` : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.length ? parts.join('; ') : undefined;
}

async function runAll(commands: readonly ShellCommand[], run: UpgradeDeps['run']): Promise<ShellCommand | undefined> {
  for (const command of commands) if (!await run(command)) return command;
  return undefined;
}

async function carryOut(step: UpgradeStep, facts: UpgradeFacts, deps: UpgradeDeps): Promise<StepOutcome> {
  switch (step.kind) {
    case 'install-cli': {
      if (!await deps.run(step.command)) return { lines: [['cli', `${commandText(step.command)} failed. Its output is above.`]], failed: true };
      return { lines: [['cli', versionChange(facts.cliVersion, deps.installedCliVersion())]], failed: false };
    }
    case 'update-plugin': {
      const commands = step.harness === 'codex' ? deps.codexPluginCommands(deps.installedCliVersion() ?? facts.cliVersion) : step.commands;
      if (!commands) return { lines: [[step.target, PLUGIN_UPDATE_BY_HAND[step.harness]]], failed: true };
      const failedCommand = await runAll(commands, deps.run);
      if (failedCommand) return { lines: [[step.target, `${commandText(failedCommand)} failed. Its output is above.`]], failed: true };
      const after = deps.installedPluginVersion(step.harness);
      const reloadNote = step.harness === 'claude' && after !== undefined && after !== step.version ? '. Restart Claude Code to load it.' : '';
      return { lines: [[step.target, `${versionChange(step.version, after)}${reloadNote}`]], failed: false };
    }
    case 'trust-codex-hooks': {
      if (step.askFirst && !deps.askTrustHooks()) {
        return { lines: [['codexHooks', "off. Codex asks you to review lobstah's hooks after its plugin changes."]], failed: false };
      }
      const refresh = await deps.refreshCodexHooks();
      const trapsText = trapRestartText(refresh);
      return {
        lines: [['codexHooks', trustText(refresh.trust)], ...(trapsText ? [['codexTraps', trapsText] as [UpgradeTarget, string]] : [])],
        failed: refresh.trust.outcome === 'failed' || refresh.notRestarted.length > 0,
      };
    }
    case 'restart-daemon': {
      const restart = await deps.restartDaemon();
      return restart.outcome === 'restarted'
        ? { lines: [['daemon', `restarted, running v${restart.version ?? 'unknown'}`]], failed: false }
        : { lines: [['daemon', restart.detail]], failed: true };
    }
    case 'skip':
      return { lines: [[step.target, `skipped. ${step.reason}`]], failed: false };
  }
}

export async function upgradeLobstah(facts: UpgradeFacts, options: { dryRun: boolean }, deps: UpgradeDeps): Promise<UpgradeReport> {
  const steps = planUpgrade(facts);
  if (options.dryRun) {
    return { lines: ['plan (dry run, nothing changed):', ...steps.map((step) => `  ${step.target}: ${plannedAction(step, facts.cliVersion)}`)], failed: false };
  }
  const lines: string[] = [];
  let failed = false;
  for (const step of steps) {
    const outcome = await carryOut(step, facts, deps);
    lines.push(...outcome.lines.map(([target, text]) => `${target}: ${text}`));
    failed ||= outcome.failed;
    if (failed && facts.automaticVersion) break;
  }
  return { lines, failed };
}

const envWithoutLoadedClaudePlugin = (): NodeJS.ProcessEnv => ({ ...process.env, CLAUDE_PLUGIN_ROOT: undefined });

function installedPlugin(harness: PluginHarness): InstalledPlugin | undefined {
  return harness === 'claude' ? installedClaudePlugin({ env: envWithoutLoadedClaudePlugin() }) : installedCodexPlugin();
}

function npmGlobalRoot(): string | undefined {
  const result = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 15_000, shell: process.platform === 'win32' });
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

export function gatherUpgradeFacts(options: { scriptPath: string; cliVersion: string; force: boolean }): UpgradeFacts {
  const dispatches = activeDispatchCounts();
  const plugins = (['claude', 'codex'] as const).flatMap((harness): InstalledPluginFacts[] => {
    const plugin = installedPlugin(harness);
    return plugin ? [{ harness, version: plugin.version, updateCommands: pluginUpdateCommands(harness, options.cliVersion) }] : [];
  });
  return {
    cliVersion: options.cliVersion,
    cli: detectCliInstall({ compiledBinary: COMPILED_BINARY, packageRoot: cliPackageRoot(options.scriptPath) }, npmGlobalRoot),
    plugins,
    daemonRestartRefusal: restartRefusal({
      kind: 'daemon', installed: serviceInstalled('daemon'), active: dispatches.headless, traps: dispatches.traps, force: options.force,
    }),
    trustHooksOnUpgrade: trustHooksOnUpgradeChoice(),
    interactive: !!process.stdin.isTTY && !!process.stdout.isTTY,
  };
}

function attemptTrustRefresh(): CodexHookTrustResult {
  try {
    return refreshLobstahCodexHookTrust();
  } catch (error) {
    return { outcome: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}

export async function refreshCodexHooksAndRestartTraps(): Promise<CodexHooksRefresh> {
  const trust = attemptTrustRefresh();
  const restarts: Array<Promise<string>> = [];
  const watch = createCodexHookWatch({
    trustHooksOnUpgrade: () => true,
    refreshLobstahTrust: () => {
      if (trust.outcome === 'failed') throw new Error(trust.error);
      return trust;
    },
    restartTrap: (trap) => {
      const restart = restartOnNewPlugin(trap);
      restarts.push(restart.then(() => trapLabel(trap), () => Promise.reject(new Error(trapLabel(trap)))));
      return restart;
    },
  });
  await watch(Date.now(), () => undefined);
  const settled = await Promise.allSettled(restarts);
  return {
    trust,
    restarted: settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
    notRestarted: settled.flatMap((result) => (result.status === 'rejected' ? [(result.reason as Error).message] : [])),
    waitingForCatch: Object.keys(pendingCodexTrapRestarts()).flatMap((trapId) => {
      const trap = readTrap(trapId);
      return trap ? [trapLabel(trap)] : [];
    }),
  };
}

async function restartDaemonService(): Promise<DaemonRestart> {
  const previousPid = readHeartbeat()?.pid;
  const startedAt = Date.now();
  const result = restartService('daemon');
  if (!result.ok) return { outcome: 'failed', detail: `${result.command} failed: ${result.out || 'no output'}` };
  const heartbeat = await awaitHeartbeat(startedAt, previousPid);
  if (!heartbeat) {
    return { outcome: 'failed', detail: `restarted, but it didn't report in within ${RESTART_WAIT_MS / 1000}s. See ${path.join(lobstahHome(), 'logs', 'daemon.err')}` };
  }
  return { outcome: 'restarted', version: heartbeat.version };
}

function runShown(command: ShellCommand): boolean {
  console.log(`running: ${commandText(command)}`);
  return spawnSync(command.file, command.args, { stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
}

export function upgradeDeps(scriptPath: string): UpgradeDeps {
  return {
    run: runShown,
    installedCliVersion: () => packageVersion(cliPackageRoot(scriptPath)),
    installedPluginVersion: (harness) => installedPlugin(harness)?.version,
    codexPluginCommands: codexPluginInstallCommands,
    askTrustHooks: () =>
      askTrustHooksOnUpgradeOnce({ interactive: true, codexInstalled: true, currentChoice: undefined, ask: confirm, save: saveTrustHooksOnUpgrade }) === true,
    refreshCodexHooks: refreshCodexHooksAndRestartTraps,
    restartDaemon: restartDaemonService,
  };
}
