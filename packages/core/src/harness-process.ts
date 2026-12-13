import { execFileSync } from 'node:child_process';
import * as path from 'node:path';

export interface HarnessProcess {
  pid: number;
  startedAt: string;
}

export type HarnessEnding = 'ended' | 'killed' | 'gone' | 'survived';

const HARNESS_NAME = /^(codex|claude)(\.exe)?$/i;

interface ProcessRow {
  parent: number;
  name: string;
  startedAt?: string;
}

const WIN_STARTED = "$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '-' })";

function processTable(): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) ${WIN_STARTED} $($_.Name)" }`],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    );
    for (const line of out.split(/\r?\n/)) {
      const m = /^(\d+) (\d+) (\S+) (.+)$/.exec(line.trim());
      if (m) rows.set(Number(m[1]), { parent: Number(m[2]), name: m[4]!, ...(m[3] !== '-' ? { startedAt: m[3] } : {}) });
    }
    return rows;
  }
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (m) rows.set(Number(m[1]), { parent: Number(m[2]), name: path.basename(m[3]!.trim()) });
  }
  return rows;
}

function testRunnerPid(): number | undefined {
  const pid = Number(process.env.LOBSTAH_TEST_RUNNER_PID);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function walkToHarness(table: Map<number, ProcessRow>, from: number, harness?: string): { pid: number; row: ProcessRow } | undefined {
  const outermostTestProcess = testRunnerPid();
  let pid = from;
  for (let hop = 0; hop < 20 && pid > 1; hop++) {
    if (pid === outermostTestProcess) return undefined;
    const row = table.get(pid);
    if (!row) return undefined;
    if (HARNESS_NAME.test(row.name) && (harness === undefined || row.name.replace(/\.exe$/i, '').toLowerCase() === harness)) return { pid, row };
    if (!Number.isSafeInteger(row.parent) || row.parent === pid) return undefined;
    pid = row.parent;
  }
  return undefined;
}

export function harnessAncestorPid(from: number = process.ppid): number | undefined {
  try {
    return walkToHarness(processTable(), from)?.pid;
  } catch {
    return undefined;
  }
}

export function processStartedAt(pid: number): string | undefined {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue | ForEach-Object { ${WIN_STARTED} }`],
        { encoding: 'utf8', timeout: 10_000, windowsHide: true },
      ).trim();
      return out && out !== '-' ? out : undefined;
    }
    const out = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, env: { ...process.env, LC_ALL: 'C' } }).trim();
    const match = /^(\S+)\s+(.+)$/.exec(out);
    return match && !match[1]!.startsWith('Z') ? match[2] : undefined;
  } catch {
    return undefined;
  }
}

export function captureHarnessProcess(harness?: string): HarnessProcess | undefined {
  let found: { pid: number; row: ProcessRow } | undefined;
  try {
    found = walkToHarness(processTable(), process.ppid, harness);
  } catch {
    return undefined;
  }
  if (!found) return undefined;
  const startedAt = found.row.startedAt ?? processStartedAt(found.pid);
  return startedAt ? { pid: found.pid, startedAt } : undefined;
}

export function captureProcess(pid: number): HarnessProcess | undefined {
  const startedAt = processStartedAt(pid);
  return startedAt ? { pid, startedAt } : undefined;
}

export function captureLaunchedHarness(launcher: HarnessProcess): HarnessProcess | undefined {
  if (!harnessProcessAlive(launcher)) return undefined;
  try {
    const table = processTable();
    const visit = (pid: number): HarnessProcess | undefined => {
      const row = table.get(pid);
      if (!row) return undefined;
      if (HARNESS_NAME.test(row.name)) return captureProcess(pid);
      for (const [child, entry] of table) {
        if (entry.parent !== pid || child === pid) continue;
        const found = visit(child);
        if (found) return found;
      }
      return undefined;
    };
    return visit(launcher.pid);
  } catch {
    return undefined;
  }
}

export function endingProcessOwnsTrap(recorded: HarnessProcess | undefined, ending: number | undefined): boolean {
  return recorded === undefined || recorded.pid === ending;
}

export function harnessProcessAlive(proc: HarnessProcess): boolean {
  return processStartedAt(proc.pid) === proc.startedAt;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function goneWithin(proc: HarnessProcess, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (!harnessProcessAlive(proc)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
}

export async function endHarnessProcess(proc: HarnessProcess, opts: { graceMs?: number } = {}): Promise<HarnessEnding> {
  if (!harnessProcessAlive(proc)) return 'gone';
  try {
    process.kill(proc.pid, 'SIGINT');
  } catch {
    return 'gone';
  }
  if (await goneWithin(proc, opts.graceMs ?? 5_000)) return 'ended';
  try {
    process.kill(proc.pid, 'SIGKILL');
  } catch {
    return 'ended';
  }
  return (await goneWithin(proc, 2_000)) ? 'killed' : 'survived';
}
