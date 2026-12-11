import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, laneDirs, uniqueTempPath } from './paths.js';
import type { Lane, ReviewTestLimits } from './types.js';

export interface UnfinishedReviewTest {
  command: string;
  ranMs: number;
}

export type ReviewTestStop = 'timeout' | 'deadline';

export type ReviewTestOutcome =
  | { outcome: 'finished'; exitCode: number }
  | { outcome: 'stopped'; stop: ReviewTestStop; ranMs: number };

export const UNFINISHED_TESTS_FILE = 'unfinished-tests.json';
const REVIEW_TEST_POLL_MS = 1000;
const REVIEW_TEST_KILL_GRACE_MS = 2000;

export function reviewDraftNowNote(id: string): string {
  return `Stop running tests and waiting on background work. Write the review files now with what you know, then run \`lobstah report ${id} done "<one line>"\`.`;
}

export function reviewTestTimeoutMinutes(ranMs: number): number {
  return Math.max(1, Math.round(ranMs / 60_000));
}

export function unfinishedReviewTestFinding(test: UnfinishedReviewTest): string {
  return `Tests did not finish in ${reviewTestTimeoutMinutes(test.ranMs)} min: \`${test.command}\``;
}

export function readUnfinishedReviewTests(draftDir: string): UnfinishedReviewTest[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(draftDir, UNFINISHED_TESTS_FILE), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry): entry is UnfinishedReviewTest =>
      typeof entry?.command === 'string' && typeof entry?.ranMs === 'number' && Number.isFinite(entry.ranMs));
  } catch {
    return [];
  }
}

export function recordUnfinishedReviewTest(draftDir: string, test: UnfinishedReviewTest): void {
  fs.mkdirSync(draftDir, { recursive: true });
  const file = path.join(draftDir, UNFINISHED_TESTS_FILE);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify([...readUnfinishedReviewTests(draftDir), test], null, 2));
  atomicRenameSync(tmp, file);
}

export function unfinishedReviewTestsSection(draftDir: string): string | undefined {
  const unfinished = readUnfinishedReviewTests(draftDir);
  return unfinished.length ? unfinished.map(test => `- ${unfinishedReviewTestFinding(test)}`).join('\n') : undefined;
}

export function reviewWindowRemainingMs(id: string, lane: Lane): number | undefined {
  try {
    const wall = JSON.parse(fs.readFileSync(path.join(laneDirs(lane).active, id, 'wallclock.json'), 'utf8')) as { elapsedMs?: unknown; windowMs?: unknown };
    return typeof wall.elapsedMs === 'number' && typeof wall.windowMs === 'number' ? wall.windowMs - wall.elapsedMs : undefined;
  } catch {
    return undefined;
  }
}

export function reviewDraftReserveReached(windowRemainingMs: number | undefined, limits: Pick<ReviewTestLimits, 'draftReserveSecs'>): boolean {
  return windowRemainingMs !== undefined && windowRemainingMs <= limits.draftReserveSecs * 1000;
}

export function reviewTestStopFor(ranMs: number, windowRemainingMs: number | undefined, limits: Pick<ReviewTestLimits, 'commandSecs' | 'draftReserveSecs'>): ReviewTestStop | undefined {
  if (reviewDraftReserveReached(windowRemainingMs, limits)) return 'deadline';
  if (ranMs >= limits.commandSecs * 1000) return 'timeout';
  return undefined;
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    } catch { }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try { process.kill(pid, signal); } catch { }
  }
}

export function runReviewTest(opts: {
  command: string[];
  cwd?: string;
  limits: Pick<ReviewTestLimits, 'commandSecs' | 'draftReserveSecs'>;
  windowRemainingMs: () => number | undefined;
  pollMs?: number;
  now?: () => number;
}): Promise<ReviewTestOutcome> {
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const [program, ...args] = opts.command;
  const child = spawn(program!, args, { cwd: opts.cwd, stdio: 'inherit', detached: true, shell: opts.command.length === 1 });
  return new Promise((resolve) => {
    let stop: ReviewTestStop | undefined;
    let killAfterGrace: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      if (stop) return;
      stop = reviewTestStopFor(now() - startedAt, opts.windowRemainingMs(), opts.limits);
      if (!stop || child.pid === undefined) return;
      signalProcessGroup(child.pid, 'SIGTERM');
      const pid = child.pid;
      killAfterGrace = setTimeout(() => signalProcessGroup(pid, 'SIGKILL'), REVIEW_TEST_KILL_GRACE_MS);
    };
    const poll = setInterval(check, opts.pollMs ?? REVIEW_TEST_POLL_MS);
    check();
    const settle = (exitCode: number): void => {
      clearInterval(poll);
      if (killAfterGrace) clearTimeout(killAfterGrace);
      if (stop && child.pid !== undefined) signalProcessGroup(child.pid, 'SIGKILL');
      resolve(stop ? { outcome: 'stopped', stop, ranMs: now() - startedAt } : { outcome: 'finished', exitCode });
    };
    child.once('error', () => settle(127));
    child.once('exit', (code, signal) => settle(code ?? (signal ? 128 : 1)));
  });
}
