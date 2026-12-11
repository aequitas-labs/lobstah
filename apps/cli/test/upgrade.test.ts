import { describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import {
  detectCliInstall, planUpgrade, upgradeLobstah, type CodexHooksRefresh, type ShellCommand, type UpgradeDeps, type UpgradeFacts,
} from '../src/upgrade.js';

const claudeUpdate: ShellCommand[] = [
  { file: 'claude', args: ['plugin', 'marketplace', 'update', 'lobstah'] },
  { file: 'claude', args: ['plugin', 'update', 'lobstah@lobstah'] },
];
const codexUpdate: ShellCommand[] = [
  { file: 'codex', args: ['plugin', 'marketplace', 'remove', 'lobstah'] },
  { file: 'codex', args: ['plugin', 'marketplace', 'add', 'aequitas-labs/lobstah', '--ref', 'plugin-v0.8.24'] },
  { file: 'codex', args: ['plugin', 'add', 'lobstah@lobstah'] },
];
const npmRoot = path.join(path.sep, 'usr', 'local', 'lib', 'node_modules');

function facts(overrides: Partial<UpgradeFacts> = {}): UpgradeFacts {
  return {
    cliVersion: '0.8.24',
    cli: { kind: 'package', manager: 'npm', packageRoot: path.join(npmRoot, 'lobstah') },
    plugins: [
      { harness: 'claude', version: '0.8.22', updateCommands: claudeUpdate },
      { harness: 'codex', version: '0.8.24', updateCommands: codexUpdate },
    ],
    daemonRestartRefusal: undefined,
    trustHooksOnUpgrade: true,
    interactive: true,
    ...overrides,
  };
}

const codexHooksRefreshed: CodexHooksRefresh = {
  trust: { outcome: 'refreshed', hooks: 4, configFile: '/home/.codex/config.toml' },
  restarted: ['amber-gull (wt:aaaa)'],
  notRestarted: [],
  waitingForCatch: ['coral-reef (wt:bbbb)'],
};

function recordingDeps(overrides: Partial<UpgradeDeps> = {}): UpgradeDeps & { ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    run: (command) => {
      ran.push([command.file, ...command.args].join(' '));
      return true;
    },
    installedCliVersion: () => '0.8.25',
    installedPluginVersion: () => '0.8.25',
    codexPluginCommands: (version) => codexUpdate.map((command) => ({ ...command, args: command.args.map((arg) => arg === 'plugin-v0.8.24' ? `plugin-v${version}` : arg) })),
    askTrustHooks: () => true,
    refreshCodexHooks: async () => codexHooksRefreshed,
    restartDaemon: async () => ({ outcome: 'restarted', version: '0.8.25' }),
    ...overrides,
  };
}

describe('detectCliInstall', () => {
  const noNpm = (): string | undefined => undefined;

  it('recognizes an npm global install by npm root -g', () => {
    expect(detectCliInstall({ compiledBinary: false, packageRoot: path.join(npmRoot, 'lobstah') }, () => npmRoot)).toEqual({
      kind: 'package', manager: 'npm', packageRoot: path.join(npmRoot, 'lobstah'),
    });
  });

  it('recognizes pnpm, yarn and bun global installs by their folders', () => {
    const pnpmRoot = path.join(path.sep, 'Users', 'me', 'Library', 'pnpm', 'global', '5', '.pnpm', 'lobstah@0.8.24', 'node_modules', 'lobstah');
    const yarnRoot = path.join(path.sep, 'Users', 'me', '.config', 'yarn', 'global', 'node_modules', 'lobstah');
    const bunRoot = path.join(path.sep, 'Users', 'me', '.bun', 'install', 'global', 'node_modules', 'lobstah');
    expect(detectCliInstall({ compiledBinary: false, packageRoot: pnpmRoot }, noNpm)).toMatchObject({ kind: 'package', manager: 'pnpm' });
    expect(detectCliInstall({ compiledBinary: false, packageRoot: yarnRoot }, noNpm)).toMatchObject({ kind: 'package', manager: 'yarn' });
    expect(detectCliInstall({ compiledBinary: false, packageRoot: bunRoot }, noNpm)).toMatchObject({ kind: 'package', manager: 'bun' });
  });

  it('never guesses npm for a node_modules folder npm does not own', () => {
    const localRoot = path.join(path.sep, 'work', 'app', 'node_modules', 'lobstah');
    expect(detectCliInstall({ compiledBinary: false, packageRoot: localRoot }, () => npmRoot)).toEqual({ kind: 'unrecognized', packageRoot: localRoot });
  });

  it('tells a source checkout and a standalone binary apart from package installs', () => {
    const checkout = path.join(path.sep, 'src', 'lobstah', 'apps', 'cli');
    expect(detectCliInstall({ compiledBinary: false, packageRoot: checkout }, () => npmRoot)).toEqual({ kind: 'source-checkout', packageRoot: checkout });
    expect(detectCliInstall({ compiledBinary: true, packageRoot: checkout }, () => npmRoot)).toEqual({ kind: 'standalone-binary' });
  });
});

describe('planUpgrade', () => {
  it('installs the CLI, updates each installed plugin, re-trusts Codex hooks, then restarts the daemon', () => {
    expect(planUpgrade(facts())).toEqual([
      { kind: 'install-cli', target: 'cli', manager: 'npm', command: { file: 'npm', args: ['install', '-g', 'lobstah@latest'] } },
      { kind: 'update-plugin', target: 'claudePlugin', harness: 'claude', version: '0.8.22', commands: claudeUpdate },
      { kind: 'update-plugin', target: 'codexPlugin', harness: 'codex', version: '0.8.24', commands: codexUpdate },
      { kind: 'trust-codex-hooks', target: 'codexHooks', askFirst: false },
      { kind: 'restart-daemon', target: 'daemon' },
    ]);
  });

  it('uses the package manager that installed the CLI', () => {
    const [cli] = planUpgrade(facts({ cli: { kind: 'package', manager: 'pnpm', packageRoot: '/pnpm/node_modules/lobstah' } }));
    expect(cli).toMatchObject({ kind: 'install-cli', command: { file: 'pnpm', args: ['add', '-g', 'lobstah@latest'] } });
  });

  it('skips the CLI when it was not installed by a package manager', () => {
    const [cli] = planUpgrade(facts({ cli: { kind: 'source-checkout', packageRoot: '/src/lobstah/apps/cli' } }));
    expect(cli).toMatchObject({ kind: 'skip', target: 'cli' });
  });

  it('plans no plugin or Codex hook step for a harness without the plugin', () => {
    const steps = planUpgrade(facts({ plugins: [{ harness: 'claude', version: '0.8.22', updateCommands: claudeUpdate }] }));
    expect(steps.map((step) => step.target)).toEqual(['cli', 'claudePlugin', 'daemon']);
  });

  it('skips a plugin whose harness command is missing, saying how to update it by hand', () => {
    const steps = planUpgrade(facts({ plugins: [{ harness: 'claude', version: '0.8.22', updateCommands: undefined }] }));
    expect(steps[1]).toMatchObject({ kind: 'skip', target: 'claudePlugin', reason: expect.stringContaining('/plugin update lobstah@lobstah') });
  });

  it('asks the trust question first while it is unset in a terminal', () => {
    expect(planUpgrade(facts({ trustHooksOnUpgrade: undefined }))).toContainEqual({ kind: 'trust-codex-hooks', target: 'codexHooks', askFirst: true });
  });

  it('never asks without a terminal, and says the choice stays unset', () => {
    const steps = planUpgrade(facts({ trustHooksOnUpgrade: undefined, interactive: false }));
    expect(steps).toContainEqual({ kind: 'skip', target: 'codexHooks', reason: expect.stringContaining('stays unset') });
    expect(steps.some((step) => step.kind === 'trust-codex-hooks')).toBe(false);
  });

  it('leaves Codex hooks alone when the choice is off', () => {
    expect(planUpgrade(facts({ trustHooksOnUpgrade: false }))).toContainEqual(expect.objectContaining({ kind: 'skip', target: 'codexHooks' }));
  });

  it('skips the daemon restart with the refusal when it cannot restart', () => {
    const refusal = 'the daemon service is not installed — install it with `lobstah daemon install`';
    expect(planUpgrade(facts({ daemonRestartRefusal: refusal })).at(-1)).toEqual({ kind: 'skip', target: 'daemon', reason: refusal });
  });
});

describe('upgradeLobstah', () => {
  it('--dry-run prints the plan and changes nothing', async () => {
    const forbidden = (): never => {
      throw new Error('a dry run changed something');
    };
    const deps: UpgradeDeps = {
      run: forbidden, installedCliVersion: forbidden, installedPluginVersion: forbidden, codexPluginCommands: forbidden,
      askTrustHooks: forbidden, refreshCodexHooks: forbidden, restartDaemon: forbidden,
    };
    const report = await upgradeLobstah(facts({ trustHooksOnUpgrade: undefined }), { dryRun: true }, deps);
    expect(report).toEqual({
      failed: false,
      lines: [
        'plan (dry run, nothing changed):',
        '  cli: run npm install -g lobstah@latest (now v0.8.24)',
        '  claudePlugin: run claude plugin marketplace update lobstah && claude plugin update lobstah@lobstah (now v0.8.22)',
        '  codexPlugin: run codex plugin marketplace remove lobstah && codex plugin marketplace add aequitas-labs/lobstah --ref plugin-v0.8.24 && codex plugin add lobstah@lobstah (now v0.8.24)',
        `  codexHooks: ask "Trust lobstah's Codex hooks automatically after upgrades?" If yes, trust lobstah's Codex hooks again and restart idle Codex traps on the new plugin`,
        '  daemon: restart',
      ],
    });
  });

  it('runs each step and summarizes versions, hooks, traps and the daemon', async () => {
    const deps = recordingDeps();
    const report = await upgradeLobstah(facts(), { dryRun: false }, deps);
    expect(deps.ran).toEqual([
      'npm install -g lobstah@latest',
      'claude plugin marketplace update lobstah',
      'claude plugin update lobstah@lobstah',
      'codex plugin marketplace remove lobstah',
      'codex plugin marketplace add aequitas-labs/lobstah --ref plugin-v0.8.25',
      'codex plugin add lobstah@lobstah',
    ]);
    expect(report).toEqual({
      failed: false,
      lines: [
        'cli: v0.8.24 → v0.8.25',
        'claudePlugin: v0.8.22 → v0.8.25. Restart Claude Code to load it.',
        'codexPlugin: v0.8.24 → v0.8.25',
        'codexHooks: trusted again (4 hooks)',
        'codexTraps: restarted amber-gull (wt:aaaa); coral-reef (wt:bbbb) restart when their catch ends',
        'daemon: restarted, running v0.8.25',
      ],
    });
  });

  it('a no from the trust question re-trusts nothing', async () => {
    const refreshCodexHooks = vi.fn(async () => codexHooksRefreshed);
    const report = await upgradeLobstah(
      facts({ trustHooksOnUpgrade: undefined }), { dryRun: false }, recordingDeps({ askTrustHooks: () => false, refreshCodexHooks }),
    );
    expect(refreshCodexHooks).not.toHaveBeenCalled();
    expect(report.lines).toContain("codexHooks: off. Codex asks you to review lobstah's hooks after its plugin changes.");
  });

  it('a failed command fails the run and still restarts the daemon', async () => {
    const restartDaemon = vi.fn(async () => ({ outcome: 'restarted' as const, version: '0.8.24' }));
    const deps = recordingDeps({ run: (command) => command.file !== 'npm', restartDaemon, installedCliVersion: () => '0.8.24' });
    const report = await upgradeLobstah(facts(), { dryRun: false }, deps);
    expect(report.failed).toBe(true);
    expect(report.lines[0]).toBe('cli: npm install -g lobstah@latest failed. Its output is above.');
    expect(restartDaemon).toHaveBeenCalledOnce();
  });

  it('says when the CLI is already the latest', async () => {
    const report = await upgradeLobstah(facts(), { dryRun: false }, recordingDeps({ installedCliVersion: () => '0.8.24' }));
    expect(report.lines[0]).toBe('cli: v0.8.24, already the latest');
  });
});
