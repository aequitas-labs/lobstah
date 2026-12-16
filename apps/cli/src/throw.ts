import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import {
  dropReservation,
  endReservationLaunch,
  rememberReservationWindow,
  rememberReservationHarness,
  guardNewTraps,
  repoTrapCount,
  selectRepoTrap,
  planThrow,
  sweepGhostTraps,
  postNotice,
  postTrackedFilesRestored,
  restoreLostTrackedFiles,
  readReservation,
  readTrap,
  rememberTrapPane,
  renewReservationDeadline,
  readTrapAnchor,
  reserveTrap,
  configPermissionMode,
  normalizePermissionMode,
  rosterByAddress,
  setRosterProfile,
  shellQuote,
  terminalAppName,
  isTerminalApp,
  TERMINAL_APPS,
  trapLabel,
  withTrapRepo,
  trapRef,
  writeTrapAnchor,
  DEFAULT_TRAP_START_SECS,
  TrapCapError,
  TrapStartingError,
  type Config,
  type RosterEntry,
  type TerminalApp,
  type ThrowPlanRow,
  type TrapRegistration,
  endHarnessProcess,
} from '@lobstah/core';
import { prepareReuse, restoreWorktree } from '@lobstah/worktree';
import { codexThreadHolders, modelForHarness, toonHelp, toonKV, toonTable } from '@lobstah/core';
import { randomUUID } from 'node:crypto';
import { listCodexHooks, type CodexHookList } from './codex-hook-list.js';
import { prepareCodexServer } from './codex-server.js';
import { codexPluginReviews, codexTrapFolderTrust, codexTrapHookArgs, codexTrapHookBlockers, pluginHooksPhrase, type CodexHookOpts } from './codex-startup.js';
import { planPluginReview, pluginReviewWatch, type PluginReviewPlan } from './codex-plugin-review.js';
import { trapTabTitle } from './terminal-title.js';
import { openTmuxPane, tmuxPaneTail, type TmuxPaneRef, type TmuxRunner } from './tmux-terminal.js';
import { stopStaleCodexWriters } from './codex-stale.js';
import { releaseFinishedBranchHolder } from './cull.js';

export interface TerminalLaunch {
  cwd: string;
  env: Record<string, string>;
  argv: string[];
  preface?: string;
  trap?: string;
  repo?: string;
}

export interface TerminalAdapter {
  app: TerminalApp;
  launch(launch: TerminalLaunch): Promise<TmuxPaneRef | void>;
}

export function launchShellText(launch: TerminalLaunch): string {
  const env = Object.entries(launch.env).map(([k, v]) => `${k}=${shellQuote(v)}`);
  return [`cd ${shellQuote(launch.cwd)} &&`, ...(launch.preface ? [`{ ${launch.preface}; } &&`] : []), ...env, ...launch.argv.map(shellQuote)].join(' ');
}

const execFileP = promisify(execFile);

const APPLESCRIPT: Record<Exclude<TerminalApp, 'tmux'>, string[]> = {
  terminal: ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'],
  iterm: [
    'on run argv',
    'tell application "iTerm"',
    'activate',
    'set w to (create window with default profile)',
    'tell current session of w to write text (item 1 of argv)',
    'end tell',
    'end run',
  ],
};

export async function tellTerminalApp(app: Exclude<TerminalApp, 'tmux'>, script: string[], shellText: string): Promise<void> {
  try {
    await execFileP('osascript', [...script.flatMap((line) => ['-e', line]), shellText], { timeout: 30_000 });
  } catch (err) {
    const detail = ((err as { stderr?: string }).stderr ?? (err instanceof Error ? err.message : String(err))).trim();
    throw new Error(
      `${terminalAppName(app)} did not open a tab: ${detail}` +
        (/not allowed|-1743|not authori[sz]ed/i.test(detail) ? ' — allow this terminal to control it in System Settings › Privacy & Security › Automation' : ''),
    );
  }
}

export function tmuxTerminalAdapter(cfg: Config, run?: TmuxRunner): TerminalAdapter {
  return {
    app: 'tmux',
    launch: (launch) => openTmuxPane(cfg, { cwd: launch.cwd, command: launchShellText(launch), trap: launch.trap, repo: launch.repo }, run),
  };
}

export function macTerminalAdapter(app: Exclude<TerminalApp, 'tmux'>): TerminalAdapter {
  return {
    app,
    async launch(launch) {
      if (process.platform !== 'darwin') throw new Error(`${terminalAppName(app)} runs only on macOS`);
      await tellTerminalApp(app, APPLESCRIPT[app], launchShellText(launch));
    },
  };
}

export interface StartCommand extends TerminalLaunch {
  unapplied: string[];
  mode: string;
}

export function startMode(config?: Record<string, string>, bypass?: boolean): string {
  if (bypass || config?.bypass === 'true') return 'bypassPermissions';
  return normalizePermissionMode(config?.permissionMode) ?? 'auto';
}

export function nextStartMode(cfg: Pick<Config, 'repos' | 'harness'>, entry: Pick<RosterEntry, 'repo' | 'profile' | 'harness'>): string {
  const configured = configPermissionMode(cfg, entry.repo, entry.profile?.harness ?? entry.harness);
  return startMode({ ...(configured ? { permissionMode: configured } : {}), ...entry.profile?.config });
}

export function harnessCommand(opts: {
  harness: string;
  cwd: string;
  ticket?: string;
  prompt?: string;
  resume?: string;
  model?: string;
  config?: Record<string, string>;
  bypass?: boolean;
  remoteControl?: string;
}): StartCommand {
  if (!opts.ticket && !opts.prompt) throw new Error('a start command requires a ticket or configured sign-on prompt');
  const unapplied: string[] = [];
  const mode = startMode(opts.config, opts.bypass);
  if (opts.harness === 'claude') {
    const argv = ['claude'];
    if (opts.resume) argv.push('--resume', opts.resume);
    if (opts.model) argv.push('--model', opts.model);
    if (mode === 'bypassPermissions') argv.push('--dangerously-skip-permissions');
    else argv.push('--permission-mode', mode);
    for (const [key, value] of Object.entries(opts.config ?? {})) {
      if (key === 'effort') argv.push('--effort', value);
      else if (key !== 'permissionMode' && key !== 'bypass') unapplied.push(key);
    }
    if (opts.remoteControl) argv.push('--remote-control', opts.remoteControl);
    argv.push(opts.prompt ?? `/lobstah:trap soak --ticket ${opts.ticket}`);
    return { cwd: opts.cwd, env: { CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' }, argv, unapplied, mode };
  }
  if (opts.harness === 'codex') {
    const argv = ['codex', '--cd', opts.cwd, '-c', 'tui.terminal_title=[]'];
    if (opts.model) argv.push('-m', opts.model);
    if (mode === 'bypassPermissions') argv.push('--dangerously-bypass-approvals-and-sandbox');
    else if (mode === 'auto') argv.push('--sandbox', 'danger-full-access', '--ask-for-approval', 'on-request', '-c', 'approvals_reviewer="auto_review"');
    else if (mode !== 'default') unapplied.push(`permissionMode=${mode}`);
    for (const [key, value] of Object.entries(opts.config ?? {})) {
      if (key === 'effort') argv.push('-c', `model_reasoning_effort=${JSON.stringify(value)}`);
      else if (key !== 'permissionMode' && key !== 'bypass') unapplied.push(key);
    }
    if (opts.remoteControl) argv.splice(1, 0, '--remote', 'unix://');
    if (opts.resume) argv.push('resume', opts.resume);
    argv.push(opts.prompt ?? `$lobstah:trap soak --ticket ${opts.ticket}`);
    return { cwd: opts.cwd, env: {}, argv, unapplied, mode };
  }
  throw new Error(`no start command for harness ${opts.harness}`);
}

export function startCommand(row: ThrowPlanRow, entry: RosterEntry, ticket: string, bypass?: boolean, remoteControl?: boolean): StartCommand {
  const resume = row.action === 'resume';
  const harness = row.harness ?? entry.harness;
  const claudeResumesFromTranscriptDir = resume && harness !== 'codex';
  const cwd = claudeResumesFromTranscriptDir ? (row.resumeFrom ?? entry.worktree) : entry.worktree;
  return harnessCommand({
    harness,
    cwd,
    ticket,
    ...(bypass ? { bypass } : {}),
    ...(remoteControl ? { remoteControl: entry.name } : {}),
    ...(resume ? { resume: entry.sessionId } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.config ? { config: row.config } : {}),
  });
}

export interface ThrowResult {
  trap: string;
  action: 'resume' | 'cold' | 'new';
  why: string;
  checkout: 'kept' | 'recreated' | 'created';
  terminal: TerminalApp;
  harness: string;
  command: string;
  unapplied: string[];
  mode: string;
  registration: TrapRegistration;
  seconds: number;
}

type Launched = Pick<ThrowResult, 'trap' | 'action' | 'why' | 'checkout' | 'terminal' | 'harness' | 'command' | 'mode'> & { timeoutSecs: number; folderTrust?: string };

export interface ThrowOptions {
  cfg: Config;
  fresh?: boolean;
  harness?: string;
  by?: string;
  timeoutSecs?: number;
  adapter?: (app: TerminalApp) => TerminalAdapter;
  pollMs?: number;
  batch?: string;
  onLaunch?: (launched: Launched) => void;
  reason?: string;
  bypass?: boolean;
  remoteControl?: boolean;
  listHooks?: typeof listCodexHooks;
  prepareCodexServer?: (cwd: string, trapId: string) => Promise<void>;
  stopStale?: boolean;
  stopStaleWriters?: typeof stopStaleCodexWriters;
  tmux?: TmuxRunner;
  now?: () => number;
}

export function startTimeoutSecs(opts: Pick<ThrowOptions, 'cfg' | 'timeoutSecs'>, harness: string): number {
  return opts.timeoutSecs ?? (harness === 'codex' ? opts.cfg.soak.codexStartSecs : DEFAULT_TRAP_START_SECS);
}

export const SIGN_ON_SLEEP_GAP_MS = 60_000;
const SIGN_ON_POLL_MS = 500;

export interface SignOnPoll {
  expired: boolean;
  asleepMs: number;
}

export class SignOnClock {
  private waitedMs = 0;
  private lastPollAt: number;

  constructor(
    private readonly windowMs: number,
    private readonly pollMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.lastPollAt = now();
  }

  poll(): SignOnPoll {
    const at = this.now();
    const stepMs = Math.max(0, at - this.lastPollAt);
    this.lastPollAt = at;
    const slept = stepMs > SIGN_ON_SLEEP_GAP_MS;
    this.waitedMs += slept ? Math.min(stepMs, this.pollMs) : stepMs;
    return { expired: this.waitedMs >= this.windowMs, asleepMs: slept ? stepMs - Math.min(stepMs, this.pollMs) : 0 };
  }
}

export class ThrowTimeoutError extends Error {}

export class ThrowPendingError extends ThrowTimeoutError {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveAdapter(opts: ThrowOptions, terminal: unknown, label: string, from: string): TerminalAdapter {
  if (!isTerminalApp(terminal)) {
    throw new Error(`cannot throw ${label}: terminal "${String(terminal)}" (${from}) is not supported — use ${TERMINAL_APPS.join(' or ')}`);
  }
  if (opts.adapter) return opts.adapter(terminal);
  return terminal === 'tmux' ? tmuxTerminalAdapter(opts.cfg) : macTerminalAdapter(terminal);
}

async function giveUp(trapId: string, label: string, repo: string | undefined, retry: string, started: number, reason: string): Promise<void> {
  const reservation = dropReservation(trapId);
  if (!reservation) return;
  await endReservationLaunch(reservation);
  postNotice({
    kind: 'trap-start-failed',
    text: `trap ${label} did not come back: ${reason}. Its reservation is withdrawn — \`${retry}\` tries again.`,
    refId: trapId,
    repo,
    dedupeKey: `throw-failed-${trapId}-${started}`,
  });
}

export function codexStallReason(cwd: string, opts: CodexHookOpts = {}): string {
  const blockers = codexTrapHookBlockers(cwd, opts);
  if (blockers.length === 0) return 'no hook would hold it at Codex\'s hook review';
  const others = blockers.filter((b) => !b.plugin || opts.pluginHooks === 'trust');
  const reviews = opts.pluginHooks === 'trust' ? [] : codexPluginReviews(blockers);
  const named = others.map((b) => `${b.key} (\`${b.command}\`, ${b.reason})`).join('; ');
  return [
    ...(others.length ? [`Codex is likely waiting at "Hooks need review" for ${named} — trust them in that session's /hooks`] : []),
    ...(reviews.length
      ? [`Codex needs you to review ${pluginHooksPhrase(reviews)} — in that session press Esc to start without them, or trust them there`]
      : []),
  ].join('; ');
}

export function codexScreenNote(screen: string, threadId: string | undefined, holders: (thread: string) => number[] = codexThreadHolders): string | undefined {
  if (/open in another app/i.test(screen)) {
    const pids = threadId ? holders(threadId) : [];
    const who = pids.length ? `Codex process ${pids.join(', ')}` : 'another Codex process';
    return `${who} still holds this trap's thread (Codex shows that as "open in another app"), so this one can't take a turn: re-throw with --stop-stale to stop it first`;
  }
  if (/hooks need review|hook approval required/i.test(screen)) {
    return 'Codex is asking to review hooks. In that pane, press Esc to continue without them, or trust them in /hooks. If they\'re lobstah\'s own, stow and re-throw it instead';
  }
  return undefined;
}

async function launchAndWait(
  opts: ThrowOptions,
  w: { trapId: string; name?: string; label: string; repo?: string; sessionId?: string; retry: string; ticket: string; command: StartCommand; adapter: TerminalAdapter; started: number; launched: Omit<Launched, 'command' | 'mode' | 'timeoutSecs'> },
): Promise<ThrowResult> {
  const timeoutSecs = startTimeoutSecs(opts, w.launched.harness);
  let opened: TmuxPaneRef | undefined;
  let folderTrust: string | undefined;
  let review: PluginReviewPlan | undefined;
  const pluginHooks = opts.cfg.soak.codexPluginHooks;
  w.command.preface = `lobstah soak remember-window --ticket ${w.ticket}`;
  try {
    if (w.launched.harness === 'codex') {
      const folder = codexTrapFolderTrust(w.command.cwd, w.trapId);
      folderTrust = folder.detail;
      if (w.command.argv.includes('--remote')) {
        await (opts.prepareCodexServer ?? prepareCodexServer)(w.command.cwd, w.trapId);
      }
      const listed = await (opts.listHooks ?? listCodexHooks)(w.command.cwd);
      w.command.argv.splice(1, 0, '-c', 'check_for_update_on_startup=false', ...folder.args, ...codexTrapHookArgs({ cwd: w.command.cwd, listed, pluginHooks }));
      review = planPluginReview(w.command.cwd, { listed, pluginHooks, tmux: w.adapter.app === 'tmux' });
    }
    opened = (await w.adapter.launch({ ...w.command, trap: w.name ? trapTabTitle(w.name, w.repo) : w.label, ...(w.repo ? { repo: w.repo } : {}) })) || undefined;
    if (opened) {
      const window = { ...opened, tmuxSocket: 'lobstah' };
      rememberTrapPane(w.trapId, window);
      rememberReservationWindow(w.ticket, window);
    }
  } catch (err) {
    await giveUp(w.trapId, w.label, w.repo, w.retry, w.started, err instanceof Error ? err.message : String(err));
    throw err;
  }
  const command = launchShellText({ ...w.command, preface: w.command.preface?.replace(w.ticket, '<ticket>'), argv: w.command.argv.map((a) => a.replace(w.ticket, '<ticket>')) });
  opts.onLaunch?.({ ...w.launched, command, mode: w.command.mode, timeoutSecs, ...(folderTrust ? { folderTrust } : {}) });
  const reviewWatch = pluginReviewWatch(review, { label: w.label, trapId: w.trapId, repo: w.repo, pane: opened?.tmuxPane, run: opts.tmux, started: w.started });
  const pollMs = opts.pollMs ?? SIGN_ON_POLL_MS;
  const clock = new SignOnClock(timeoutSecs * 1000, pollMs, opts.now);
  renewReservationDeadline(w.trapId, { kind: 'launched', at: (opts.now ?? Date.now)(), startSecs: timeoutSecs });
  for (;;) {
    rememberReservationHarness(w.ticket);
    const reg = readTrap(w.trapId);
    const fresh = reg !== undefined && Date.parse(reg.signedOnAt) >= w.started - 1000;
    if (fresh && reg.firstParkedAt) {
      return {
        ...w.launched,
        command,
        mode: w.command.mode,
        harness: reg.harness,
        unapplied: w.command.unapplied,
        registration: reg,
        seconds: Math.round((Date.now() - w.started) / 1000),
      };
    }
    const { expired, asleepMs } = clock.poll();
    if (asleepMs > 0) renewReservationDeadline(w.trapId, { kind: 'slept', asleepMs });
    if (expired) {
      const screen = opened ? await tmuxPaneTail(opened.tmuxPane, undefined, opts.tmux) : undefined;
      const note = screen && w.launched.harness === 'codex' ? codexScreenNote(screen, readTrap(w.trapId)?.sessionId ?? w.sessionId) : undefined;
      const shows = screen ? `; its tmux pane ${opened!.tmuxPane} shows: ${screen}${note ? ` — ${note}` : ''}` : '';
      if (fresh) throw new (w.launched.harness === 'codex' ? ThrowPendingError : ThrowTimeoutError)(`${w.label} signed on but has not listened within ${timeoutSecs}s — it is live; check its session${shows}`);
      if (w.launched.harness === 'codex') {
        throw new ThrowPendingError(`${w.label} has not signed on within ${timeoutSecs}s; ${folderTrust}; ${codexStallReason(w.command.cwd, { listed: await (opts.listHooks ?? listCodexHooks)(w.command.cwd), pluginHooks })}; its ticket remains valid for late sign-on — check its terminal, or withdraw with \`lobstah stow --wt ${w.trapId}\` before retrying${shows}`);
      }
      await giveUp(w.trapId, w.label, w.repo, w.retry, w.started, `no sign-on within ${timeoutSecs}s`);
      throw new ThrowTimeoutError(`${w.label} did not sign on within ${timeoutSecs}s; its reservation is withdrawn and the roster is unchanged${shows}`);
    }
    await reviewWatch.tick();
    await sleep(pollMs);
  }
}

export async function throwTrap(opts: ThrowOptions & { address: string }): Promise<ThrowResult> {
  if (opts.harness && !['claude', 'codex'].includes(opts.harness)) throw new Error('--harness takes claude or codex');
  const started = Date.now();
  const rostered = rosterByAddress(opts.address);
  if (rostered) sweepGhostTraps(opts.cfg.soak.ttlSecs * 1000, Date.now(), opts.cfg.soak.pausedTtlSecs * 1000, { deadOnly: true, trapId: rostered.trapId });
  let [row] = planThrow(opts.cfg, { names: [opts.address] }, { harness: opts.harness });
  let entry = rosterByAddress(opts.address);
  if (!row || !entry) throw new Error(`no roster record for ${opts.address} — \`lobstah man roster\` lists the traps a throw can bring back`);
  const label = trapLabel(entry);
  if (entry.state === 'ghosted' && entry.harness === 'codex' && entry.harnessProcess && !readTrap(entry.trapId) && !readReservation(entry.trapId) &&
      (row.action === 'cold' || row.action === 'resume' || row.sessionHeld)) {
    const ending = await endHarnessProcess(entry.harnessProcess);
    if (ending === 'survived') throw new Error(`not throwing ${label}: Codex process ${entry.harnessProcess.pid} is still running`);
    [row] = planThrow(opts.cfg, { names: [opts.address] }, { harness: opts.harness });
    if (!row) throw new Error(`no roster record for ${opts.address}`);
  }
  if (row.sessionHeld && opts.stopStale && entry.harness === 'codex' && entry.sessionId) {
    const stopped = await (opts.stopStaleWriters ?? stopStaleCodexWriters)(entry.sessionId);
    const survived = stopped.filter((s) => s.ending === 'survived').map((s) => s.pid);
    if (survived.length) throw new Error(`not throwing ${label}: Codex process ${survived.join(', ')} still holds its thread after SIGKILL`);
    [row] = planThrow(opts.cfg, { names: [opts.address] }, { harness: opts.harness });
    if (!row) throw new Error(`no roster record for ${opts.address}`);
  }
  if (row.sessionHeld) throw new Error(`not throwing ${label}: ${row.why}`);
  if (row.action === 'skip') throw new TrapStartingError(`not throwing ${label}: ${row.why}`);
  if (row.action === 'unresolved') throw new Error(`cannot throw ${label}: ${row.why}`);
  if (opts.fresh) { row.action = 'cold'; row.why = 'fresh session requested'; }
  if (opts.harness) {
    entry = setRosterProfile(entry.trapId, { harness: opts.harness }) ?? entry;
  }
  const terminal = row.terminal ?? 'terminal';
  const adapter = resolveAdapter(opts, terminal, label, row.terminalFrom ?? 'default');
  const repo = opts.cfg.repos[entry.repo!]!;
  const harness = row.harness ?? entry.harness;
  const codexServer = onCodexServer(opts, harness);
  const retry = `lobstah man throw ${entry.name}${opts.remoteControl ? ' --remote-control' : ''}`;

  const { ticket } = reserveTrap({
    repo: entry.repo!,
    harness: row.harness,
    name: entry.name,
    startSecs: startTimeoutSecs(opts, row.harness ?? entry.harness),
    by: opts.by,
    returning: { trapId: entry.trapId, worktree: entry.worktree },
    ...(repo.traps !== undefined ? { maxTraps: repo.traps } : {}),
    startMode: startMode(row.config, opts.bypass),
    ...(opts.remoteControl && harness === 'claude' ? { remoteControl: true } : {}),
    ...(codexServer ? { codexServer } : {}),
    ...(opts.batch ? { batch: opts.batch } : {}),
  });

  let checkout: ThrowResult['checkout'] = 'kept';
  let command: StartCommand;
  try {
    if (row.checkout === 'recreate') {
      const soakBranch = entry.soakBranch ?? `lobstah/soak-${entry.trapId}`;
      const branch = entry.branch ?? soakBranch;
      const restored = await restoreWorktree(repo, entry.worktree, {
        branch, ref: trapRef(entry.trapId), releaseBranchHolder: releaseFinishedBranchHolder, fallbackBranch: soakBranch,
      });
      if (restored.heldBranch) {
        postNotice({
          kind: 'trap-branch-held',
          text: `trap ${label} started on ${restored.branch} because ${restored.heldBranch.branch} is checked out at ${restored.heldBranch.holder}. Release that checkout to put the trap back on ${restored.heldBranch.branch}.`,
          refId: entry.trapId,
          repo: entry.repo,
        });
      }
      if (restored.rewrittenRevision) {
        postNotice({
          kind: 'trap-branch-rewritten',
          text: `trap ${label} now follows rewritten branch ${branch} at ${restored.rewrittenRevision.current}; it contains the patches from ${restored.rewrittenRevision.recorded}.`,
          refId: entry.trapId,
          repo: entry.repo,
        });
      }
      writeTrapAnchor(restored.dir, {
        trapId: entry.trapId,
        name: entry.name,
        createdBy: 'soak',
        ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
        repo: entry.repo,
        ...(entry.soakBranch ? { branch: entry.soakBranch } : {}),
      });
      checkout = 'recreated';
    } else if (readTrapAnchor(entry.worktree)?.trapId === entry.trapId) {
      const restoredFiles = restoreLostTrackedFiles(entry.worktree);
      if (restoredFiles > 0) postTrackedFilesRestored(entry.worktree, restoredFiles, entry.trapId);
      if (repo.setup?.length) await prepareReuse(repo, entry.worktree);
    }
    command = startCommand(row, entry, ticket, opts.bypass, opts.remoteControl || codexServer);
  } catch (err) {
    await giveUp(entry.trapId, label, entry.repo, retry, started, err instanceof Error ? err.message : String(err));
    throw err;
  }
  return launchAndWait(opts, {
    trapId: entry.trapId,
    name: entry.name,
    ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
    label,
    repo: entry.repo,
    retry,
    ticket,
    command,
    adapter,
    started,
    launched: { trap: label, action: row.action, why: row.why, checkout, terminal, harness: row.harness ?? entry.harness },
  });
}

export function freshProfile(cfg: Config, repoKey: string, harnessFlag?: string): { harness: string; model?: string; config?: Record<string, string> } {
  const repo = cfg.repos[repoKey]?.harness ?? {};
  const harness = harnessFlag ?? repo.default ?? cfg.harness.default ?? 'claude';
  const { model } = modelForHarness(harness, repo.model ?? cfg.harness.model);
  const effort = repo.effort ?? cfg.harness.effort;
  const permissionMode = configPermissionMode(cfg, repoKey, harness);
  const config = { ...(effort ? { effort } : {}), ...(permissionMode ? { permissionMode } : {}) };
  return { harness, ...(model ? { model } : {}), ...(Object.keys(config).length ? { config } : {}) };
}

export function onCodexServer(opts: Pick<ThrowOptions, 'cfg' | 'remoteControl'>, harness: string | undefined): boolean {
  return harness === 'codex' && (opts.remoteControl === true || opts.cfg.soak.codexRemoteControl);
}

export async function throwNew(opts: ThrowOptions & { repo: string; harness?: string; request?: string }): Promise<ThrowResult> {
  const started = Date.now();
  const repo = opts.cfg.repos[opts.repo];
  if (!repo) throw new Error(`no repo "${opts.repo}" is configured (configured: ${Object.keys(opts.cfg.repos).join(', ') || 'none'})`);
  guardNewTraps(opts.cfg, opts.repo, 1, opts.reason);
  const profile = freshProfile(opts.cfg, opts.repo, opts.harness);
  const codexServer = onCodexServer(opts, profile.harness);
  const remoteControl = opts.remoteControl && profile.harness === 'claude';
  const terminal = opts.cfg.soak.terminal ?? 'terminal';
  const adapter = resolveAdapter(opts, terminal, `a new ${opts.repo} trap`, opts.cfg.soak.terminal ? 'config' : 'default');
  const { reservation, ticket } = reserveTrap({
    repo: opts.repo,
    harness: profile.harness,
    startSecs: startTimeoutSecs(opts, profile.harness),
    by: opts.by,
    ...(opts.request ? { request: opts.request } : {}),
    creationReason: opts.reason?.trim() || `no free live or stowed ${opts.repo} trap existed at creation`,
    maxTraps: repo.traps,
    startMode: startMode(profile.config, opts.bypass),
    ...(remoteControl ? { remoteControl } : {}),
    ...(codexServer ? { codexServer } : {}),
    ...(opts.batch ? { batch: opts.batch } : {}),
  });
  const label = trapLabel(reservation);
  const command = harnessCommand({
    harness: profile.harness,
    cwd: repo.path,
    ticket,
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.config ? { config: profile.config } : {}),
    ...(opts.bypass ? { bypass: true } : {}),
    ...(remoteControl || codexServer ? { remoteControl: reservation.name } : {}),
  });
  return launchAndWait(opts, {
    trapId: reservation.trapId,
    name: reservation.name,
    label,
    repo: opts.repo,
    retry: `lobstah man throw --new --repo ${opts.repo}${opts.remoteControl ? ' --remote-control' : ''}`,
    ticket,
    command,
    adapter,
    started,
    launched: { trap: label, action: 'new', why: reservation.creationReason!, checkout: 'created', terminal, harness: profile.harness },
  });
}

export interface BatchResult {
  trap: string;
  repo?: string;
  result: 'resumed' | 'cold' | 'new' | 'skipped' | 'starting' | 'failed';
  why: string;
  seconds?: number;
}

export async function throwBatch(
  opts: ThrowOptions & ({ rows: ThrowPlanRow[] } | { repo: string; count: number; harness?: string }),
): Promise<BatchResult[]> {
  const batch = opts.batch ?? randomUUID();
  const each = { ...opts, batch };
  const jobs: Array<Promise<BatchResult>> = [];
  if ('rows' in opts) {
    for (const row of opts.rows) {
      const trap = trapLabel(row);
      if (row.action === 'skip' || row.action === 'unresolved') {
        jobs.push(Promise.resolve({ trap, result: 'skipped', why: row.why }));
        continue;
      }
      jobs.push(
        throwTrap({ ...each, address: `wt:${row.trapId}` }).then(
          (r) => ({ trap, repo: row.repo, result: r.action === 'resume' ? 'resumed' : 'cold', why: r.why, seconds: r.seconds }) as BatchResult,
          (err: unknown) => ({ trap, repo: row.repo, result: err instanceof ThrowPendingError ? 'starting' : err instanceof TrapCapError ? 'skipped' : 'failed', why: err instanceof Error ? err.message : String(err) }) as BatchResult,
        ),
      );
    }
  } else {
    guardNewTraps(opts.cfg, opts.repo, opts.count, opts.reason);
    for (let i = 0; i < opts.count; i++) {
      jobs.push(
        throwNew({ ...each, reason: opts.reason ?? `requested batch of ${opts.count} new traps; no reusable trap at batch start`, repo: opts.repo, ...(opts.harness ? { harness: opts.harness } : {}) }).then(
          (r) => ({ trap: r.trap, repo: opts.repo, result: 'new', why: r.why, seconds: r.seconds }) as BatchResult,
          (err: unknown) => ({ trap: `new ${opts.repo} trap ${i + 1}`, result: err instanceof ThrowPendingError ? 'starting' : 'failed', why: err instanceof Error ? err.message : String(err) }) as BatchResult,
        ),
      );
    }
  }
  const results = await Promise.all(jobs);
  const count = (r: BatchResult['result']) => results.filter((x) => x.result === r).length;
  const failed = results.filter((r) => r.result === 'failed');
  const back = count('resumed') + count('cold') + count('new');
  postNotice({
    kind: 'trap-batch',
    text:
      `batch throw settled: ${back} available (${count('resumed')} resumed, ${count('cold')} cold, ${count('new')} new), ` +
      `${count('skipped')} skipped, ${failed.length} failed` +
      (count('starting') ? `, ${count('starting')} still starting` : '') +
      (failed.length ? ` — failed: ${failed.map((f) => withTrapRepo(f.repo, f.trap)).join(', ')}` : '') +
      (back ? ` — available: ${results.filter((r) => r.result === 'resumed' || r.result === 'cold' || r.result === 'new').map((r) => withTrapRepo(r.repo, r.trap)).join(', ')}` : ''),
    refId: batch,
    ...('repo' in opts ? { repo: opts.repo } : {}),
    by: opts.by,
  });
  return results;
}

export async function trapForRepo(opts: ThrowOptions & { repo: string; harness?: string }): Promise<{ registration?: TrapRegistration; action: 'reused' | 'resumed' | 'cold' | 'new' | 'waiting'; why: string }> {
  const choice = selectRepoTrap(opts.cfg, opts.repo, opts.harness);
  if (choice.action === 'reuse') return { registration: choice.registration, action: 'reused', why: choice.why };
  if (choice.action === 'wait') return { action: 'waiting', why: choice.why };
  if (choice.action === 'return') {
    const r = await throwTrap({ ...opts, address: `wt:${choice.row.trapId}` });
    return { registration: r.registration, action: r.action === 'resume' ? 'resumed' : 'cold', why: choice.why };
  }
  const count = repoTrapCount(opts.cfg, opts.repo);
  if (count.limit !== undefined && count.used >= count.limit) return { action: 'waiting', why: `${count.text}; waiting for a free trap` };
  const r = await throwNew({ ...opts, reason: choice.why });
  return { registration: r.registration, action: 'new', why: choice.why };
}

export function launchedText(launched: Launched, timeoutSecs = launched.timeoutSecs): string {
  return toonKV({
    trap: launched.trap,
    start: launched.action,
    why: launched.why,
    checkout: launched.checkout,
    terminal: terminalAppName(launched.terminal),
    mode: launched.mode,
    command: launched.command,
    ...(launched.folderTrust ? { folderTrust: launched.folderTrust } : {}),
    waiting: `for sign-on and first park (up to ${timeoutSecs}s)`,
  });
}

export function backText(result: ThrowResult): string {
  const address = result.registration.name ?? `wt:${result.registration.trapId}`;
  return [
    toonKV({
      back: `${result.trap} is listening (${result.seconds}s)`,
      session: result.registration.sessionId,
      harness: result.harness,
      mode: result.mode,
      ...(result.unapplied.length ? { unapplied: `profile config ${result.unapplied.join(', ')} has no ${result.harness} flag; not applied` } : {}),
    }),
    toonHelp([`lobstah dispatch --repo <key> --for ${address} --brief <file.md>   (address work to it)`]),
  ].join('\n');
}

export function batchText(results: BatchResult[]): string {
  return toonTable('throw', results.map((r) => ({ trap: r.trap, result: r.result, seconds: r.seconds ?? '', why: r.why })), ['trap', 'result', 'seconds', 'why']);
}
