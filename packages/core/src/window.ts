import { execFileSync } from 'node:child_process';

export interface WindowRef {
  bundleId?: string;
  termProgram?: string;
  tty?: string;
  itermSession?: string;
  tmuxPane?: string;
  tmuxSocket?: string;
  kittyWindow?: string;
  weztermPane?: string;
  entrypoint?: string;
}

function ancestorTty(): string | undefined {
  if (process.platform === 'win32') return undefined;
  try {
    let pid = process.ppid;
    for (let hop = 0; hop < 15 && pid > 1; hop++) {
      const out = execFileSync('ps', ['-o', 'ppid=,tty=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (!out) return undefined;
      const [ppid, tty] = out.split(/\s+/);
      if (tty && tty !== '??' && tty !== '?' && tty !== '-') return tty;
      pid = Number(ppid);
      if (!Number.isFinite(pid)) return undefined;
    }
  } catch {
  }
  return undefined;
}

export function captureWindow(env: NodeJS.ProcessEnv = process.env): WindowRef | undefined {
  const ref: WindowRef = {
    bundleId: env.__CFBundleIdentifier,
    termProgram: env.TERM_PROGRAM,
    itermSession: env.ITERM_SESSION_ID,
    tmuxPane: env.TMUX_PANE,
    tmuxSocket: env.TMUX_PANE ? env.TMUX?.split(',')[0] || undefined : undefined,
    kittyWindow: env.KITTY_WINDOW_ID,
    weztermPane: env.WEZTERM_PANE,
    entrypoint: env.CLAUDE_CODE_ENTRYPOINT,
    tty: ancestorTty(),
  };
  for (const k of Object.keys(ref) as Array<keyof WindowRef>) {
    if (ref[k] === undefined) delete ref[k];
  }
  return Object.keys(ref).length > 0 ? ref : undefined;
}
