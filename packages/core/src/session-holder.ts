import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { harnessProcessAlive } from './harness-process.js';
import { SYSTEM_TOOL_PATHS } from './system-tools.js';
import { validRemoteLink } from './remote-link.js';
import { listRoster } from './roster.js';
import type { RosterEntry } from './roster.js';
import { readSessionWatcher } from './session-watcher.js';
import { listTraps } from './soak.js';
import type { TrapRegistration } from './soak.js';

export interface SessionHolder {
  pid?: number;
  pane?: string;
  trap?: string;
  listener?: boolean;
  codexWriter?: boolean;
}

export interface ClaudeProcess {
  pid: number;
  sessionId: string;
  pane?: string;
  bridgeSessionId?: string;
}

const claudeHomeDir = (): string => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

let processTable: { times?: Map<number, string> | undefined; read: boolean } | undefined;

export function withProcessTable<T>(fn: () => T): T {
  const outer = processTable;
  processTable = outer ?? { read: false };
  try {
    return fn();
  } finally {
    processTable = outer;
  }
}

function utcStartTimes(): Map<number, string> | undefined {
  if (!processTable) return readStartTimes();
  if (!processTable.read) {
    processTable.times = readStartTimes();
    processTable.read = true;
  }
  return processTable.times;
}
function readStartTimes(): Map<number, string> | undefined {
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,stat=,lstart='], { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
    const times = new Map<number, string>();
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
      if (m && !m[2]!.startsWith('Z')) times.set(Number(m[1]), m[3]!.replace(/\s+/g, ' '));
    }
    return times;
  } catch {
    return undefined;
  }
}

function pidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readClaudeProcesses(home = claudeHomeDir()): ClaudeProcess[] | undefined {
  const dir = path.join(home, 'sessions');
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return undefined;
  }
  const times = process.platform === 'win32' ? undefined : utcStartTimes();
  const found: ClaudeProcess[] = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    let record: { pid?: unknown; sessionId?: unknown; procStart?: unknown; tmux?: unknown; bridgeSessionId?: unknown };
    try {
      record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as typeof record;
    } catch {
      continue;
    }
    const { pid, sessionId } = record;
    if (typeof sessionId !== 'string' || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) continue;
    if (times) {
      const started = times.get(pid);
      if (started === undefined) continue;
      if (typeof record.procStart === 'string' && record.procStart.replace(/\s+/g, ' ').trim() !== started) continue;
    } else if (!pidRunning(pid)) {
      continue;
    }
    const pane = typeof record.tmux === 'string' ? /%\d+/.exec(record.tmux)?.[0] : undefined;
    found.push({ pid, sessionId, ...(pane ? { pane } : {}), ...(typeof record.bridgeSessionId === 'string' ? { bridgeSessionId: record.bridgeSessionId } : {}) });
  }
  return found;
}

export function claudeSessionProcesses(sessionId: string, home = claudeHomeDir()): ClaudeProcess[] {
  return (readClaudeProcesses(home) ?? []).filter((p) => p.sessionId === sessionId);
}

export function processRemoteLink(proc: Pick<ClaudeProcess, 'bridgeSessionId'>): string | undefined {
  const link = proc.bridgeSessionId ? `https://claude.ai/code/${proc.bridgeSessionId}` : undefined;
  return validRemoteLink(link) ? link : undefined;
}

export function sessionHolders(sessionId: string, opts: { claudeHome?: string; codexThread?: boolean } = {}): SessionHolder[] {
  const holders: SessionHolder[] = claudeSessionProcesses(sessionId, opts.claudeHome).map(({ pid, pane }) => ({ pid, ...(pane ? { pane } : {}) }));
  const addProcess = (pid: number, trap?: string) => {
    const known = holders.find((h) => h.pid === pid);
    if (known) {
      if (trap && !known.trap) known.trap = trap;
    } else {
      holders.push({ pid, ...(trap ? { trap } : {}) });
    }
  };
  for (const reg of listTraps()) {
    if (reg.sessionId !== sessionId) continue;
    const trap = reg.name ?? `wt:${reg.trapId}`;
    if (reg.harnessProcess && harnessProcessAlive(reg.harnessProcess)) addProcess(reg.harnessProcess.pid, trap);
    else if (!holders.some((h) => h.trap === trap)) {
      const processesWithoutTrap = holders.filter((h) => h.pid !== undefined && !h.trap);
      const theSessionsOnlyProcessIsTheTraps = processesWithoutTrap.length === 1;
      if (theSessionsOnlyProcessIsTheTraps) processesWithoutTrap[0]!.trap = trap;
      else holders.push({ trap });
    }
  }
  for (const entry of listRoster()) {
    if (entry.sessionId === sessionId && entry.harnessProcess && harnessProcessAlive(entry.harnessProcess)) addProcess(entry.harnessProcess.pid, entry.name);
  }
  if (opts.codexThread) {
    for (const untrackedThreadWriter of codexThreadHolders(sessionId)) {
      addProcess(untrackedThreadWriter);
      holders.find((h) => h.pid === untrackedThreadWriter)!.codexWriter = true;
    }
  }
  const listenerExplainedByItsProcess = holders.some((h) => h.pid !== undefined);
  if (!listenerExplainedByItsProcess) {
    const watcher = readSessionWatcher(sessionId);
    if (watcher) holders.push({ pid: watcher.pid, listener: true, ...(watcher.trapId ? { trap: `wt:${watcher.trapId}` } : {}) });
  }
  return holders;
}

export function codexThreadLockFile(threadId: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'thread-writer-locks', `${threadId}.lock`);
}

export function codexThreadHolders(threadId: string, env: NodeJS.ProcessEnv = process.env): number[] {
  const lock = codexThreadLockFile(threadId, env);
  if (process.platform === 'win32' || !fs.existsSync(lock)) return [];
  try {
    const out = execFileSync(SYSTEM_TOOL_PATHS.lsof, ['-t', lock], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map((line) => Number(line.trim())).filter((pid) => Number.isInteger(pid) && pid > 0 && pidRunning(pid));
  } catch {
    const noProcessHasTheLockOpen: number[] = [];
    return noProcessHasTheLockOpen;
  }
}

export interface SessionClaimSources {
  traps?: readonly Pick<TrapRegistration, 'trapId' | 'name' | 'sessionId'>[];
  roster?: readonly Pick<RosterEntry, 'trapId' | 'name' | 'sessionId'>[];
}

export function sessionClaimedElsewhere(sessionId: string, trapId: string, sources: SessionClaimSources = {}): string | undefined {
  const session = sessionId.slice(0, 8);
  const live = (sources.traps ?? listTraps()).find((reg) => reg.sessionId === sessionId && reg.trapId !== trapId);
  if (live) return `session ${session} belongs to live trap ${live.name ?? `wt:${live.trapId}`}`;
  const others = (sources.roster ?? listRoster()).filter((entry) => entry.sessionId === sessionId && entry.trapId !== trapId);
  if (others.length) return `session ${session} is also claimed by trap ${others.map((entry) => entry.name).join(', ')}`;
  return undefined;
}

export function sessionHolderText(sessionId: string, holders: SessionHolder[]): string {
  const held = holders.map((h) => {
    if (h.listener) return `listener pid ${h.pid}${h.trap ? ` (trap ${h.trap})` : ''}: stop it with \`lobstah soak stop-listener --session ${sessionId}\``;
    if (h.pid === undefined) return `trap ${h.trap}, registered with no known process: \`lobstah stow --wt ${h.trap}\` signs it off`;
    const where = [h.pane ? `tmux pane ${h.pane}` : '', h.trap ? `trap ${h.trap}` : ''].filter(Boolean).join(', ');
    if (h.codexWriter) {
      return `Codex process ${h.pid}${where ? ` (${where})` : ''} holds the thread, so a new Codex on it would only show "This conversation is open in another app": re-throw with --stop-stale to stop it first, or \`kill ${h.pid}\``;
    }
    return `process ${h.pid}${where ? ` (${where})` : ''}: type /exit in it, or \`kill ${h.pid}\``;
  });
  return `session ${sessionId.slice(0, 8)} is still open, and a second process would be a second writer. Held by ${held.join('; ')}`;
}

export function rosterTrapForSession(sessionId: string, repo?: string) {
  return listRoster()
    .filter((e) => e.sessionId === sessionId && (repo === undefined || e.repo === repo))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}
