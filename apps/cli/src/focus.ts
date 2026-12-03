import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { linkMismatch, loadConfig, readTrap, trapIdAt, trapLastSeen, validSessionLink } from '@lobstah/core';
import type { TrapRegistration } from '@lobstah/core';
import { TMUX_SOCKET } from './tmux-terminal.js';
import { systemBoatName } from './wharf-login.js';

const exec = promisify(execFile);
export type FocusStep = 'link' | 'iterm' | 'tmux' | 'terminal' | 'vscode' | 'app';
export type FocusResult = { focused: true; step: FocusStep; message: string } | { focused: false; reason: string };
export type FileRunner = (file: string, args: string[]) => Promise<void>;
export type FileReader = (file: string, args: string[]) => Promise<string>;

const runFile: FileRunner = async (file, args) => {
  await exec(file, args, { timeout: 5000, maxBuffer: 64 * 1024 });
};
const readFile: FileReader = async (file, args) => (await exec(file, args, { timeout: 5000, maxBuffer: 64 * 1024 })).stdout;

const ITERM_SCRIPT = `on run argv
  set targetId to item 1 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if id of s contains targetId then
            select t
            select w
            activate
            return "focused"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  error "session not found"
end run`;

const TERMINAL_SCRIPT = `on run argv
  set targetTty to item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if (tty of t as string) ends with targetTty then
          set selected of t to true
          set frontmost of w to true
          activate
          return "focused"
        end if
      end repeat
    end repeat
  end tell
  error "tab not found"
end run`;

const TERMINAL_RUN_SCRIPT = `on run argv
  tell application "Terminal"
    do script (item 1 of argv)
    activate
  end tell
end run`;

const BUNDLE_RE = /^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;
const TTY_RE = /^ttys[0-9]{3,5}$/;
const ITERM_RE = /^w[0-9]+t[0-9]+p[0-9]+:([A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12})$/;
const TMUX_RE = /^%(0|[1-9][0-9]*)$/;
const SOCKET_RE = /^\/[^\x00-\x1f\x7f]+$/;
const PANE_RE = /^[1-9][0-9]*$/;
const VSCODE_RE = /(?:VSCode|Cursor|windsurf)/;
const hasControlCharacter = (value: string): boolean => /[\x00-\x1f\x7f]/.test(value);
const SHELL_SAFE_PATH_RE = /^\/[A-Za-z0-9_./-]+$/;
const SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

let cachedMachineName: string | undefined;
export function machineName(): string {
  return (cachedMachineName ??= systemBoatName());
}

export interface AttachViewer {
  onMachine: boolean;
  machine: string;
}

export function tmuxAttachCommand(win: TrapRegistration['window'], viewer: AttachViewer): string | undefined {
  const pane = win?.tmuxPane;
  if (typeof pane !== 'string' || !TMUX_RE.test(pane)) return undefined;
  const socket = win?.tmuxSocket;
  if (socket !== undefined && (typeof socket !== 'string' || !SHELL_SAFE_PATH_RE.test(socket) || path.posix.normalize(socket) !== socket)) return undefined;
  const server = socket ? `-S ${socket}` : `-L ${TMUX_SOCKET}`;
  if (viewer.onMachine) return `tmux ${server} attach -t ${pane}`;
  return SSH_HOST_RE.test(viewer.machine) ? `ssh ${viewer.machine} -t tmux ${server} attach -r -t ${pane}` : undefined;
}

interface PaneView {
  session: string;
  window: string;
  tty: string;
}

async function paneViews(read: FileReader, server: string[], pane: string): Promise<PaneView[] | undefined> {
  try {
    const holders = (await read('tmux', [...server, 'list-panes', '-a', '-f', `#{==:#{pane_id},${pane}}`, '-F', '#{session_id} #{window_id}'])).split('\n').filter(Boolean).map((line) => line.split(' '));
    const window = holders[0]?.[1];
    if (!window) return [];
    const sessions = new Set(holders.map(([session]) => session));
    const clients = (await read('tmux', [...server, 'list-clients', '-F', '#{session_id} #{window_id} #{client_activity} #{client_tty}'])).split('\n').filter(Boolean).map((line) => line.split(' '));
    return clients
      .map(([session = '', current = '', activity = '', tty = '']) => ({ session, window, tty: tty.replace(/^\/dev\//, ''), shows: current === window, activity: Number(activity) || 0 }))
      .filter((c) => sessions.has(c.session) && c.tty)
      .sort((a, b) => Number(b.shows) - Number(a.shows) || b.activity - a.activity);
  } catch {
    return undefined;
  }
}

function safeWorktree(reg: TrapRegistration): boolean {
  const folder = reg.worktree;
  if (!path.isAbsolute(folder) || /[\x00-\x1f\x7f]/.test(folder) || path.normalize(folder) !== folder) return false;
  try {
    return fs.statSync(folder).isDirectory() && trapIdAt(folder) === reg.trapId;
  } catch {
    return false;
  }
}

export interface FocusOptions {
  platform?: NodeJS.Platform;
  run?: FileRunner;
  read?: FileReader;
  machine?: string;
  openTerminal?: boolean;
}

export async function focusRegistration(
  reg: TrapRegistration,
  options: FocusOptions = {},
): Promise<FocusResult> {
  const platform = options.platform ?? process.platform;
  const machine = options.machine ?? machineName();
  const run = options.run ?? runFile;
  const read = options.read ?? readFile;
  const attempt = async (file: string, args: string[], step: FocusStep, message: string): Promise<FocusResult | undefined> => {
    try {
      await run(file, args);
      return { focused: true, step, message };
    } catch {
      return undefined;
    }
  };
  const win = reg.window;
  if (reg.link !== undefined && !validSessionLink(reg.link))
    return { focused: false, reason: 'Invalid recorded session link' };

  if (win?.itermSession !== undefined && (typeof win.itermSession !== 'string' || hasControlCharacter(win.itermSession) || !ITERM_RE.test(win.itermSession)))
    return { focused: false, reason: 'Invalid recorded iTerm2 session id' };
  if (win?.tty !== undefined && (typeof win.tty !== 'string' || hasControlCharacter(win.tty) || !TTY_RE.test(win.tty)))
    return { focused: false, reason: 'Invalid recorded tty' };
  if (win?.bundleId !== undefined && (typeof win.bundleId !== 'string' || hasControlCharacter(win.bundleId) || !BUNDLE_RE.test(win.bundleId)))
    return { focused: false, reason: 'Invalid recorded bundle id' };
  if (win?.tmuxPane !== undefined && (typeof win.tmuxPane !== 'string' || hasControlCharacter(win.tmuxPane) || !TMUX_RE.test(win.tmuxPane)))
    return { focused: false, reason: 'Invalid recorded tmux pane' };
  if (win?.tmuxSocket !== undefined && (typeof win.tmuxSocket !== 'string' || !SOCKET_RE.test(win.tmuxSocket) || path.posix.normalize(win.tmuxSocket) !== win.tmuxSocket))
    return { focused: false, reason: 'Invalid recorded tmux socket' };
  if (win?.kittyWindow !== undefined && (typeof win.kittyWindow !== 'string' || hasControlCharacter(win.kittyWindow) || !PANE_RE.test(win.kittyWindow)))
    return { focused: false, reason: 'Invalid recorded kitty window' };
  if (win?.weztermPane !== undefined && (typeof win.weztermPane !== 'string' || hasControlCharacter(win.weztermPane) || !PANE_RE.test(win.weztermPane)))
    return { focused: false, reason: 'Invalid recorded WezTerm pane' };
  if (win?.bundleId && VSCODE_RE.test(win.bundleId) && !safeWorktree(reg))
    return { focused: false, reason: 'Recorded editor worktree does not match this trap' };

  if (validSessionLink(reg.link) && linkMismatch(reg.link, win) === undefined) {
    const opener: [string, string[]] = platform === 'darwin' ? ['open', [reg.link]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', reg.link]] : ['xdg-open', [reg.link]];
    const result = await attempt(opener[0], opener[1], 'link', `Opened the session link on ${machine}`);
    if (result) return result;
  }
  if (platform !== 'darwin') return { focused: false, reason: 'Window focus is not supported on this platform' };
  if (!win) return { focused: false, reason: 'This trap did not record a window' };

  const iterm = typeof win.itermSession === 'string' ? ITERM_RE.exec(win.itermSession) : null;
  if (iterm) {
    const result = await attempt('osascript', ['-e', ITERM_SCRIPT, '--', iterm[1]!], 'iterm', `Focused the iTerm2 session on ${machine}`);
    if (result) return result;
  }
  if (typeof win.tmuxPane === 'string') {
    const paneServerArgs = win.tmuxSocket ? ['-S', win.tmuxSocket] : ['-L', TMUX_SOCKET];
    const pane = win.tmuxPane;
    const select = (window: string) => attempt('tmux', [...paneServerArgs, 'select-window', '-t', window, ';', 'select-pane', '-t', pane, ';',
      'if-shell', '-F', '-t', pane, '#{window_zoomed_flag}', '', `resize-pane -Z -t ${pane}`], 'tmux', 'Selected the trap\'s tmux pane.');
    const views = await paneViews(read, paneServerArgs, pane);
    for (const view of (views ?? []).filter((v) => TTY_RE.test(v.tty))) {
      const raised = await attempt('osascript', ['-e', TERMINAL_SCRIPT, '--', view.tty], 'tmux', `Selected the trap's tmux pane and raised its Terminal window on ${machine}`);
      if (raised && await select(`${view.session}:${view.window}`)) return raised;
    }
    if (await select(views?.[0] ? `${views[0].session}:${views[0].window}` : pane)) {
      if (views?.length) return { focused: true, step: 'tmux', message: `Selected the pane on ${machine}, it's open in another app` };
      const command = tmuxAttachCommand(win, { onMachine: true, machine });
      if (views && command && options.openTerminal) {
        const opened = await attempt('osascript', ['-e', TERMINAL_RUN_SCRIPT, '--', command], 'tmux', `Opened a Terminal window on ${machine}`);
        if (opened) return opened;
      }
      const attach = command ?? (win.tmuxSocket ? `tmux -S ${win.tmuxSocket} attach` : `tmux -L ${TMUX_SOCKET} attach`);
      return { focused: false, reason: `Selected the trap's tmux pane on ${machine}, but no Terminal window shows it — run \`${attach}\`` };
    }
  }
  if (win.termProgram === 'Apple_Terminal' && typeof win.tty === 'string' && TTY_RE.test(win.tty)) {
    const result = await attempt('osascript', ['-e', TERMINAL_SCRIPT, '--', win.tty], 'terminal', `Focused the Terminal tab on ${machine}`);
    if (result) return result;
  }
  const tmuxServerStarter = win.termProgram === 'tmux';
  const showingAppBundle = typeof win.bundleId === 'string' && BUNDLE_RE.test(win.bundleId) && !tmuxServerStarter ? win.bundleId : undefined;
  if (showingAppBundle && VSCODE_RE.test(showingAppBundle) && safeWorktree(reg)) {
    const result = await attempt('open', ['-b', showingAppBundle, reg.worktree], 'vscode', `Opened the trap worktree in its editor on ${machine}`);
    if (result) return result;
  }
  if (showingAppBundle) {
    const result = await attempt('open', ['-b', showingAppBundle], 'app', `Brought the app forward on ${machine}, the exact window is not known`);
    if (result) return result;
  }
  return { focused: false, reason: 'No recorded window could be focused' };
}

export function liveTrap(trapId: string): TrapRegistration | undefined {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(trapId)) return undefined;
  const reg = readTrap(trapId);
  if (!reg || reg.trapId !== trapId) return undefined;
  return Date.now() - trapLastSeen(reg) <= loadConfig().soak.ttlSecs * 1000 ? reg : undefined;
}

export async function focusTrap(trapId: string, options: { platform?: NodeJS.Platform; run?: FileRunner; read?: FileReader; machine?: string } = {}): Promise<FocusResult> {
  const reg = liveTrap(trapId);
  return reg ? focusRegistration(reg, options) : { focused: false, reason: 'Trap is not live' };
}
