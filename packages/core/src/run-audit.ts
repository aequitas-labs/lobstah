import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { lobstahHome } from './paths.js';
import { withDirLock } from './dir-lock.js';

export interface RunAuditEntry {
  at: string;
  key: string;
  title: string;
  dispatch?: string;
  postedBy: string;
  proposedBy?: string;
  scriptSha256: string;
  cwd: string;
  credentialId: string;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  outputBytes: number;
  scrubbed: number;
  prev: string;
  hash: string;
}

export function runAuditFile(): string {
  return path.join(lobstahHome(), 'run', 'audit.jsonl');
}

const lineHash = (entry: Omit<RunAuditEntry, 'hash'>): string => createHash('sha256').update(JSON.stringify(entry)).digest('hex');

export function readRunAudit(file = runAuditFile()): { entries: RunAuditEntry[]; intact: boolean } {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { entries: [], intact: true };
  }
  const entries: RunAuditEntry[] = [];
  let prev = 'genesis';
  let intact = true;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: RunAuditEntry;
    try {
      entry = JSON.parse(line) as RunAuditEntry;
    } catch {
      intact = false;
      continue;
    }
    const { hash, ...rest } = entry;
    if (entry.prev !== prev || lineHash(rest) !== hash) intact = false;
    prev = hash;
    entries.push(entry);
  }
  return { entries, intact };
}

export function appendRunAudit(entry: Omit<RunAuditEntry, 'prev' | 'hash'>, file = runAuditFile()): RunAuditEntry {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withDirLock(`${file}.lock`, () => {
    const prev = readRunAudit(file).entries.at(-1)?.hash ?? 'genesis';
    const body = { ...entry, prev };
    const line: RunAuditEntry = { ...body, hash: lineHash(body) };
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return line;
  }, { staleMs: 5000, waitMs: 5000, pauseMs: 20, busy: () => new Error('the run audit is busy; try again') });
}
