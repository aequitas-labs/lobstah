import { execFileSync, spawn } from 'node:child_process';
import type { StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  checkHeavyLine, COMPILED_BINARY, formatHeavyHistory, formatHeavyView, heavyDir, heavyHistory, heavyRunningText, heavyView, heavyWorkerEnv, heavyWorkers,
  joinHeavyLine, laneDirs, leaveHeavyLineUnslotted, laneOf, loadConfig, ordinal, readTrap, readStatusLog, readWorktreeLock, releaseHeavyTicket,
  sendTrapMessage, sendMessageOnce, heavyResultDeliveryId, heavyResultText, setHeavyGroup, tickHeavyTicket, toonKV, trapIdAbove,
} from '@lobstah/core';
import type { Descriptor, HeavyJoin, Lane } from '@lobstah/core';

const POLL_MS = 2000;
export const LINE_BUSY_MS = 60_000;
const TICK_MS = 5000;
const EXIT_CANCELLED = 75;
const LOG_KEEP_MS = 7 * 86_400_000;
const BG_ENV = 'LOBSTAH_HEAVY_BG';
const TICKET_ENV = 'LOBSTAH_HEAVY_TICKET';
const RELAY_ENV = 'LOBSTAH_HEAVY_RELAY';

const say = (line: string): void => {
  process.stderr.write(`heavy: ${line}\n`);
};

function gitRepoName(cwd: string): string | undefined {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim();
    return path.basename(path.dirname(common));
  } catch {
    return undefined;
  }
}

function worktreeRootAbove(dir: string): string | undefined {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
    if (path.dirname(at) === at) return undefined;
  }
}

function descriptorRepo(id: string, lane: Lane): string | undefined {
  try {
    return (JSON.parse(fs.readFileSync(path.join(laneDirs(lane).active, id, 'descriptor.json'), 'utf8')) as Descriptor).repo;
  } catch {
    return undefined;
  }
}

export function heavyIdentity(cwd: string, env: NodeJS.ProcessEnv = process.env): Omit<HeavyJoin, 'pid' | 'command'> {
  const out: Omit<HeavyJoin, 'pid' | 'command'> = {};
  const session = (env.CLAUDE_CODE_SESSION_ID ?? env.CODEX_THREAD_ID ?? env.CODEX_SESSION_ID)?.trim();
  if (session) out.session = session;
  const trapId = trapIdAbove(cwd);
  const reg = trapId ? readTrap(trapId) : undefined;
  if (reg) {
    out.trap = reg.trapId;
    if (reg.name) out.label = reg.name;
    if (reg.repo) out.repo = reg.repo;
    const lane = reg.claimed ? laneOf(reg.claimed) : undefined;
    if (reg.claimed && lane) {
      out.dispatch = reg.claimed;
      out.lane = lane;
    }
  } else {
    const root = worktreeRootAbove(cwd);
    const lock = root ? readWorktreeLock(root) : undefined;
    if (lock && lock.kind !== 'warm') {
      out.dispatch = lock.id;
      out.lane = lock.lane;
      const repo = descriptorRepo(lock.id, lock.lane);
      if (repo) out.repo = repo;
    }
  }
  if (!out.repo) {
    const repo = gitRepoName(cwd);
    if (repo) out.repo = repo;
  }
  return out;
}

export function commandLabel(argv: string[]): string {
  const label = argv.join(' ');
  return label.length > 60 ? `${label.slice(0, 59)}…` : label;
}

function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  const n = signal ? os.constants.signals[signal] : undefined;
  return n ? 128 + n : 1;
}

export function windowsCommand(argv: string[], platform: NodeJS.Platform = process.platform): [string, string[], boolean] {
  if (platform !== 'win32' || /\.exe$/i.test(argv[0]!)) return [argv[0]!, argv.slice(1), false];
  const quote = (arg: string) => (/^[\w\-./\\:=@]+$/.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`);
  return [quote(argv[0]!), argv.slice(1).map(quote), true];
}

function runChild(argv: string[], env: NodeJS.ProcessEnv, hooks: { input?: Buffer; log?: string; relay?: boolean; onGroup?: (group: number) => void; onTick?: () => void } = {}): Promise<number> {
  const ownProcessGroup = !hooks.relay && process.platform !== 'win32' && !process.stdin.isTTY;
  return new Promise((resolve) => {
    const relay = hooks.log && !hooks.relay;
    const self = COMPILED_BINARY ? [] : [fs.realpathSync(process.argv[1]!)];
    const command = relay ? [process.execPath, ...self, 'heavy', '--', ...argv] : argv;
    const [file, args, shell] = windowsCommand(command);
    const output = hooks.relay && hooks.log ? fs.createWriteStream(hooks.log, { flags: 'a', mode: 0o600 }) : undefined;
    output?.on('error', error => say(`could not retain output: ${error.message}`));
    const stdio: StdioOptions = [hooks.input ? 'pipe' : 'inherit', output ? 'pipe' : 'inherit', output ? 'pipe' : 'inherit'];
    const child = spawn(file, args, { stdio, env: relay ? { ...env, [RELAY_ENV]: '1' } : env, detached: ownProcessGroup, shell, windowsHide: true });
    if (output) {
      child.stdout?.pipe(process.stdout, { end: false });
      child.stderr?.pipe(process.stderr, { end: false });
      child.stdout?.pipe(output, { end: false });
      child.stderr?.pipe(output, { end: false });
    }
    if (hooks.input) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(hooks.input);
    }
    const forward = (signal: NodeJS.Signals) => () => {
      if (!ownProcessGroup || child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
      }
    };
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const handlers = signals.map((s) => [s, forward(s)] as const);
    for (const [s, h] of handlers) process.on(s, h);
    const timer = hooks.onTick ? setInterval(hooks.onTick, TICK_MS) : undefined;
    let finished = false;
    const finish = (code: number) => {
      if (finished) return;
      finished = true;
      if (timer) clearInterval(timer);
      for (const [s, h] of handlers) process.off(s, h);
      if (output && !output.destroyed) output.end(() => resolve(code));
      else resolve(code);
    };
    if (ownProcessGroup && child.pid !== undefined) hooks.onGroup?.(child.pid);
    child.once('error', (err) => {
      say(`could not start ${argv[0]}: ${err.message}`);
      finish(127);
    });
    child.once('close', (code, signal) => finish(exitCodeOf(code, signal)));
  });
}

type Outcome = { exit: number; ranCommand: boolean; seq?: number; reason?: string };

export async function runInLine(
  argv: string[],
  baseEnv: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  opts: { label?: string; input?: Buffer; log?: string } = {},
): Promise<Outcome> {
  const { input } = opts;
  if (baseEnv[TICKET_ENV]) return { exit: await runChild(argv, baseEnv, { input }), ranCommand: true };
  const unqueued = async (err: unknown, joinedSeq?: number): Promise<Outcome> => {
    say(`running without a slot: the line failed (${err instanceof Error ? err.message : String(err)})`);
    if (joinedSeq === undefined) return { exit: await runChild(argv, baseEnv, { input }), ranCommand: true };
    try {
      leaveHeavyLineUnslotted(joinedSeq);
    } catch {
    }
    let exit: number | undefined;
    try {
      exit = await runChild(argv, baseEnv, { input });
      return { exit, ranCommand: true, seq: joinedSeq };
    } finally {
      try {
        releaseHeavyTicket(joinedSeq, exit);
      } catch {
      }
    }
  };

  let seq: number;
  const who = heavyIdentity(cwd, baseEnv);
  let log = opts.log;
  if (!log && (who.dispatch || who.trap) && !process.stdin.isTTY) {
    try { log = createLog(); } catch (error) { say(`could not retain output: ${error instanceof Error ? error.message : String(error)}`); }
  }
  try {
    seq = joinHeavyLine({ ...who, ...(log ? { log } : {}), pid: process.pid, command: opts.label ?? argv.join(' ') }).seq;
  } catch (err) {
    return unqueued(err);
  }

  const personLeavesLine = () => {
    try {
      releaseHeavyTicket(seq);
    } catch {
    }
    process.exit(130);
  };
  const exitKeepingPlaceForRetry = (code: number) => () => process.exit(code);
  const onTerm = exitKeepingPlaceForRetry(143);
  const onHup = exitKeepingPlaceForRetry(129);
  process.on('SIGINT', personLeavesLine);
  process.on('SIGTERM', onTerm);
  process.on('SIGHUP', onHup);
  const stopWaitingHandlers = () => {
    process.off('SIGINT', personLeavesLine);
    process.off('SIGTERM', onTerm);
    process.off('SIGHUP', onHup);
  };

  let announced = false;
  let slot = 0;
  let slots = 0;
  let busySince: number | undefined;
  for (;;) {
    let step;
    try {
      step = checkHeavyLine(seq);
    } catch (err) {
      stopWaitingHandlers();
      return unqueued(err, seq);
    }
    if (step.kind === 'busy') {
      busySince ??= Date.now();
      if (Date.now() - busySince < LINE_BUSY_MS) continue;
      stopWaitingHandlers();
      return unqueued(new Error('the heavy line stayed locked'), seq);
    }
    busySince = undefined;
    if (step.kind === 'run') {
      ({ slot, slots } = step);
      break;
    }
    if (step.kind === 'cancelled') {
      stopWaitingHandlers();
      say(`left the line without running: ${step.reason}`);
      return { exit: EXIT_CANCELLED, ranCommand: false, seq, reason: step.reason };
    }
    if (step.kind === 'lost') {
      stopWaitingHandlers();
      return unqueued(new Error('its ticket disappeared'));
    }
    if (!announced) {
      announced = true;
      const running = heavyRunningText(step.running);
      say(`in line, ${ordinal(step.position)}.${running ? ` Running: ${running}` : ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  stopWaitingHandlers();
  say(`running, slot ${slot} of ${slots}`);

  let workers = 0;
  try {
    workers = heavyWorkers(loadConfig().heavy);
  } catch {
  }
  const env = { ...baseEnv, [TICKET_ENV]: String(seq), ...(workers ? heavyWorkerEnv(workers, baseEnv) : {}) };
  let exit: number | undefined;
  try {
    exit = await runChild(argv, env, {
      input,
      ...(log && !opts.log ? { log } : {}),
      onGroup: (group) => {
        try {
          setHeavyGroup(seq, group);
        } catch {
        }
      },
      onTick: () => {
        try {
          if (tickHeavyTicket(seq)) say('past the time limit: this is still running');
        } catch {
        }
      },
    });
    return { exit, ranCommand: true, seq };
  } finally {
    try {
      releaseHeavyTicket(seq, exit);
    } catch {
    }
  }
}

function pruneLogs(dir: string, now = Date.now()): void {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > LOG_KEEP_MS) fs.rmSync(file, { force: true });
    } catch {
    }
  }
}

function createLog(): string {
  const dir = path.join(heavyDir(), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  pruneLogs(dir);
  const log = path.join(dir, `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}.log`);
  fs.closeSync(fs.openSync(log, 'ax', 0o600));
  return log;
}

function startBackground(argv: string[]): void {
  const log = createLog();
  const fd = fs.openSync(log, 'a');
  try {
    const self = [...(COMPILED_BINARY ? [] : [fs.realpathSync(process.argv[1]!)])];
    const child = spawn(process.execPath, [...self, 'heavy', '--', ...argv], {
      detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, [BG_ENV]: log }, windowsHide: true,
    });
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
  console.log(toonKV({ heavy: 'in the background', command: commandLabel(argv), log, result: "this dispatch's inbox" }));
}

function postResult(who: ReturnType<typeof heavyIdentity>, argv: string[], log: string, outcome: Outcome): void {
  const text = outcome.ranCommand
    ? heavyResultText({ command: commandLabel(argv), exit: outcome.exit, log })
    : `heavy: ${commandLabel(argv)} did not run: ${outcome.reason ?? 'removed from the line'}\nlog: ${log}`;
  try {
    if (who.dispatch && who.lane) {
      const entry = readStatusLog(who.dispatch, who.lane).at(-1);
      const pauseAt = entry?.verb === 'paused' && entry.waitingOn === 'heavy' ? entry.at : undefined;
      sendMessageOnce(who.dispatch, who.lane, heavyResultDeliveryId({ seq: outcome.seq, joinedAt: log, dispatch: who.dispatch }, pauseAt), text, 'heavy');
    }
    else if (who.trap) sendTrapMessage(who.trap, 'heavy', text);
  } catch (err) {
    say(`could not post the result: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const NO_COMMIT = /^0+$/;

function changedPaths(cwd: string, remote: string, localSha: string, remoteSha: string): string[] | undefined {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, maxBuffer: 64 * 1024 * 1024 });
  let base = remoteSha;
  const createsBranch = NO_COMMIT.test(remoteSha);
  if (createsBranch) {
    const found = [`refs/remotes/${remote}/HEAD`, `refs/remotes/${remote}/main`, `refs/remotes/${remote}/master`].flatMap((ref) => {
      try {
        return [git('merge-base', localSha, ref).trim()];
      } catch {
        return [];
      }
    })[0];
    if (!found) return undefined;
    base = found;
  }
  try {
    return git('diff', '--name-only', '-z', base, localSha).split('\0').filter(Boolean);
  } catch {
    return undefined;
  }
}

export function isLightPush(refs: string, remote: string, cwd: string, light: { lightRefs: string[]; lightPaths: string[] } | undefined): boolean {
  const lines = refs.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((line) => {
    const [, localSha, remoteRef, remoteSha] = line.split(/\s+/);
    if (!localSha || !remoteRef || !remoteSha) return false;
    const deletesBranch = NO_COMMIT.test(localSha);
    if (deletesBranch) return true;
    if (light?.lightRefs.includes(remoteRef)) return true;
    if (!light?.lightPaths.length) return false;
    const changed = changedPaths(cwd, remote, localSha, remoteSha);
    return !!changed?.length && changed.every((file) => light.lightPaths.some((prefix) => file.startsWith(prefix)));
  });
}

export async function heavyPushHook(argv: string[]): Promise<void> {
  const input = fs.readFileSync(0);
  const cwd = process.cwd();
  let light = false;
  try {
    const repo = heavyIdentity(cwd).repo;
    light = isLightPush(input.toString('utf8'), argv[1] ?? 'origin', cwd, repo ? loadConfig().heavy.repos[repo] : undefined);
  } catch {
  }
  const { exit } = light
    ? { exit: await runChild(argv, process.env, { input }) }
    : await runInLine(argv, process.env, cwd, { label: 'git push', input });
  process.exit(exit);
}

function runsHeadless(who: Pick<HeavyJoin, 'dispatch' | 'trap'>): boolean {
  return who.dispatch !== undefined && who.trap === undefined;
}

export async function heavyCommand(argv: string[], opts: { bg?: boolean; json?: boolean; history?: boolean }): Promise<void> {
  if (opts.history) {
    if (argv.length || opts.bg) throw new Error('heavy --history cannot run a command');
    const history = heavyHistory();
    console.log(opts.json ? JSON.stringify(history, null, 2) : formatHeavyHistory(history));
    return;
  }
  if (process.env[RELAY_ENV]) {
    const view = heavyView();
    const seq = Number(process.env[TICKET_ENV]);
    const ticket = [...view.running, ...view.over].find(ticket => ticket.seq === seq);
    if (!ticket?.log) throw new Error('the heavy output relay has no live ticket');
    const env = { ...process.env };
    delete env[RELAY_ENV];
    const exit = await runChild(argv, env, { log: ticket.log, relay: true });
    try { releaseHeavyTicket(seq, exit); } catch { }
    process.exit(exit);
  }
  if (argv.length === 0) {
    if (opts.bg) throw new Error('heavy --bg needs a command: lobstah heavy --bg -- <command>');
    const view = heavyView();
    console.log(opts.json ? JSON.stringify(view, null, 2) : formatHeavyView(view));
    return;
  }
  if (opts.bg && runsHeadless(heavyIdentity(process.cwd()))) {
    say("a headless run ends with its turn and can't wait on --bg, so this runs in the foreground");
    const outcome = await runInLine(argv);
    process.exit(outcome.exit);
  }
  if (opts.bg) {
    startBackground(argv);
    return;
  }
  const log = process.env[BG_ENV];
  if (log) {
    const env = { ...process.env };
    delete env[BG_ENV];
    const who = heavyIdentity(process.cwd(), env);
    const outcome = await runInLine(argv, env, process.cwd(), { log });
    postResult(who, argv, log, outcome);
    process.exit(outcome.exit);
  }
  const outcome = await runInLine(argv);
  process.exit(outcome.exit);
}
