import fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { atomicRenameSync, uniqueTempPath } from './paths.js';

export const LOBSTAH_TURN_OWNER = 'lobstah';

const TOOL_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_COMMAND = 2000;

export interface TurnOwner {
  owner: string;
  since: string;
  cwd: string;
  waits: string;
}

export interface TurnWaitRegistration {
  from: string;
  wait: string;
  read: string;
  cwd?: string;
  cursor?: string;
  context?: string;
}

export interface TurnWait extends TurnWaitRegistration {
  session: string;
  key: string;
  file: string;
}

export function turnHome(): string {
  return process.env.AGENT_TURN_HOME ?? path.join(os.homedir(), '.agent-turn');
}

const sessionDir = (session: string): string => path.join(turnHome(), session);
const ownerPath = (session: string): string => path.join(sessionDir(session), 'owner.json');

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export function readTurnOwner(session: string): TurnOwner | undefined {
  if (!SESSION_ID.test(session)) return undefined;
  const o = readJson(ownerPath(session)) as Partial<TurnOwner> | undefined;
  return o && typeof o.owner === 'string' && typeof o.waits === 'string' ? (o as TurnOwner) : undefined;
}

export function claimTurnEnd(session: string, cwd: string, now = Date.now()): boolean {
  try {
    if (!SESSION_ID.test(session)) return false;
    const current = readTurnOwner(session);
    if (current && current.owner !== LOBSTAH_TURN_OWNER) return false;
    const waits = path.join(sessionDir(session), 'waits');
    fs.mkdirSync(waits, { recursive: true, mode: 0o700 });
    const owner: TurnOwner = { owner: LOBSTAH_TURN_OWNER, since: current?.since ?? new Date(now).toISOString(), cwd, waits };
    const file = ownerPath(session);
    const tmp = uniqueTempPath(file);
    fs.writeFileSync(tmp, JSON.stringify(owner, null, 2), { mode: 0o600 });
    atomicRenameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function releaseTurnEnd(session: string): void {
  try {
    if (readTurnOwner(session)?.owner === LOBSTAH_TURN_OWNER) fs.rmSync(ownerPath(session), { force: true });
  } catch {
  }
}

export function turnWaitProblem(r: unknown): string | undefined {
  if (!r || typeof r !== 'object') return 'not a JSON object';
  const o = r as Record<string, unknown>;
  if (typeof o.from !== 'string' || !TOOL_NAME.test(o.from)) return '"from" must be a tool name (a-z, 0-9, . _ -)';
  for (const field of ['wait', 'read'] as const) {
    const v = o[field];
    if (typeof v !== 'string' || v.trim() === '' || v.length > MAX_COMMAND) return `"${field}" must be a command of at most ${MAX_COMMAND} characters`;
  }
  if (o.cwd !== undefined && (typeof o.cwd !== 'string' || !path.isAbsolute(o.cwd))) return '"cwd" must be an absolute path';
  if (o.cursor !== undefined && typeof o.cursor !== 'string') return '"cursor" must be a string';
  if (o.context !== undefined && (typeof o.context !== 'string' || o.context.length > 20_000)) return '"context" must be text of at most 20000 characters';
  return undefined;
}

export function readTurnWaits(session: string): TurnWait[] {
  if (!SESSION_ID.test(session)) return [];
  const dir = path.join(sessionDir(session), 'waits');
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const out: TurnWait[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const r = readJson(file);
    if (turnWaitProblem(r) !== undefined) continue;
    const reg = r as TurnWaitRegistration;
    out.push({
      session,
      key: `${session}/${name}`,
      file,
      from: reg.from,
      wait: reg.wait,
      read: reg.read,
      ...(reg.cwd !== undefined ? { cwd: reg.cwd } : {}),
      ...(reg.cursor !== undefined ? { cursor: reg.cursor } : {}),
      ...(reg.context !== undefined ? { context: reg.context } : {}),
    });
  }
  return out;
}

export function lobstahTurnSessions(): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(turnHome());
  } catch {
    return [];
  }
  return names.filter((s) => readTurnOwner(s)?.owner === LOBSTAH_TURN_OWNER).sort();
}

export function turnWaitCommand(wait: string, cursor: string | undefined, platform: NodeJS.Platform = process.platform): string {
  const value = cursor ?? '';
  const quoted = platform === 'win32' ? `"${value.replaceAll('"', '""')}"` : `'${value.replaceAll("'", `'\\''`)}'`;
  return wait.replaceAll('{cursor}', quoted);
}
