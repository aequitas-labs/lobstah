import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Lane, NormalizedEvent } from './types.js';
import { uniqueTempPath, atomicRenameSync, activityPath } from './paths.js';

export const ACTIVITY_KINDS = ['tool', 'message', 'thinking', 'waiting'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export interface Activity {
  at: string;
  kind: ActivityKind;
  summary: string;
}

export const ACTIVITY_SUMMARY_MAX = 80;

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}/i,
  /\b(?:gh[posur]_|github_pat_|glpat-|xox[abprs]-|npm_|hf_)[A-Za-z0-9_-]{16,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/,
  /\bbearer\b/i,
  /(?:token|secret|passw(?:or)?d|pwd|api[-_]?key|auth|credential|private[-_]?key)[^\s]*[=:]/i,
];

const LONG_KEY_LIKE_RUN = /[A-Za-z0-9+/_=-]{24,}/g;
const ENV_ASSIGNMENT_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_COMMAND_FLAG = /^(-\w*c|\/c|-command)$/i;

function looksSecret(word: string): boolean {
  if (SECRET_PATTERNS.some((re) => re.test(word))) return true;
  for (const longRun of word.match(LONG_KEY_LIKE_RUN) ?? []) {
    const lettersAndDigitsMixed = /[0-9]/.test(longRun) && /[A-Za-z]/.test(longRun);
    if (lettersAndDigitsMixed) return true;
  }
  return false;
}

export function redactSummary(s: string, max = ACTIVITY_SUMMARY_MAX): string {
  const clean = s
    .replace(/[\r\n\t]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => (looksSecret(w) ? '[redacted]' : w))
    .join(' ');
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'pwsh', 'powershell', 'cmd']);

export function commandWord(command: string): string | undefined {
  let words = command.trim().split(/\s+/).filter(Boolean);
  while (words.length > 0 && ENV_ASSIGNMENT_PREFIX.test(words[0]!)) words = words.slice(1);
  if (words[0] === 'env') {
    words = words.slice(1);
    while (words.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || words[0]!.startsWith('-'))) words = words.slice(1);
  }
  const first = words[0];
  if (!first) return undefined;
  const name = baseName(first.replace(/^["']|["']$/g, '')).replace(/\.(exe|cmd|bat)$/i, '');
  const shellWrapsCommand = SHELLS.has(name.toLowerCase()) && words[1] && SHELL_COMMAND_FLAG.test(words[1]);
  if (shellWrapsCommand) {
    return commandWord(words.slice(2).join(' ').replace(/^["']/, '')) ?? name;
  }
  return name || undefined;
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? p;
}

function isWindowsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

export function relativeTarget(p: string, root?: string): string {
  if (!root) return baseName(p);
  const win = isWindowsPath(p) || isWindowsPath(root);
  const lib = win ? path.win32 : path.posix;
  if (!lib.isAbsolute(p)) return p.replace(/\\/g, '/');
  const rel = lib.relative(win ? root : root.replace(/\\/g, '/'), p);
  if (!rel || rel.startsWith('..') || lib.isAbsolute(rel)) return `…/${baseName(p)}`;
  return rel.replace(/\\/g, '/');
}

export function urlHost(u: string): string | undefined {
  try {
    return new URL(u).host || undefined;
  } catch {
    return undefined;
  }
}

export function toolTarget(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const i = input as Record<string, unknown>;
  const str = (k: string) => (typeof i[k] === 'string' && (i[k] as string).length > 0 ? (i[k] as string) : undefined);
  const file = str('file_path') ?? str('notebook_path') ?? str('path');
  if (file) return file;
  const command = str('command') ?? (Array.isArray(i.command) ? i.command.map(String).join(' ') : undefined);
  if (command) return commandWord(command);
  const url = str('url');
  if (url) return urlHost(url);
  const changes = i.changes;
  if (Array.isArray(changes) && changes.length > 0) {
    const first = changes[0] as { path?: unknown };
    if (typeof first?.path === 'string') return first.path;
  }
  return str('subagent_type') ?? str('skill');
}

export function toolSummary(name: string, target: string | undefined, root?: string): string {
  const looksPath = target !== undefined && (/[\\/]/.test(target) || isWindowsPath(target));
  const shown = target === undefined ? '' : looksPath ? relativeTarget(target, root) : target;
  return redactSummary(shown ? `${name} ${shown}` : name);
}

export function activityFromEvent(ev: NormalizedEvent, root?: string): Omit<Activity, 'at'> | undefined {
  const data = ev.data ?? {};
  switch (ev.type) {
    case 'tool-start': {
      const name = typeof data.name === 'string' && data.name ? data.name : 'tool';
      const target = typeof data.target === 'string' ? data.target : undefined;
      return { kind: 'tool', summary: toolSummary(name, target, root) };
    }
    case 'text':
      return { kind: 'message', summary: 'writing a message' };
    case 'thinking':
      return { kind: 'thinking', summary: 'thinking' };
    case 'runner': {
      if (typeof data.on === 'string') return { kind: 'waiting', summary: redactSummary(`waiting on ${data.on}`) };
      if (typeof data.waiting === 'string') return { kind: 'waiting', summary: redactSummary(`waiting for an answer (${data.waiting})`) };
      if (data.holding === 'background') return { kind: 'waiting', summary: 'waiting on background work' };
      return undefined;
    }
    default:
      return undefined;
  }
}

function atomicWrite(file: string, content: string): void {
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, content);
  atomicRenameSync(tmp, file);
}

export function writeActivity(id: string, lane: Lane, a: Activity): void {
  const safe: Activity = { at: a.at, kind: a.kind, summary: redactSummary(a.summary) };
  atomicWrite(activityPath(id, lane), JSON.stringify(safe));
}

export function readActivity(id: string, lane: Lane): Activity | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(activityPath(id, lane), 'utf8')) as Activity;
    if (typeof parsed.at !== 'string' || typeof parsed.summary !== 'string') return undefined;
    if (!(ACTIVITY_KINDS as readonly string[]).includes(parsed.kind)) return undefined;
    const untrustedSummary = parsed.summary;
    return { ...parsed, summary: redactSummary(untrustedSummary) };
  } catch {
    return undefined;
  }
}

export function ageLabel(ms: number): string {
  const s = Math.max(0, ms / 1000);
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 172800) return `${(s / 3600).toFixed(1)}h`;
  return `${Math.round(s / 86400)}d`;
}

export interface ActivityView extends Activity {
  ageSecs: number;
  stale: boolean;
}

export function activityView(a: Activity | undefined, staleSecs: number, now = Date.now()): ActivityView | undefined {
  if (!a) return undefined;
  const ageSecs = Math.max(0, Math.round((now - (Date.parse(a.at) || 0)) / 1000));
  return { ...a, ageSecs, stale: ageSecs > staleSecs };
}

export function activityLine(v: ActivityView): string {
  return `${v.stale ? 'stale: ' : ''}${v.summary} (${ageLabel(v.ageSecs * 1000)} ago)`;
}

export interface ActivityTrackerOpts {
  throttleMs?: number;
  root?: string;
  now?: () => number;
}

export class ActivityTracker {
  private lastWriteAt = -Infinity;
  private lastKind: ActivityKind | undefined;
  private pending: Activity | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly throttleMs: number;
  private readonly now: () => number;

  constructor(
    private readonly write: (a: Activity) => void,
    private readonly opts: ActivityTrackerOpts = {},
  ) {
    this.throttleMs = opts.throttleMs ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  observe(ev: NormalizedEvent): void {
    const derived = activityFromEvent(ev, this.opts.root);
    if (derived) this.offer({ at: new Date(this.now()).toISOString(), ...derived });
  }

  offer(a: Activity): void {
    const t = this.now();
    if (a.kind !== this.lastKind || t - this.lastWriteAt >= this.throttleMs) {
      this.emit(a, t);
      return;
    }
    this.pending = a;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.flush();
      }, Math.max(0, this.throttleMs - (t - this.lastWriteAt)));
      this.timer.unref?.();
    }
  }

  flush(): void {
    if (!this.pending) return;
    const a = this.pending;
    this.emit(a, this.now());
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }

  private emit(a: Activity, t: number): void {
    this.pending = undefined;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.lastWriteAt = t;
    this.lastKind = a.kind;
    try {
      this.write(a);
    } catch {
    }
  }
}
