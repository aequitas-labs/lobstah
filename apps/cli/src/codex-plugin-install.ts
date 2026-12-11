import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'smol-toml';
import { codexInvocation } from '@lobstah/core';
import type { ShellCommand } from './upgrade.js';

interface CodexMarketplace {
  source_type?: string;
  source?: string;
  ref?: string;
}

interface CodexInstallLocation {
  home?: string;
  env?: NodeJS.ProcessEnv;
}

export function lobstahCodexMarketplace(opts: CodexInstallLocation = {}): CodexMarketplace | undefined {
  const dir = (opts.env ?? process.env).CODEX_HOME ?? path.join(opts.home ?? os.homedir(), '.codex');
  try {
    const cfg = parse(fs.readFileSync(path.join(dir, 'config.toml'), 'utf8')) as { marketplaces?: Record<string, CodexMarketplace> };
    return cfg.marketplaces?.lobstah;
  } catch {
    return undefined;
  }
}

export function codexReleaseTag(version: string): string {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || version.startsWith('0.0.0')) throw new Error(`Cannot pin the Codex plugin to v${version}. Install a released lobstah CLI first.`);
  return `plugin-v${version}`;
}

export function codexPluginInstallCommands(version: string, opts: CodexInstallLocation = {}): ShellCommand[] | undefined {
  const tag = codexReleaseTag(version);
  const commands = [
    ...(lobstahCodexMarketplace(opts) ? [['plugin', 'marketplace', 'remove', 'lobstah']] : []),
    ['plugin', 'marketplace', 'add', 'aequitas-labs/lobstah', '--ref', tag],
    ['plugin', 'add', 'lobstah@lobstah'],
  ];
  const invocations = commands.map((args) => codexInvocation(args));
  if (invocations.some((invocation) => !invocation)) return undefined;
  return invocations.map((invocation) => ({ file: invocation!.file, args: invocation!.argv }));
}
