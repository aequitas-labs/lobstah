import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { atomicRenameSync, GrantError, loadConfig, lobstahHome, toonKV, uniqueTempPath, worktreesDir } from '@lobstah/core';
import type { PermissionsConfig } from '@lobstah/core';
import type { DoctorRow } from './doctor.js';
import { codexHome, planCodex, writeCodexPlan } from './codex-permissions.js';
import type { CodexPlan, ExecpolicyCheck } from './codex-permissions.js';
import { HELM_RELAY_COMMANDS, TRAP_COORDINATION_COMMANDS, lobstahContext } from './permission-context.js';

export interface Profile {
  environment: string[];
  allow: string[];
  deny: string[];
}

type ListKey = keyof Profile;
const LISTS: Array<{ key: ListKey; at: string; parent: 'autoMode' | 'permissions'; field: string }> = [
  { key: 'environment', at: 'autoMode.environment', parent: 'autoMode', field: 'environment' },
  { key: 'allow', at: 'permissions.allow', parent: 'permissions', field: 'allow' },
  { key: 'deny', at: 'permissions.deny', parent: 'permissions', field: 'deny' },
];
const CLAUDE_BUILTIN_ENVIRONMENT = '$defaults';

export function rulePath(p: string, platform = process.platform): string {
  const posix = platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`) : p;
  return `/${posix.replace(/\/+$/, '')}`;
}

export function baseProfile(worktrees = worktreesDir(), glassPort?: number): Profile {
  const glob = `${rulePath(worktrees)}/**`;
  return {
    environment: lobstahContext(worktrees, glassPort),
    allow: [`Read(${glob})`, `Edit(${glob})`, 'Bash(lobstah permissions propose *)', ...[...HELM_RELAY_COMMANDS, ...TRAP_COORDINATION_COMMANDS].map((command) => `Bash(lobstah ${command}:*)`)],
    deny: [],
  };
}

export function desiredProfile(ext: PermissionsConfig, base = baseProfile()): Profile {
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  return { environment: union(base.environment, ext.environment), allow: union(base.allow, ext.allow), deny: union(base.deny, ext.deny) };
}

export const EMPTY_PROFILE: Profile = { environment: [], allow: [], deny: [] };

export interface Change {
  op: '+' | '-';
  at: string;
  entry: string;
}

export interface Plan {
  settings: Record<string, unknown>;
  owned: Profile;
  changes: Change[];
}

function list(settings: Record<string, unknown>, parent: string, field: string, at: string): string[] | undefined {
  const holder = settings[parent];
  if (holder === undefined) return undefined;
  if (typeof holder !== 'object' || holder === null || Array.isArray(holder)) throw new Error(`${parent} in Claude Code settings is not an object`);
  const value = (holder as Record<string, unknown>)[field];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new Error(`${at} in Claude Code settings is not a list of strings`);
  return value as string[];
}

const heading = (e: string) => /^\*\*[^*]+\*\*:/.exec(e)?.[0] ?? '';

export function planProfile(current: unknown, desired: Profile, owned: Profile = EMPTY_PROFILE): Plan {
  if (typeof current !== 'object' || current === null || Array.isArray(current)) throw new Error('Claude Code settings must be a JSON object');
  const settings = structuredClone(current) as Record<string, unknown>;
  const changes: Change[] = [];
  const nextOwned: Profile = { environment: [], allow: [], deny: [] };
  for (const { key, at, parent, field } of LISTS) {
    const want = new Set(desired[key]);
    const mine = new Set(owned[key]);
    const before = list(settings, parent, field, at);
    let entries = before ? [...before] : [];
    const headingsRewrittenInPlace = new Set([...mine].filter((e) => !entries.includes(e)).map(heading).filter(Boolean));
    const ours = (e: string) => mine.has(e) || headingsRewrittenInPlace.has(heading(e));
    const keepDefaults = key === 'environment' && (want.size > 0 || entries.some((e) => e !== CLAUDE_BUILTIN_ENVIRONMENT && (!ours(e) || want.has(e))));
    entries = entries.filter((e) => {
      const stale = ours(e) && !want.has(e) && !(e === CLAUDE_BUILTIN_ENVIRONMENT && keepDefaults);
      if (stale) changes.push({ op: '-', at, entry: e });
      else if (ours(e)) nextOwned[key].push(e);
      return !stale;
    });
    if (key === 'environment' && before === undefined && want.size > 0) {
      entries.push(CLAUDE_BUILTIN_ENVIRONMENT);
      nextOwned.environment.push(CLAUDE_BUILTIN_ENVIRONMENT);
      changes.push({ op: '+', at, entry: CLAUDE_BUILTIN_ENVIRONMENT });
    }
    for (const e of want) {
      if (entries.includes(e)) continue;
      entries.push(e);
      nextOwned[key].push(e);
      changes.push({ op: '+', at, entry: e });
    }
    const holder = settings[parent] as Record<string, unknown> | undefined;
    if (entries.length > 0) settings[parent] = { ...holder, [field]: entries };
    else if (holder && before !== undefined && before.length > 0) {
      const { [field]: _gone, ...rest } = holder;
      if (Object.keys(rest).length > 0) settings[parent] = rest;
      else delete settings[parent];
    }
  }
  return { settings, owned: nextOwned, changes };
}

export function claudeSettingsFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return path.join(env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'), 'settings.json');
}

const ownedFile = () => path.join(lobstahHome(), 'claude-permissions.json');

export function readOwned(file: string): Profile {
  try {
    const all = JSON.parse(fs.readFileSync(ownedFile(), 'utf8')) as Record<string, Partial<Profile>>;
    const rec = all[file];
    return { environment: rec?.environment ?? [], allow: rec?.allow ?? [], deny: rec?.deny ?? [] };
  } catch {
    return { ...EMPTY_PROFILE };
  }
}

function writeOwned(file: string, owned: Profile): void {
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(fs.readFileSync(ownedFile(), 'utf8')) as Record<string, unknown>;
  } catch {
  }
  if (owned.environment.length + owned.allow.length + owned.deny.length === 0) delete all[file];
  else all[file] = { ...owned, at: new Date().toISOString() };
  fs.mkdirSync(lobstahHome(), { recursive: true });
  const tmp = uniqueTempPath(ownedFile());
  fs.writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`);
  atomicRenameSync(tmp, ownedFile());
}

export function readSettings(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not a JSON object');
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(`${file} is not valid JSON (${(err as Error).message}); fix it before lobstah merges into it`);
  }
}

export function renderDiff(file: string, changes: Change[]): string {
  if (changes.length === 0) return `${file}: lobstah's profile is applied and current`;
  return [`--- ${file}`, `+++ ${file} (lobstah profile)`, ...changes.map((c) => `${c.op} ${c.at}: ${JSON.stringify(c.entry)}`)].join('\n');
}

export interface WriteResult {
  file: string;
  backup?: string;
  added: number;
  removed: number;
}

export function writePlan(file: string, plan: Plan, desired: Profile, now = new Date()): WriteResult {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  let mode: number | undefined;
  if (fs.existsSync(file)) {
    mode = fs.statSync(file).mode & 0o777;
    backup = path.join(lobstahHome(), 'backups', `claude-settings.${now.toISOString().replace(/[:.]/g, '-')}.json`);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(file, backup);
  }
  const text = `${JSON.stringify(plan.settings, null, 2)}\n`;
  JSON.parse(text);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, text, mode !== undefined ? { mode } : {});
  atomicRenameSync(tmp, file);
  const again = planProfile(readSettings(file), desired, plan.owned);
  if (again.changes.length > 0) throw new Error(`${file} did not keep lobstah's profile after writing${backup ? `; the previous file is at ${backup}` : ''}`);
  writeOwned(file, plan.owned);
  return {
    file,
    ...(backup ? { backup } : {}),
    added: plan.changes.filter((c) => c.op === '+').length,
    removed: plan.changes.filter((c) => c.op === '-').length,
  };
}

export interface PermissionsApplication {
  file: string;
  desired: Profile;
  claude: Plan;
  codex?: CodexPlan;
  diff: string;
}

export function planPermissionApplication(ext: PermissionsConfig, env: NodeJS.ProcessEnv = process.env, remove: boolean = false): PermissionsApplication {
  const file = claudeSettingsFile(env);
  const desired = remove ? EMPTY_PROFILE : desiredProfile(ext);
  const claude = planProfile(readSettings(file), desired, readOwned(file));
  const codex = planCodex(ext, remove, env);
  const diff = `${renderDiff(file, claude.changes)}\n${codex ? renderDiff(codex.home, codex.changes) : `${codexHome(env)}: Codex is not set up here; nothing to change`}`;
  return { file, desired, claude, ...(codex ? { codex } : {}), diff };
}

export function writePermissionApplication(application: PermissionsApplication, env: NodeJS.ProcessEnv = process.env, check?: ExecpolicyCheck): Record<string, unknown> {
  const codexResult = application.codex?.changes.length ? writeCodexPlan(application.codex, env, check) : undefined;
  const result = application.claude.changes.length ? writePlan(application.file, application.claude, application.desired) : undefined;
  return { written: true, ...result, ...codexResult };
}

export function permissionsRow(ext: PermissionsConfig, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): DoctorRow {
  const check = 'claude permissions';
  const file = claudeSettingsFile(env, home);
  if (!fs.existsSync(path.dirname(file))) return { check, status: 'skip', detail: 'Claude Code is not set up here' };
  try {
    const owned = readOwned(file);
    const { changes } = planProfile(readSettings(file), desiredProfile(ext), owned);
    if (changes.length === 0) return { check, status: 'ok', detail: `lobstah's auto-mode profile is applied and current in ${file}` };
    const applied = owned.environment.length + owned.allow.length + owned.deny.length > 0;
    const add = changes.filter((c) => c.op === '+').length;
    const remove = changes.length - add;
    return {
      check,
      status: 'warn',
      detail: `${applied ? `out of date (${add} to add, ${remove} to remove)` : 'lobstah\'s auto-mode profile is not applied'} — run \`lobstah permissions\` to see the diff, \`lobstah permissions apply\` to merge it`,
    };
  } catch (err) {
    return { check, status: 'warn', detail: (err as Error).message };
  }
}

export async function permissionsCommand(
  sub: string | undefined,
  opts: { yes: boolean },
  io: { env?: NodeJS.ProcessEnv; tty?: boolean; log?: (s: string) => void; ask?: (q: string) => boolean; check?: ExecpolicyCheck } = {},
): Promise<void> {
  const { agentSession, confirm } = await import('./grants-cli.js');
  const env = io.env ?? process.env;
  const log = io.log ?? ((s: string) => console.log(s));
  if (sub !== undefined && sub !== 'show' && sub !== 'apply' && sub !== 'remove') throw new Error(`permissions takes show, apply, or remove (got ${sub})`);
  const ext = loadConfig().permissions;
  const application = planPermissionApplication(ext, env, sub === 'remove');
  log(application.diff);
  const pending = application.claude.changes.length + (application.codex?.changes.length ?? 0);
  if (sub === undefined || sub === 'show' || pending === 0) return;
  const agent = agentSession(env);
  if (agent) throw new GrantError(`permissions ${sub} is for a person, not an agent session (${agent} is set): run it in your own terminal.`);
  if (!opts.yes) {
    if (io.tty === false && !io.ask) throw new Error('no terminal to confirm; re-run with --yes');
    if (!(io.ask ?? confirm)('Write these changes?')) {
      log(toonKV({ written: false }));
      return;
    }
  }
  log(toonKV(writePermissionApplication(application, env, io.check)));
}
