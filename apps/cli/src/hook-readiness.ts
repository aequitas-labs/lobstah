import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'smol-toml';
import { hasOpenCatch, helmLabel, listHelms, listTraps, trapLabel } from '@lobstah/core';
import type { HelmRegistration, TrapRegistration } from '@lobstah/core';
import type { CodexHookList } from './codex-hook-list.js';
import { LOBSTAH_HOOKS, readHookRuns } from './hook-runs.js';
import type { LobstahHook } from './hook-runs.js';
import { installedClaudePlugin, installedCodexPlugin, UPDATE_COMMAND } from './plugin-version.js';
import type { InstalledPlugin } from './plugin-version.js';
import { liveWatcher } from './watchers.js';
import { failureSince, knownHookCommand, readHookFailures } from './hook-failures.js';
import type { HookFailure } from './hook-failures.js';

export interface HookReadiness {
  hook: CodexHook;
  installed: boolean;
  trusted: 'trusted' | 'changed' | 'untrusted' | 'n/a';
  enabled: boolean;
  lastRun?: string;
  unknownCommand?: string;
  failure?: HookFailure;
}

export interface HarnessHooks {
  harness: 'claude' | 'codex';
  plugin?: InstalledPlugin;
  hooks: HookReadiness[];
  allOff?: string;
}

interface Opts {
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: number;
  listed?: CodexHookList;
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
};

export interface HookHandler {
  type?: string;
  command?: string;
  commandWindows?: string;
  timeout?: number;
  async?: boolean;
  statusMessage?: string;
  additionalContextLimit?: number;
}
type HookGroups = Record<string, Array<{ matcher?: string; hooks?: HookHandler[] }>>;

function pluginHooks(root: string): HookGroups | undefined {
  const file = readJson(path.join(root, 'hooks', 'hooks.json')) as { hooks?: HookGroups } | undefined;
  return file?.hooks;
}

function lobstahHandler(groups: HookGroups[string] | undefined): [number, number] | undefined {
  for (const [g, group] of (groups ?? []).entries()) {
    const h = (group.hooks ?? []).findIndex((x) => typeof x.command === 'string' && x.command.trim().startsWith('lobstah '));
    if (h >= 0) return [g, h];
  }
  return undefined;
}

function unknownAt(hook: string, groups: HookGroups[string] | undefined, at: [number, number] | undefined): string | undefined {
  const command = at ? groups?.[at[0]]?.hooks?.[at[1]]?.command : undefined;
  return command !== undefined && !knownHookCommand(hook, command) ? command.trim() : undefined;
}

function runState(hook: string, harness: 'claude' | 'codex', groups: HookGroups[string] | undefined, at: [number, number] | undefined, runs: Record<string, string>, failures: Record<string, HookFailure>, now: number): Pick<HookReadiness, 'lastRun' | 'unknownCommand' | 'failure'> {
  const lastRun = runs[`${harness}:${hook}`];
  const unknownCommand = unknownAt(hook, groups, at);
  const failure = failureSince(failures, hook, lastRun, now);
  return { ...(lastRun ? { lastRun } : {}), ...(unknownCommand ? { unknownCommand } : {}), ...(failure ? { failure } : {}) };
}

export type CodexHook = LobstahHook | 'UserPromptSubmit' | 'PermissionRequest' | 'PreToolUse';
export const CODEX_EXTRA_HOOKS = ['UserPromptSubmit', 'PermissionRequest', 'PreToolUse'] as const;

const snake = (hook: CodexHook) => hook.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
        )
      : v;

const CODEX_SESSION_END_TIMEOUT_DEFAULT_SECS = 1;
const CODEX_SESSION_END_TIMEOUT_MAX_SECS = 3;
const CODEX_HOOK_TIMEOUT_DEFAULT_SECS = 600;

function codexNormalizedTimeoutSecs(hook: CodexHook, declared: number | undefined): number {
  return hook === 'SessionEnd'
    ? Math.min(CODEX_SESSION_END_TIMEOUT_MAX_SECS, Math.max(1, declared ?? CODEX_SESSION_END_TIMEOUT_DEFAULT_SECS))
    : Math.max(1, declared ?? CODEX_HOOK_TIMEOUT_DEFAULT_SECS);
}

export function codexHookHash(hook: CodexHook, matcher: string | undefined, h: HookHandler): string {
  const timeout = codexNormalizedTimeoutSecs(hook, h.timeout);
  const handler: Record<string, unknown> = { type: 'command', command: h.command, timeout, async: h.async ?? false };
  if (h.commandWindows !== undefined) handler.commandWindows = h.commandWindows;
  if (h.statusMessage !== undefined) handler.statusMessage = h.statusMessage;
  if (h.additionalContextLimit !== undefined) handler.additionalContextLimit = h.additionalContextLimit;
  const identity: Record<string, unknown> = { event_name: snake(hook), hooks: [handler] };
  if (matcher !== undefined) identity.matcher = matcher;
  return `sha256:${createHash('sha256').update(JSON.stringify(sortKeys(identity))).digest('hex')}`;
}

function reportedTrust(status: string | undefined): HookReadiness['trusted'] | undefined {
  if (status === 'trusted') return 'trusted';
  if (status === 'modified') return 'changed';
  if (status === 'untrusted') return 'untrusted';
  return undefined;
}

export function codexHooks(opts: Opts = {}): HarnessHooks {
  const env = opts.env ?? process.env;
  const plugin = installedCodexPlugin(opts);
  if (!plugin) return { harness: 'codex', hooks: [] };
  const codexDir = env.CODEX_HOME ?? path.join(opts.home ?? os.homedir(), '.codex');
  let cfg: Record<string, unknown> = {};
  try {
    cfg = parse(fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8')) as Record<string, unknown>;
  } catch {
  }
  const state = (((cfg.hooks ?? {}) as Record<string, unknown>).state ?? {}) as Record<string, { enabled?: boolean; trusted_hash?: string }>;
  const features = (cfg.features ?? {}) as Record<string, unknown>;
  const declared = pluginHooks(plugin.root);
  const runs = readHookRuns();
  const failures = readHookFailures();
  const events: CodexHook[] = [...LOBSTAH_HOOKS, ...CODEX_EXTRA_HOOKS.filter((h) => declared?.[h]?.length)];
  const hooks = events.map((hook): HookReadiness => {
    const at = lobstahHandler(declared?.[hook]);
    const key = at ? `lobstah@lobstah:hooks/hooks.json:${snake(hook)}:${at[0]}:${at[1]}` : undefined;
    const entry = key ? state[key] : undefined;
    const reported = key ? opts.listed?.get(key) : undefined;
    const group = at ? declared![hook]![at[0]]! : undefined;
    const current = at ? codexHookHash(hook, group!.matcher, group!.hooks![at[1]]!) : undefined;
    const trustedHash = typeof entry?.trusted_hash === 'string' && entry.trusted_hash.length > 0 ? entry.trusted_hash : undefined;
    return {
      hook,
      installed: at !== undefined,
      trusted: reportedTrust(reported?.trustStatus) ?? (!trustedHash ? 'untrusted' : trustedHash === current ? 'trusted' : 'changed'),
      enabled: entry?.enabled !== false,
      ...runState(hook, 'codex', declared?.[hook], at, runs, failures, opts.now ?? Date.now()),
    };
  });
  return {
    harness: 'codex',
    plugin,
    hooks,
    ...(features.hooks === false ? { allOff: 'Codex hooks are off ([features] hooks = false in config.toml)' } : {}),
  };
}

export function claudeHooks(opts: Opts = {}): HarnessHooks {
  const env = opts.env ?? process.env;
  const plugin = installedClaudePlugin(opts);
  if (!plugin) return { harness: 'claude', hooks: [] };
  const claudeDir = env.CLAUDE_CONFIG_DIR ?? path.join(opts.home ?? os.homedir(), '.claude');
  const settings = (readJson(path.join(claudeDir, 'settings.json')) ?? {}) as { disableAllHooks?: boolean; enabledPlugins?: Record<string, boolean> };
  const declared = pluginHooks(plugin.root);
  const runs = readHookRuns();
  const failures = readHookFailures();
  const pluginOn = settings.enabledPlugins?.['lobstah@lobstah'] !== false;
  const hooks = LOBSTAH_HOOKS.map((hook): HookReadiness => {
    const at = lobstahHandler(declared?.[hook]);
    return { hook, installed: at !== undefined, trusted: 'n/a', enabled: pluginOn, ...runState(hook, 'claude', declared?.[hook], at, runs, failures, opts.now ?? Date.now()) };
  });
  return {
    harness: 'claude',
    plugin,
    hooks,
    ...(settings.disableAllHooks === true ? { allOff: 'Claude Code hooks are off (disableAllHooks in settings.json)' } : {}),
  };
}

const ago = (iso: string, now: number): string => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 172_800 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86_400)}d ago`;
};

export const ROLE_HOOKS: Record<'helm' | 'trap', readonly LobstahHook[]> = {
  helm: ['Stop', 'SessionStart'],
  trap: LOBSTAH_HOOKS,
};

const list = (hooks: readonly CodexHook[]) => (hooks.length === 1 ? hooks[0]! : `${hooks.slice(0, -1).join(', ')} and ${hooks.at(-1)}`);

function notReady(h: HarnessHooks, need: readonly CodexHook[]): CodexHook[] {
  return need.filter((n) => {
    const x = h.hooks.find((y) => y.hook === n);
    return !!h.allOff || !x || !x.installed || !!x.unknownCommand || !!x.failure || !x.enabled || x.trusted === 'untrusted' || x.trusted === 'changed';
  });
}

export function hookRow(h: HarnessHooks, now = Date.now()): { check: string; status: 'ok' | 'fail' | 'skip'; detail: string } {
  const check = `hooks ${h.harness}`;
  if (!h.plugin) return { check, status: 'skip', detail: 'plugin not installed' };
  const name = h.harness === 'codex' ? 'Codex' : 'Claude Code';
  const parts = h.hooks.map((x) => {
    const trust = x.trusted === 'n/a' ? 'trust n/a' : x.trusted === 'changed' ? 'changed since trusted' : x.trusted;
    const state = !x.installed ? 'missing' : [x.enabled ? 'installed' : 'installed but disabled', trust].join(', ');
    const run = (LOBSTAH_HOOKS as readonly string[]).includes(x.hook) ? `, ${x.lastRun ? `last run ${ago(x.lastRun, now)}` : 'never run'}` : '';
    const unknown = x.unknownCommand ? `, runs \`${x.unknownCommand}\`, which this CLI doesn't know` : '';
    const failed = x.failure ? `, failed ${ago(x.failure.at, now)} (\`lobstah ${x.failure.command}\`: ${x.failure.error})` : '';
    return `${x.hook}: ${state}${run}${unknown}${failed}`;
  });
  const unknown = h.hooks.filter((x) => x.installed && x.unknownCommand).map((x) => x.hook);
  const failed = h.hooks.filter((x) => x.failure).map((x) => x.hook);
  const missing = h.hooks.filter((x) => !x.installed).map((x) => x.hook);
  const untrusted = h.hooks.filter((x) => x.installed && (x.trusted === 'untrusted' || x.trusted === 'changed')).map((x) => x.hook);
  const disabled = h.hooks.filter((x) => x.installed && !x.enabled).map((x) => x.hook);
  const remedies: string[] = [];
  if (h.allOff) remedies.push(`${h.allOff}: turn hooks on`);
  if (missing.length) remedies.push(`the plugin does not declare ${list(missing)}: reinstall it (${UPDATE_COMMAND[h.harness]})`);
  if (unknown.length) remedies.push(`the plugin and the CLI disagree on ${list(unknown)}, which ${unknown.length > 1 ? 'do' : 'does'} nothing until they match: update both (${UPDATE_COMMAND[h.harness]}, and the CLI)`);
  if (failed.length) remedies.push(`${list(failed)} failed open since ${failed.length > 1 ? 'their' : 'its'} last good run, so ${failed.length > 1 ? 'they do' : 'it does'} nothing: fix the error shown`);
  if (h.harness === 'codex') {
    if (untrusted.length) remedies.push(`In Codex, open /hooks and trust lobstah's ${list(untrusted)} hook${untrusted.length > 1 ? 's' : ''}`);
    if (disabled.length) remedies.push(`In Codex, open /hooks and enable lobstah's ${list(disabled)} hook${disabled.length > 1 ? 's' : ''}`);
  } else if (disabled.length) {
    remedies.push('In Claude Code, enable the lobstah plugin (/plugin)');
  }
  const healthy = remedies.length === 0;
  const roles = (['helm', 'trap'] as const).map((role) => {
    const startup = h.harness === 'codex' ? h.hooks.filter((x) => (CODEX_EXTRA_HOOKS as readonly string[]).includes(x.hook)).map((x) => x.hook) : [];
    const blocked = notReady(h, [...ROLE_HOOKS[role], ...startup]);
    return `${role} ${blocked.length ? `not ready (needs ${list(blocked)})` : 'ready'}`;
  });
  return {
    check,
    status: healthy ? 'ok' : 'fail',
    detail: `${roles.join(', ')}. ${parts.join('; ')}${healthy ? '' : ` — ${name} skips these hooks, so parks and wakes cannot work. ${remedies.join('. ')}.`}`,
  };
}

function helmListening(h: HelmRegistration, now: number): boolean {
  if (liveWatcher(h.sessionId, 'man', undefined, now)) return true;
  return now - (Date.parse(h.parkedAt ?? '') || 0) < 10_000;
}

function trapListening(t: TrapRegistration, now: number): boolean {
  if (liveWatcher(t.sessionId, 'trap', t.trapId, now)) return true;
  return now - (Date.parse(t.parkedAt ?? '') || 0) < 10_000;
}

export function listenerRow(now = Date.now()): { check: string; status: 'ok' | 'warn' | 'skip'; detail: string } {
  const helms = listHelms();
  const traps = listTraps();
  if (helms.length === 0 && traps.length === 0) return { check: 'listeners', status: 'skip', detail: 'no helm or trap signed on' };
  const quiet: string[] = [];
  const parts: string[] = [];
  for (const h of helms) {
    const on = helmListening(h, now);
    parts.push(`helm ${helmLabel(h)}: ${on ? 'listening' : 'not listening'}`);
    if (!on) quiet.push(`helm ${helmLabel(h)}`);
  }
  for (const t of traps) {
    const on = trapListening(t, now);
    const working = !on && hasOpenCatch(t);
    parts.push(`trap ${trapLabel(t)}: ${on ? 'parked' : working ? 'working a catch' : 'not listening'}`);
    if (!on && !working) quiet.push(`trap ${trapLabel(t)}`);
  }
  return {
    check: 'listeners',
    status: quiet.length ? 'warn' : 'ok',
    detail: `${parts.join('; ')}${quiet.length ? ` — no automatic wake reaches ${quiet.join(', ')} until it parks again` : ''}`,
  };
}
