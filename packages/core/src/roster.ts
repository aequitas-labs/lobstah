import type { ConfiguredTrapLocation } from './configured-traps.js';
import { forgetConfiguredTrapSlot } from './configured-trap-slots.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, lobstahHome } from './paths.js';
import type { TrapRegistration } from './soak.js';
import type { WindowRef } from './window.js';
import type { HarnessProcess } from './harness-process.js';
import type { TrapRevision } from './worktree-safety.js';
import { releaseTrapName, trapIdForName } from './trap-names.js';

export const ROSTER_VERSION = 1;

export const TERMINAL_APPS = ['terminal', 'iterm', 'tmux'] as const;
export type TerminalApp = (typeof TERMINAL_APPS)[number];

export interface TrapProfile {
  harness?: string;
  model?: string;
  config?: Record<string, string>;
  terminal?: TerminalApp;
}

export type RosterState = 'live' | 'stowed' | 'ghosted';

export interface RosterEntry {
  configured?: ConfiguredTrapLocation;
  version: typeof ROSTER_VERSION;
  trapId: string;
  name: string;
  repo?: string;
  gitDir?: string;
  worktree: string;
  createdWorktree?: boolean;
  soakBranch?: string;
  branch?: string;
  head?: string;
  ref?: string;
  revisionAt?: string;
  harness: string;
  sessionId: string;
  model?: string;
  config?: Record<string, string>;
  window?: WindowRef;
  link?: string;
  harnessProcess?: HarnessProcess;
  firstSignedOnAt: string;
  signedOnAt: string;
  state: RosterState;
  leftAt?: string;
  leftReason?: string;
  lastCatch?: string;
  profile?: TrapProfile;
  startMode?: string;
  creationReason?: string;
  updatedAt: string;
}

type RegistrationExtras = { model?: unknown; config?: unknown };

function observed(reg: TrapRegistration): Pick<RosterEntry, 'model' | 'config'> {
  const extras = reg as TrapRegistration & RegistrationExtras;
  return {
    model: typeof extras.model === 'string' && extras.model ? extras.model : undefined,
    config: stringMap(extras.config),
  };
}

function rosterDir(): string {
  return path.join(lobstahHome(), 'roster');
}

function rosterPath(trapId: string): string {
  return path.join(rosterDir(), `${trapId}.json`);
}

function writeEntry(entry: RosterEntry): RosterEntry {
  fs.mkdirSync(rosterDir(), { recursive: true });
  const file = rosterPath(entry.trapId);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`);
  atomicRenameSync(tmp, file);
  return entry;
}

export function readRoster(trapId: string): RosterEntry | undefined {
  if (!/^[a-z0-9-]+$/.test(trapId)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(rosterPath(trapId), 'utf8')) as RosterEntry;
    return parsed.trapId === trapId && typeof parsed.name === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function listRoster(): RosterEntry[] {
  let files: string[];
  try {
    files = fs.readdirSync(rosterDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files
    .map((f) => readRoster(f.slice(0, -'.json'.length)))
    .filter((e): e is RosterEntry => e !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function rosterByAddress(address: string): RosterEntry | undefined {
  if (address.startsWith('trap:')) return listRoster().find((entry) => entry.configured?.profile === address.slice(5));
  const value = address.startsWith('wt:') ? address.slice(3) : address;
  if (!/^[a-z0-9-]+$/.test(value)) return undefined;
  return readRoster(trapIdForName(value) ?? value) ?? listRoster().find((e) => e.name === value);
}

function stringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined && v !== null && typeof v !== 'object') out[k] = String(v);
  }
  return Object.keys(out).length ? out : undefined;
}

function withRevision(entry: RosterEntry, revision: TrapRevision | undefined): RosterEntry {
  if (!revision) return entry;
  return {
    ...entry,
    gitDir: revision.gitDir,
    head: revision.head,
    ref: revision.ref,
    revisionAt: revision.at,
    ...(revision.branch ? { branch: revision.branch } : {}),
  };
}

export function forgetRoster(trapId: string): RosterEntry | undefined {
  const entry = readRoster(trapId);
  if (!entry) return undefined;
  if (entry.configured) forgetConfiguredTrapSlot(trapId);
  fs.rmSync(rosterPath(trapId), { force: true });
  if (trapIdForName(entry.name) === trapId) releaseTrapName(entry.name);
  return entry;
}

export function recordRosterSignOn(
  reg: TrapRegistration,
  opts: { soakBranch?: string; revision?: TrapRevision; creationReason?: string; startMode?: string; now?: number } = {},
): RosterEntry {
  const at = new Date(opts.now ?? Date.now()).toISOString();
  const prior = readRoster(reg.trapId);
  const seen = observed(reg);
  const { leftAt: _left, leftReason: _reason, ...kept } = prior ?? ({} as Partial<RosterEntry>);
  const entry: RosterEntry = {
    ...kept,
    version: ROSTER_VERSION,
    trapId: reg.trapId,
    name: reg.name ?? prior?.name ?? `wt:${reg.trapId}`,
    worktree: reg.worktree,
    harness: reg.harness,
    sessionId: reg.sessionId,
    firstSignedOnAt: prior?.firstSignedOnAt ?? reg.signedOnAt,
    signedOnAt: reg.signedOnAt,
    state: 'live',
    updatedAt: at,
    ...(opts.creationReason ? { creationReason: opts.creationReason } : {}),
  };
  setOrDrop(entry, 'repo', reg.repo);
  setOrDrop(entry, 'configured', reg.configured);
  setOrDrop(entry, 'createdWorktree', reg.createdWorktree || undefined);
  setOrDrop(entry, 'window', reg.window);
  setOrDrop(entry, 'link', reg.link);
  setOrDrop(entry, 'harnessProcess', reg.harnessProcess);
  setOrDrop(entry, 'startMode', opts.startMode ?? (prior?.sessionId === reg.sessionId ? prior.startMode : undefined));
  setOrDrop(entry, 'model', seen.model);
  setOrDrop(entry, 'config', seen.config);
  if (opts.soakBranch ?? prior?.soakBranch) entry.soakBranch = opts.soakBranch ?? prior?.soakBranch;
  releaseSessionFromOtherTraps(reg.sessionId, reg.trapId, at);
  return writeEntry(withRevision(entry, opts.revision));
}

function releaseSessionFromOtherTraps(sessionId: string, trapId: string, at: string): void {
  for (const other of listRoster()) {
    if (other.sessionId !== sessionId || other.trapId === trapId) continue;
    const { harnessProcess: _gone, ...kept } = other;
    writeEntry({ ...kept, sessionId: '', updatedAt: at });
  }
}

function setOrDrop<K extends keyof RosterEntry>(entry: RosterEntry, key: K, value: RosterEntry[K] | undefined): void {
  if (value === undefined) delete entry[key];
  else entry[key] = value;
}

export function recordRosterDeparture(
  reg: TrapRegistration,
  state: Exclude<RosterState, 'live'>,
  reason: string,
  opts: { revision?: TrapRevision; now?: number } = {},
): RosterEntry {
  const at = new Date(opts.now ?? Date.now()).toISOString();
  const base = readRoster(reg.trapId) ?? recordRosterSignOn(reg, { now: opts.now });
  const entry: RosterEntry = {
    ...base,
    harness: reg.harness,
    sessionId: reg.sessionId,
    state,
    leftAt: at,
    leftReason: reason,
    updatedAt: at,
  };
  setOrDrop(entry, 'lastCatch', reg.claimed ?? base.lastCatch);
  const seen = observed(reg);
  if (seen.model) entry.model = seen.model;
  if (seen.config) entry.config = seen.config;
  return writeEntry(withRevision(entry, opts.revision));
}

export function recordRosterRevision(trapId: string, revision: TrapRevision | undefined, now = Date.now()): RosterEntry | undefined {
  const entry = readRoster(trapId);
  if (!entry || !revision) return entry;
  return writeEntry(withRevision({ ...entry, updatedAt: new Date(now).toISOString() }, revision));
}

export type ProfilePatch = {
  harness?: string | null;
  model?: string | null;
  terminal?: TerminalApp | null;
  config?: Record<string, string | null>;
};

export function setRosterProfile(trapId: string, patch: ProfilePatch, now = Date.now()): RosterEntry | undefined {
  const entry = readRoster(trapId);
  if (!entry) return undefined;
  const profile: TrapProfile = { ...entry.profile };
  for (const key of ['harness', 'model', 'terminal'] as const) {
    const value = patch[key];
    if (value === null) delete profile[key];
    else if (value !== undefined) (profile as Record<string, string>)[key] = value;
  }
  if (patch.config) {
    const config = { ...profile.config };
    for (const [k, v] of Object.entries(patch.config)) {
      if (v === null) delete config[k];
      else config[k] = v;
    }
    if (Object.keys(config).length) profile.config = config;
    else delete profile.config;
  }
  const next: RosterEntry = { ...entry, updatedAt: new Date(now).toISOString() };
  if (Object.keys(profile).length) next.profile = profile;
  else delete next.profile;
  return writeEntry(next);
}

export function isTerminalApp(value: unknown): value is TerminalApp {
  return typeof value === 'string' && (TERMINAL_APPS as readonly string[]).includes(value);
}

export function terminalAppName(app: TerminalApp): string {
  return app === 'iterm' ? 'iTerm2' : app === 'tmux' ? 'tmux' : 'Terminal.app';
}
