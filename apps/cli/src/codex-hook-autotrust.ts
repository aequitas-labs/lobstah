import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { atomicRenameSync, codexInvocation, configPath, loadConfig, uniqueTempPath } from '@lobstah/core';
import { setTomlTableFields } from './codex-server.js';
import { codexTrapHookTrust } from './codex-startup.js';
import { installedCodexPlugin } from './plugin-version.js';

export const LOBSTAH_HOOK_KEY_PREFIX = 'lobstah@lobstah:hooks/hooks.json:';
export const TRUST_HOOKS_QUESTION = "Trust lobstah's Codex hooks automatically after upgrades?";
const CODEX_BUNDLE_HASH_DOMAIN = 'codex-plugin-bundle-v1';
const BACKUP_SUFFIX = '.lobstah-backup';

interface CodexHomeOpts {
  env?: NodeJS.ProcessEnv;
  home?: string;
}

type TomlTable = Record<string, unknown>;

const codexConfigFile = (opts: CodexHomeOpts): string =>
  path.join((opts.env ?? process.env).CODEX_HOME ?? path.join(opts.home ?? os.homedir(), '.codex'), 'config.toml');

const littleEndianLength = (length: number | bigint): Buffer => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(length));
  return bytes;
};

const isGeneratedBundleEntry = (name: string): boolean =>
  name === '__pycache__' || name === '.venv' || name.endsWith('.pyc') || name.endsWith('.egg-info');

export function codexPluginContentHash(root: string): string {
  const hash = createHash('sha256').update(CODEX_BUNDLE_HASH_DOMAIN);
  const pending: string[] = [root];
  while (pending.length > 0) {
    const entry = pending.pop()!;
    const relativePath = path.relative(root, entry);
    if (relativePath && isGeneratedBundleEntry(path.basename(relativePath))) continue;
    const name = Buffer.from(relativePath);
    hash.update(littleEndianLength(name.length)).update(name);
    const stat = fs.lstatSync(entry, { bigint: true });
    if (stat.isDirectory()) {
      hash.update('directory');
      const children = fs.readdirSync(entry).map((child) => Buffer.from(child)).sort(Buffer.compare);
      for (const child of children.reverse()) pending.push(path.join(entry, child.toString()));
    } else if (stat.isFile()) {
      hash.update('file').update(littleEndianLength(stat.size)).update(fs.readFileSync(entry));
    } else {
      throw new Error(`Codex cannot fingerprint ${entry}: it is neither a file nor a folder`);
    }
  }
  return `sha256:${hash.digest('hex')}`;
}

export interface LobstahHookTrust {
  key: string;
  trustedHash: string;
  trustedContentHash: string;
}

export function lobstahCodexHookTrust(opts: CodexHomeOpts = {}): LobstahHookTrust[] {
  const plugin = installedCodexPlugin(opts);
  if (!plugin) return [];
  const trustedContentHash = codexPluginContentHash(plugin.root);
  return codexTrapHookTrust({ env: opts.env, home: opts.home }).map(({ key, values }) => ({ key, trustedHash: values.trusted_hash, trustedContentHash }));
}

export function withLobstahHookTrust(configText: string, trust: readonly LobstahHookTrust[]): string {
  let text = configText;
  for (const hook of trust) {
    if (!hook.key.startsWith(LOBSTAH_HOOK_KEY_PREFIX)) throw new Error(`${hook.key} is not one of lobstah's Codex hooks`);
    text = setTomlTableFields(text, `hooks.state.${JSON.stringify(hook.key)}`, { trusted_hash: hook.trustedHash, trusted_content_hash: hook.trustedContentHash });
  }
  return text;
}

function hookStateOf(config: TomlTable): TomlTable {
  return (((config.hooks as TomlTable | undefined)?.state ?? {}) as TomlTable);
}

function withoutLobstahHookState(config: TomlTable): TomlTable {
  const copy = structuredClone(config);
  const state = hookStateOf(copy);
  for (const key of Object.keys(state)) if (key.startsWith(LOBSTAH_HOOK_KEY_PREFIX)) delete state[key];
  return copy;
}

const withoutTrustHashes = (entry: unknown): TomlTable => {
  const { trusted_hash: _hash, trusted_content_hash: _contentHash, ...rest } = (entry ?? {}) as TomlTable;
  return rest;
};

function assertOnlyLobstahTrustChanged(before: string, after: string, trust: readonly LobstahHookTrust[]): void {
  const parsedBefore = parse(before) as TomlTable;
  const parsedAfter = parse(after) as TomlTable;
  if (!isDeepStrictEqual(withoutLobstahHookState(parsedBefore), withoutLobstahHookState(parsedAfter))) {
    throw new Error("rewriting lobstah's hook trust would change other Codex settings");
  }
  const stateBefore = hookStateOf(parsedBefore);
  const stateAfter = hookStateOf(parsedAfter);
  for (const hook of trust) {
    const entry = stateAfter[hook.key] as TomlTable | undefined;
    if (entry?.trusted_hash !== hook.trustedHash || entry.trusted_content_hash !== hook.trustedContentHash) {
      throw new Error(`could not write trust for ${hook.key}`);
    }
    if (!isDeepStrictEqual(withoutTrustHashes(stateBefore[hook.key]), withoutTrustHashes(entry))) {
      throw new Error(`rewriting trust for ${hook.key} would change its other settings`);
    }
  }
}

function writeAtomically(file: string, text: string): void {
  const temporary = uniqueTempPath(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temporary, text, { mode: fs.existsSync(file) ? fs.statSync(file).mode : 0o600 });
  atomicRenameSync(temporary, file);
}

const readTextOrEmpty = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
};

export type LobstahHookTrustRefresh =
  | { outcome: 'refreshed'; hooks: number; configFile: string; backup?: string }
  | { outcome: 'unchanged' }
  | { outcome: 'no-plugin' };

export function refreshLobstahCodexHookTrust(opts: CodexHomeOpts = {}): LobstahHookTrustRefresh {
  const trust = lobstahCodexHookTrust(opts);
  if (trust.length === 0) return { outcome: 'no-plugin' };
  const configFile = codexConfigFile(opts);
  const before = readTextOrEmpty(configFile);
  const after = withLobstahHookTrust(before, trust);
  if (after === before) return { outcome: 'unchanged' };
  assertOnlyLobstahTrustChanged(before, after, trust);
  const backup = before ? `${configFile}${BACKUP_SUFFIX}` : undefined;
  if (backup) fs.copyFileSync(configFile, backup);
  writeAtomically(configFile, after);
  return { outcome: 'refreshed', hooks: trust.length, configFile, ...(backup ? { backup } : {}) };
}

export function trustHooksOnUpgradeChoice(): boolean | undefined {
  try {
    return loadConfig().codex?.trustHooksOnUpgrade;
  } catch {
    return undefined;
  }
}

export function saveTrustHooksOnUpgrade(choice: boolean, file: string = configPath()): void {
  const text = setTomlTableFields(readTextOrEmpty(file), 'codex', { trustHooksOnUpgrade: choice });
  parse(text);
  writeAtomically(file, text);
}

export interface TrustHooksPrompt {
  interactive: boolean;
  codexInstalled: boolean;
  currentChoice: boolean | undefined;
  ask: (question: string) => boolean;
  save: (choice: boolean) => void;
}

export function askTrustHooksOnUpgradeOnce(prompt: TrustHooksPrompt): boolean | undefined {
  if (prompt.currentChoice !== undefined || !prompt.interactive || !prompt.codexInstalled) return undefined;
  const choice = prompt.ask(TRUST_HOOKS_QUESTION);
  prompt.save(choice);
  return choice;
}

export async function promptTrustHooksOnUpgrade(): Promise<void> {
  const { confirm } = await import('./grants-cli.js');
  askTrustHooksOnUpgradeOnce({
    interactive: !!process.stdin.isTTY && !!process.stdout.isTTY,
    codexInstalled: codexInvocation(['--version']) !== undefined,
    currentChoice: trustHooksOnUpgradeChoice(),
    ask: confirm,
    save: saveTrustHooksOnUpgrade,
  });
}
