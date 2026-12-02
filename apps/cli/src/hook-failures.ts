import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from '@lobstah/core';
import { LOBSTAH_HOOKS } from './hook-runs.js';

export const HOOK_SUBVERBS: Record<string, string> = {
  'session-start': 'SessionStart',
  'user-prompt-submit': 'UserPromptSubmit',
  stop: 'Stop',
  'post-tool-use': 'PostToolUse',
  'session-end': 'SessionEnd',
  'permission-request': 'PermissionRequest',
  'pre-tool-use': 'PreToolUse',
  'grant-check': 'PreToolUse',
  'permission-denied': 'PermissionDenied',
};

const LEGACY_HOOK_COMMANDS: Record<string, readonly string[]> = {
  SessionStart: ['man brief'],
  Stop: ['man haul'],
  SessionEnd: ['stow --quiet', 'stow'],
  PostToolUse: ['soak beat'],
};

const HOOK_ARGS = new Set(['claude', 'codex']);

export function knownHookCommand(event: string, command: string): boolean {
  const words = command.trim().split(/\s+/);
  if (words[0] !== 'lobstah') return true;
  const rest = words.slice(1);
  if (rest[0] === 'hook') {
    const sub = rest[1];
    return sub !== undefined && HOOK_SUBVERBS[sub] === event && rest.slice(2).every((w) => HOOK_ARGS.has(w));
  }
  return (LEGACY_HOOK_COMMANDS[event] ?? []).includes(rest.join(' '));
}

export const hookFailuresPath = (): string => path.join(lobstahHome(), 'hook-failures.json');

export interface HookFailure {
  at: string;
  command: string;
  error: string;
}

export function readHookFailures(): Record<string, HookFailure> {
  try {
    const parsed = JSON.parse(fs.readFileSync(hookFailuresPath(), 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, HookFailure>) : {};
  } catch {
    return {};
  }
}

export function recordHookFailure(args: readonly string[], error: string, now = Date.now()): void {
  try {
    const key = HOOK_SUBVERBS[args[0] ?? ''] ?? 'hook';
    const failures = readHookFailures();
    failures[key] = { at: new Date(now).toISOString(), command: ['hook', ...args].join(' '), error };
    const file = hookFailuresPath();
    const tmp = uniqueTempPath(file);
    fs.writeFileSync(tmp, JSON.stringify(failures, null, 2));
    atomicRenameSync(tmp, file);
  } catch {
  }
}

const UNTRACKED_FAILURE_MS = 24 * 3600_000;

export function failureSince(failures: Record<string, HookFailure>, hook: string, lastRun: string | undefined, now = Date.now()): HookFailure | undefined {
  const f = failures[hook];
  if (!f) return undefined;
  if (lastRun) return Date.parse(lastRun) > Date.parse(f.at) ? undefined : f;
  return (LOBSTAH_HOOKS as readonly string[]).includes(hook) || now - Date.parse(f.at) < UNTRACKED_FAILURE_MS ? f : undefined;
}
