import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'smol-toml';
import { ensureLayout, loadConfig } from '@lobstah/core';
import {
  askTrustHooksOnUpgradeOnce, codexPluginContentHash, lobstahCodexHookTrust, refreshLobstahCodexHookTrust, saveTrustHooksOnUpgrade,
  TRUST_HOOKS_QUESTION, withLobstahHookTrust, type TrustHooksPrompt,
} from '../src/codex-hook-autotrust.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const shippedHooks = fs.readFileSync(new URL('../../../plugins/codex/hooks/hooks.json', import.meta.url), 'utf8');
const stopKey = 'lobstah@lobstah:hooks/hooks.json:stop:0:0';
const preToolKey = 'lobstah@lobstah:hooks/hooks.json:pre_tool_use:0:0';
const umeKey = 'ume@ume:hooks/hooks.json:stop:0:0';

let home: string;
let codexHome: string;
const env = (): NodeJS.ProcessEnv => ({ CODEX_HOME: codexHome });
const configFile = (): string => path.join(codexHome, 'config.toml');

function installLobstahPlugin(version: string, hooksText = shippedHooks): string {
  const root = path.join(codexHome, 'plugins', 'cache', 'lobstah', 'lobstah', version);
  fs.mkdirSync(path.join(root, '.codex-plugin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'lobstah', version }));
  fs.writeFileSync(path.join(root, 'hooks', 'hooks.json'), hooksText);
  return root;
}

const codexConfig = `# Codex settings, written by hand
model = "gpt-5"

[plugins."lobstah@lobstah"]
enabled = true

[plugins."ume@ume"]
enabled = true

[projects."/src/web"]
trust_level = "trusted"

[hooks.state."${stopKey}"]
trusted_content_hash = "sha256:old-content"
trusted_hash = "sha256:old-stop"
enabled = true

# ume keeps its own trust
[hooks.state."${umeKey}"]
trusted_content_hash = "sha256:ume-content"
trusted_hash = "sha256:ume-stop"

[hooks.state."${preToolKey}"]
enabled = false
trusted_hash = "sha256:old-pre-tool"
`;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-codex-autotrust-'));
  codexHome = path.join(home, 'codex');
  fs.mkdirSync(codexHome);
  process.env.LOBSTAH_HOME = path.join(home, 'lobstah');
  ensureLayout();
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

describe("Codex's plugin content hash", () => {
  it("hashes the bundle the way Codex does: names, kinds, sizes and bytes in sorted order, without Python build output", () => {
    const root = path.join(home, 'bundle');
    fs.mkdirSync(path.join(root, 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(root, 'skills', 'trap'), { recursive: true });
    fs.writeFileSync(path.join(root, 'hooks', 'hooks.json'), '{"hooks":{}}');
    fs.writeFileSync(path.join(root, 'skills', 'trap', 'SKILL.md'), 'trap');
    fs.writeFileSync(path.join(root, 'README.md'), 'readme');
    const expectedContentHash: string = process.platform === 'win32'
      ? 'sha256:e8a690931472bb502d904c2a4e65524f5cdc03f95390dc30d2b815b98a120d8a'
      : 'sha256:ff4edeebaa7d3a6e34a61bafa28463daef905dfef24d203010b4fce6d1542b3b';
    expect(codexPluginContentHash(root)).toBe(expectedContentHash);
    const hashWithoutBuildOutput = codexPluginContentHash(root);
    fs.mkdirSync(path.join(root, '__pycache__'));
    fs.writeFileSync(path.join(root, '__pycache__', 'x.cpython.pyc'), 'bytecode');
    fs.writeFileSync(path.join(root, 'tool.pyc'), 'bytecode');
    expect(codexPluginContentHash(root)).toBe(hashWithoutBuildOutput);
    fs.writeFileSync(path.join(root, 'README.md'), 'readme!');
    expect(codexPluginContentHash(root)).not.toBe(hashWithoutBuildOutput);
  });
});

describe("rewriting lobstah's Codex hook trust", () => {
  beforeEach(() => fs.writeFileSync(configFile(), codexConfig));

  it("updates only lobstah's entries, keeping every other line, comment and enabled flag", () => {
    const root = installLobstahPlugin('0.9.0');
    const result = refreshLobstahCodexHookTrust({ env: env() });
    expect(result).toMatchObject({ outcome: 'refreshed', hooks: 7, configFile: configFile(), backup: `${configFile()}.lobstah-backup` });
    const after = fs.readFileSync(configFile(), 'utf8');
    const changedLines = after.split('\n').filter((line) => !codexConfig.split('\n').includes(line));
    expect(changedLines.every((line) => /^(trusted_hash|trusted_content_hash) = "sha256:[0-9a-f]{64}"$/.test(line) || /^\[hooks\.state\."lobstah@lobstah:hooks\/hooks\.json:[a-z_]+:0:0"\]$/.test(line) || line === '')).toBe(true);
    for (const kept of ['# Codex settings, written by hand', '# ume keeps its own trust', 'trusted_hash = "sha256:ume-stop"', '[projects."/src/web"]']) expect(after).toContain(kept);
    const state = (parse(after) as { hooks: { state: Record<string, Record<string, unknown>> } }).hooks.state;
    const contentHash = codexPluginContentHash(root);
    const trust = lobstahCodexHookTrust({ env: env() });
    expect(trust).toHaveLength(7);
    for (const hook of trust) expect(state[hook.key]).toMatchObject({ trusted_hash: hook.trustedHash, trusted_content_hash: contentHash });
    expect(state[stopKey]!.enabled).toBe(true);
    expect(state[preToolKey]!.enabled).toBe(false);
    expect(state[umeKey]).toEqual({ trusted_content_hash: 'sha256:ume-content', trusted_hash: 'sha256:ume-stop' });
    expect(fs.readFileSync(`${configFile()}.lobstah-backup`, 'utf8')).toBe(codexConfig);
  });

  it('is idempotent: a second run changes nothing and writes no file', () => {
    installLobstahPlugin('0.9.0');
    refreshLobstahCodexHookTrust({ env: env() });
    const once = fs.readFileSync(configFile(), 'utf8');
    fs.rmSync(`${configFile()}.lobstah-backup`);
    expect(refreshLobstahCodexHookTrust({ env: env() })).toEqual({ outcome: 'unchanged' });
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(once);
    expect(fs.existsSync(`${configFile()}.lobstah-backup`)).toBe(false);
  });

  it('follows a plugin update to its new hashes', () => {
    installLobstahPlugin('0.9.0');
    refreshLobstahCodexHookTrust({ env: env() });
    const first = (parse(fs.readFileSync(configFile(), 'utf8')) as { hooks: { state: Record<string, Record<string, string>> } }).hooks.state[stopKey]!;
    installLobstahPlugin('0.9.1', shippedHooks.replace('lobstah: park and wait for the fleet', 'lobstah: park until work arrives'));
    expect(refreshLobstahCodexHookTrust({ env: env() }).outcome).toBe('refreshed');
    const second = (parse(fs.readFileSync(configFile(), 'utf8')) as { hooks: { state: Record<string, Record<string, string>> } }).hooks.state[stopKey]!;
    expect(second.trusted_hash).not.toBe(first.trusted_hash);
    expect(second.trusted_content_hash).not.toBe(first.trusted_content_hash);
  });

  it('writes nothing when lobstah trust lives in a form it cannot edit in place', () => {
    installLobstahPlugin('0.9.0');
    const inline = `[plugins."lobstah@lobstah"]\nenabled = true\n\n[hooks]\nstate = { "${stopKey}" = { trusted_hash = "sha256:old" } }\n`;
    fs.writeFileSync(configFile(), inline);
    expect(() => refreshLobstahCodexHookTrust({ env: env() })).toThrow();
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(inline);
    expect(fs.existsSync(`${configFile()}.lobstah-backup`)).toBe(false);
  });

  it("refuses to write trust for another plugin's hook", () => {
    expect(() => withLobstahHookTrust(codexConfig, [{ key: umeKey, trustedHash: 'sha256:x', trustedContentHash: 'sha256:y' }])).toThrow(/not one of lobstah's Codex hooks/);
  });

  it('does nothing without lobstah installed in Codex', () => {
    expect(refreshLobstahCodexHookTrust({ env: env() })).toEqual({ outcome: 'no-plugin' });
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(codexConfig);
  });
});

describe('the one-time trust question', () => {
  const prompt = (over: Partial<TrustHooksPrompt> = {}): TrustHooksPrompt & { ask: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> } => ({
    interactive: true, codexInstalled: true, currentChoice: undefined, ask: vi.fn(() => true), save: vi.fn(), ...over,
  } as TrustHooksPrompt & { ask: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> });

  it('asks once in a terminal with Codex installed, and saves the answer', () => {
    const p = prompt({ ask: vi.fn(() => false) });
    expect(askTrustHooksOnUpgradeOnce(p)).toBe(false);
    expect(p.ask).toHaveBeenCalledWith(TRUST_HOOKS_QUESTION);
    expect(p.save).toHaveBeenCalledWith(false);
  });

  it.each([
    ['once the choice is saved', { currentChoice: true }],
    ['in a non-interactive run', { interactive: false }],
    ['without Codex', { codexInstalled: false }],
  ])('does not ask %s, and leaves the setting alone', (_why, over) => {
    const p = prompt(over);
    expect(askTrustHooksOnUpgradeOnce(p)).toBeUndefined();
    expect(p.ask).not.toHaveBeenCalled();
    expect(p.save).not.toHaveBeenCalled();
  });

  it('saves the answer under [codex] in lobstah config, keeping the rest', () => {
    const file = path.join(process.env.LOBSTAH_HOME!, 'config.toml');
    fs.writeFileSync(file, '# my lobstah\n[limits]\nmaxConcurrent = 3\n');
    saveTrustHooksOnUpgrade(true, file);
    expect(fs.readFileSync(file, 'utf8')).toBe('# my lobstah\n[limits]\nmaxConcurrent = 3\n\n[codex]\ntrustHooksOnUpgrade = true\n');
    expect(loadConfig().codex).toEqual({ trustHooksOnUpgrade: true });
    saveTrustHooksOnUpgrade(false, file);
    expect(loadConfig().codex).toEqual({ trustHooksOnUpgrade: false });
    expect(fs.readFileSync(file, 'utf8').match(/\[codex\]/g)).toHaveLength(1);
  });

  it('rejects a setting that is not true or false', () => {
    fs.writeFileSync(path.join(process.env.LOBSTAH_HOME!, 'config.toml'), '[codex]\ntrustHooksOnUpgrade = "yes"\n');
    expect(() => loadConfig()).toThrow(/trustHooksOnUpgrade must be true or false/);
  });
});
