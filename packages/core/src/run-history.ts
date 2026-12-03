import fs from 'node:fs';
import * as path from 'node:path';
import { archivedDecisionDir, decisionDir, decisionsRoot, listDecisions, readArchivedDecision, readDecision, readDecisionAnswer, runCardSettled, withdrawDecision } from './decisions.js';
import { lobstahHome } from './paths.js';
import { atomicRenameSync, uniqueTempPath } from './paths.js';
import { archiveRecords } from './record-archive.js';

export type RunState = 'running' | 'succeeded' | 'failed' | 'stopped';

export interface RunDecisionOutcome {
  id: string;
  state: Exclude<RunState, 'running'>;
  exitCode: number;
  tail: string;
}

export interface RunResult {
  exitCode: number;
  timedOut: boolean;
  stopped?: boolean;
  interrupted?: boolean;
  durationMs: number;
  outputBytes: number;
  scrubbed: number;
}

export interface RunAttempt {
  id: string;
  key: string;
  scriptSha256: string;
  state: RunState;
  startedAt: string;
  finishedAt?: string;
  result?: RunResult;
  outputChars?: number;
  owner?: import('./harness-process.js').HarnessProcess;
  processes?: import('./harness-process.js').HarnessProcess[];
}

export function runHistoryDir(key: string): string | undefined {
  const cardDir = readDecision(key) ? decisionDir(key) : archivedDecisionDir(key);
  return cardDir && fs.existsSync(cardDir) ? path.join(cardDir, 'run') : undefined;
}

export function readRunAttempt(key: string): RunAttempt | undefined {
  const dir = runHistoryDir(key);
  if (!dir) return undefined;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8')) as RunAttempt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function listRunAttempts(): RunAttempt[] {
  const attempts: RunAttempt[] = [];
  for (const root of [decisionsRoot(), path.join(decisionsRoot(), '.withdrawn')]) {
    let entries: string[];
    try {
      entries = fs.readdirSync(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!/^[a-f0-9]{8}$/.test(entry)) continue;
      const attempt = readRunAttempt(`decision:${entry}`);
      if (attempt) attempts.push(attempt);
    }
  }
  return attempts;
}

export function runOutputTail(output: string): string {
  return output
    .split('\n')
    .slice(-201)
    .join('\n')
    .slice(-256 * 1024);
}

export function writeRunAttempt(attempt: RunAttempt, output: string): void {
  if (!/^[a-f0-9-]{36}$/.test(attempt.id)) throw new Error('The run card is no longer available.');
  for (let location = 0; location < 2; location++) {
    const dir = runHistoryDir(attempt.key);
    if (!dir) throw new Error('The run card is no longer available.');
    try {
      const attemptDir = path.join(dir, attempt.id);
      fs.mkdirSync(attemptDir, { recursive: true, mode: 0o700 });
      const files: Array<[string, string]> = [
        [path.join(attemptDir, 'output.log'), runOutputTail(output)],
        [path.join(attemptDir, 'state.json'), JSON.stringify(attempt, null, 2)],
        [path.join(dir, 'latest.json'), JSON.stringify(attempt, null, 2)],
      ];
      for (const [file, text] of files) {
        const temporary = uniqueTempPath(file);
        fs.writeFileSync(temporary, text, { mode: 0o600 });
        atomicRenameSync(temporary, file);
      }
    } catch (error) {
      if (dir === runHistoryDir(attempt.key)) throw error;
    }
    if (dir === runHistoryDir(attempt.key)) return;
  }
  throw new Error('The run history moved. Reload the card.');
}

export function readRunOutput(attempt: RunAttempt): string {
  const dir = runHistoryDir(attempt.key);
  if (!dir || !/^[a-f0-9-]{36}$/.test(attempt.id)) return '';
  try {
    return fs.readFileSync(path.join(dir, attempt.id, 'output.log'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

export const RECENT_RUNS_DAYS = 7;
export const RECENT_RUNS_MAX = 20;

export interface RecentRun {
  key: string;
  title: string;
  state: Exclude<RunState, 'running'>;
  exitCode?: number;
  timedOut?: true;
  durationMs?: number;
  finishedAt: string;
  dispatch?: string;
  repo?: string;
}

export function retireFinishedRuns(now = Date.now()): string[] {
  const retired: string[] = [];
  for (const d of listDecisions()) {
    if (!d.run || readDecisionAnswer(d.key) || !runCardSettled(d, now)) continue;
    try {
      withdrawDecision(d.key, 'its run finished', new Date(now));
      retired.push(d.key);
    } catch {
    }
  }
  return retired;
}

export function recentRuns(now = Date.now()): RecentRun[] {
  const since = now - RECENT_RUNS_DAYS * 86_400_000;
  const runs: RecentRun[] = [];
  for (const attempt of listRunAttempts()) {
    if (attempt.state === 'running' || !attempt.finishedAt) continue;
    const ended = Date.parse(attempt.finishedAt);
    if (!Number.isFinite(ended) || ended < since) continue;
    const standing = readDecision(attempt.key);
    if (standing && !readDecisionAnswer(attempt.key) && !runCardSettled(standing, now)) continue;
    const meta = standing ?? readArchivedDecision(attempt.key);
    if (!meta) continue;
    runs.push({
      key: attempt.key,
      title: meta.title,
      state: attempt.state,
      ...(attempt.result ? { exitCode: attempt.result.exitCode, durationMs: attempt.result.durationMs, ...(attempt.result.timedOut ? { timedOut: true as const } : {}) } : {}),
      finishedAt: attempt.finishedAt,
      ...(meta.dispatch ? { dispatch: meta.dispatch } : {}),
      ...(meta.repo ? { repo: meta.repo } : {}),
    });
  }
  return runs.sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)).slice(0, RECENT_RUNS_MAX);
}

function attemptTime(file: string): number | undefined {
  try {
    const a = JSON.parse(fs.readFileSync(file, 'utf8')) as RunAttempt;
    if (a.state === 'running') return undefined;
    const at = Date.parse(a.finishedAt ?? a.startedAt);
    return Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
}

export function pruneRunHistory(days: number, now = Date.now()): { attempts: number; cards: number; proposals: number } {
  const removed = { attempts: 0, cards: 0, proposals: 0 };
  const cutoff = now - days * 86_400_000;
  const withdrawn = path.join(decisionsRoot(), '.withdrawn');
  for (const root of [decisionsRoot(), withdrawn]) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!/^[a-f0-9]{8}$/.test(entry)) continue;
      const card = path.join(root, entry);
      const runDir = path.join(card, 'run');
      const hasRuns = fs.existsSync(runDir);
      if (!hasRuns && !readArchivedDecision(`decision:${entry}`)?.run) continue;
      if (days > 0 && root === withdrawn) {
        const latest = path.join(runDir, 'latest.json');
        const meta = readArchivedDecision(`decision:${entry}`);
        const at = fs.existsSync(latest) ? attemptTime(latest) : meta ? Date.parse(meta.askedAt) : undefined;
        if (at !== undefined && Number.isFinite(at) && at < cutoff) {
          archiveRecords([`decision:${entry}`], [card]);
          removed.attempts += hasRuns ? fs.readdirSync(runDir).filter((id) => /^[a-f0-9-]{36}$/.test(id)).length : 0;
          fs.rmSync(card, { recursive: true, force: true });
          removed.cards += 1;
          continue;
        }
      }
      if (!hasRuns) continue;
      if (days > 0) {
        for (const id of fs.readdirSync(runDir)) {
          if (!/^[a-f0-9-]{36}$/.test(id)) continue;
          const at = attemptTime(path.join(runDir, id, 'state.json'));
          if (at !== undefined && at < cutoff) {
            archiveRecords([`run:${id}`], [path.join(runDir, id)]);
            fs.rmSync(path.join(runDir, id), { recursive: true, force: true });
            removed.attempts += 1;
          }
        }
      }
    }
  }
  const proposals = path.join(lobstahHome(), 'run-proposals');
  let dispatches: string[] = [];
  try {
    dispatches = fs.readdirSync(proposals);
  } catch {
    dispatches = [];
  }
  for (const dispatch of dispatches) {
    const dir = path.join(proposals, dispatch);
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files.filter((f) => /^[a-f0-9]{64}\.json$/.test(f))) {
      let at = NaN;
      try {
        at = Date.parse((JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { at?: string }).at ?? '');
      } catch {
      }
      if (!Number.isFinite(at)) at = fs.statSync(path.join(dir, file)).mtimeMs;
      if (days <= 0 || at >= cutoff) continue;
      archiveRecords([`proposal:${dispatch}:${file.replace(/\.json$/, '')}`], [
        path.join(dir, file), path.join(dir, file.replace(/\.json$/, '')), path.join(dir, file.replace(/\.json$/, '.sh')),
      ]);
      fs.rmSync(path.join(dir, file), { force: true });
      fs.rmSync(path.join(dir, file.replace(/\.json$/, '')), { recursive: true, force: true });
      fs.rmSync(path.join(dir, file.replace(/\.json$/, '.sh')), { force: true });
      removed.proposals += 1;
    }
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch {
    }
  }
  return removed;
}
