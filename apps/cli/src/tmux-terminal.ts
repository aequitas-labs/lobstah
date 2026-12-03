import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { displayGrounds, groundsList, lobstahHome, tryDirLock } from '@lobstah/core';
import type { Config, DirLock } from '@lobstah/core';

const exec = promisify(execFile);

export const TMUX_SOCKET = 'lobstah';
export const TMUX_SESSION = 'lobstah';

export type TmuxRunner = (args: string[]) => Promise<string>;

export interface TmuxWindow {
  id: string;
  name: string;
  panes: number;
}

export interface TmuxPaneRef {
  tmuxPane: string;
}

export const TMUX_CONFIG = `# lobstah's own tmux server (tmux -L lobstah). lobstah writes this file only when it is missing.
set -g mouse on
set -g focus-events on
set -g history-limit 50000
set -g default-terminal "tmux-256color"
set -as terminal-features ",xterm-256color:RGB"
set-environment -g COLORTERM truecolor
set -g remain-on-exit failed
set -g automatic-rename off
set -g allow-set-title off
set -g pane-border-status top
set -g pane-border-format " #{=/-#{e|-:#{pane_width},7}/…:pane_title} "
`;

export function tmuxConfigFile(): string {
  return path.join(lobstahHome(), 'tmux.conf');
}

export function ensureTmuxConfig(file = tmuxConfigFile()): void {
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, TMUX_CONFIG);
}

const SERVER_ENV = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'LOBSTAH_HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'];

export function tmuxServerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(SERVER_ENV.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
}

export function tmuxRunner(socket = TMUX_SOCKET): TmuxRunner {
  return async (args) => {
    try {
      const { stdout } = await exec('tmux', ['-L', socket, '-f', tmuxConfigFile(), ...args], { timeout: 10_000, env: tmuxServerEnv() });
      return stdout;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('tmux is not installed — install it (macOS: `brew install tmux`) or set [soak] terminal back to "terminal"');
      }
      throw new Error(`tmux ${args[0]} failed: ${((err as { stderr?: string }).stderr ?? String(err)).trim()}`);
    }
  };
}

const WINDOW_FIELD = '|';

export async function listTmuxWindows(run: TmuxRunner): Promise<TmuxWindow[] | undefined> {
  let out: string;
  try {
    out = await run(['list-windows', '-t', `=${TMUX_SESSION}`, '-F', ['#{window_id}', '#{window_name}', '#{window_panes}'].join(WINDOW_FIELD)]);
  } catch {
    return undefined;
  }
  return out
    .split('\n')
    .filter(Boolean)
    .flatMap((line): TmuxWindow[] => {
      const first = line.indexOf(WINDOW_FIELD);
      const last = line.lastIndexOf(WINDOW_FIELD);
      if (first < 0 || first === last) return [];
      return [{ id: line.slice(0, first), name: line.slice(first + 1, last), panes: Number(line.slice(last + 1)) || 0 }];
    });
}

const windowName = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, '-') || 'traps';

export function tmuxWindowFor(cfg: Config, repo: string | undefined, windows: readonly TmuxWindow[]): string {
  if (cfg.soak.tmuxPages === 'fixed') {
    const pages = windows
      .map((w) => ({ ...w, page: /^page-([1-9][0-9]*)$/.exec(w.name)?.[1] }))
      .filter((w): w is TmuxWindow & { page: string } => w.page !== undefined)
      .sort((a, b) => Number(a.page) - Number(b.page));
    const open = pages.find((w) => w.panes < cfg.soak.tmuxPageSize);
    return open ? open.name : `page-${pages.length ? Number(pages.at(-1)!.page) + 1 : 1}`;
  }
  if (cfg.soak.tmuxPages === 'grounds') {
    const grounds = repo === undefined ? undefined : groundsList(cfg).find((g) => g.repos.includes(repo));
    return windowName(grounds ? displayGrounds(grounds.name, cfg) : 'home');
  }
  return windowName(repo ?? 'traps');
}

const PLACEMENT_STALE_MS = 30_000;
const PLACEMENT_WAIT_MS = 30_000;

export function tmuxPlacementLockFile(): string {
  return path.join(lobstahHome(), 'tmux-placement.lock');
}

async function withPlacementLock<T>(place: () => Promise<T>, waitMs = PLACEMENT_WAIT_MS): Promise<T> {
  const file = tmuxPlacementLockFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + waitMs;
  let held: DirLock | undefined;
  while (!(held = tryDirLock(file, { staleMs: PLACEMENT_STALE_MS }))) {
    if (Date.now() >= deadline) throw new Error('another throw is still placing its tmux pane; try again');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  try {
    return await place();
  } finally {
    held.release();
  }
}

export async function openTmuxPane(
  cfg: Config,
  launch: { cwd: string; command: string; trap?: string; repo?: string },
  run: TmuxRunner = tmuxRunner(),
  shell = process.env.SHELL || '/bin/zsh',
): Promise<TmuxPaneRef> {
  ensureTmuxConfig();
  const program = [shell, '-l', '-c', launch.command];
  const placed = ['-c', launch.cwd, '-P', '-F', '#{pane_id}'];
  return withPlacementLock(async () => {
    const windows = await listTmuxWindows(run);
    const name = tmuxWindowFor(cfg, launch.repo, windows ?? []);
    const window = windows?.find((w) => w.name === name);
    const out = !windows
      ? await run(['new-session', '-d', '-s', TMUX_SESSION, '-n', name, '-x', '240', '-y', '66', ...placed, ...program])
      : window
        ? await run(['split-window', '-d', '-t', window.id, ...placed, ...program])
        : await run(['new-window', '-d', '-t', `=${TMUX_SESSION}:`, '-n', name, ...placed, ...program]);
    const pane = out.trim();
    await run(['select-layout', '-t', pane, 'tiled']).catch(() => undefined);
    if (launch.trap) await run(['select-pane', '-t', pane, '-T', launch.trap]).catch(() => undefined);
    return { tmuxPane: pane };
  });
}

export async function tmuxPaneTail(pane: string, lines = 6, run: TmuxRunner = tmuxRunner()): Promise<string | undefined> {
  try {
    const screen = (await run(['capture-pane', '-p', '-t', pane])).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
    return screen.length ? screen.slice(-lines).join(' ⏎ ') : undefined;
  } catch {
    return undefined;
  }
}
