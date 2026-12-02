import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { uniqueTempPath, atomicRenameSync, laneDirs, lobstahHome, parsePrRef, prStandingKinds, readEvidence, readPr, readStackEpochs, readDecision, readDecisionAnswer, readReport, readWatch, statusStateHash } from '@lobstah/core';
import type { Lane, PrEvidence } from '@lobstah/core';
import { hostedItemExists, isHostedKey } from './hosted-view.js';

export interface Ack {
  key: string;
  kind: string;
  stateHash: string;
  at: string;
  by: string;
}

export function acksDir(): string {
  return path.join(lobstahHome(), 'acks');
}

export function ackFile(key: string): string {
  return path.join(acksDir(), `${key.replace(/[^A-Za-z0-9._-]+/g, '_')}.json`);
}

export function readAck(key: string): Ack | undefined {
  try {
    const a = JSON.parse(fs.readFileSync(ackFile(key), 'utf8')) as Ack;
    return a.key === key ? a : undefined;
  } catch {
    return undefined;
  }
}

export function listAcks(): Ack[] {
  let files: string[];
  try {
    files = fs.readdirSync(acksDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(acksDir(), f), 'utf8')) as Ack];
    } catch {
      return [];
    }
  });
}

export function writeAck(a: Ack): void {
  fs.mkdirSync(acksDir(), { recursive: true });
  const file = ackFile(a.key);
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(a, null, 2)}\n`);
  atomicRenameSync(tmp, file);
}

export function removeAck(key: string): boolean {
  const file = ackFile(key);
  const existed = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return existed;
}

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);

export { statusStateHash };

export function prStateHash(pr: PrEvidence): string {
  if (prStandingKinds(pr).includes('pr:ready')) return prReadyStateHash(pr.headSha);
  return sha({
    headSha: pr.headSha,
    state: pr.state,
    draft: pr.draft,
    reviewDecision: pr.reviewDecision,
    mergeStateStatus: pr.mergeStateStatus,
    checks: pr.checks,
    unresolvedThreads: pr.review?.unresolvedThreads,
    changesRequested: pr.review?.changesRequested ?? false,
    repair: pr.repair ? { headSha: pr.repair.headSha, kind: pr.repair.kind, status: pr.repair.status, reason: pr.repair.reason, stoppedAt: pr.repair.stoppedAt } : undefined,
  });
}

const prReadyStateHash = (headSha: string) => sha({ 'pr:ready': headSha });

export function currentAck(key: string, stateHash: string): Ack | undefined {
  const a = readAck(key);
  return a && a.stateHash === stateHash ? a : undefined;
}

export function pruneStaleAcks(standing: Array<{ key: string; stateHash: string; headSha?: string }>): string[] {
  const items = new Map(standing.map((s) => [s.key, s]));
  const pruned: string[] = [];
  for (const a of listAcks()) {
    const item = items.get(a.key);
    const readyAckOnSameHead = a.kind === 'pr:ready' && item?.headSha && a.stateHash === prReadyStateHash(item.headSha);
    if (readyAckOnSameHead) continue;
    const standingHash = item?.stateHash;
    if (standingHash !== undefined && standingHash !== a.stateHash && removeAck(a.key)) pruned.push(a.key);
  }
  return pruned;
}

export function ackItemExists(key: string, culling: ReadonlySet<string> = new Set()): boolean {
  if (key.startsWith('stack:')) {
    const stack = readStackEpochs()[key.slice('stack:'.length)];
    return stack ? Object.keys(stack.heads).some((pr) => readPr(pr)?.state === 'OPEN') : readPr(key.slice('stack:'.length))?.state === 'OPEN';
  }
  if (key.startsWith('watch:')) return readWatch(key.slice('watch:'.length)) !== undefined;
  if (isHostedKey(key)) {
    try { return hostedItemExists(key); } catch { return true; }
  }
  if (key.startsWith('decision:')) return readDecision(key) !== undefined && readDecisionAnswer(key) === undefined;
  if (key.startsWith('report:')) {
    const r = readReport(key);
    return r !== undefined && !culling.has(key) && !(r.dispatch !== undefined && culling.has(r.dispatch));
  }
  const ref = key.startsWith('pr:') ? parsePrRef(key) : undefined;
  if (ref) {
    const record = readPr(ref.key);
    if (record) return record.state === 'OPEN';
    for (const lane of ['work', 'chore'] as Lane[]) {
      let files: string[];
      try {
        files = fs.readdirSync(laneDirs(lane).state).filter((f) => f.endsWith('.evidence'));
      } catch {
        continue;
      }
      for (const f of files) {
        const id = f.slice(0, -'.evidence'.length);
        if (culling.has(id)) continue;
        const pr = readEvidence(id, lane).pr;
        if (pr && parsePrRef(pr.url)?.key === ref.key && pr.state === 'OPEN') return true;
      }
    }
    return false;
  }
  const m = /^(work|chore):(.+)$/.exec(key);
  if (!m) return false;
  const [, lane, id] = m as unknown as [string, Lane, string];
  if (culling.has(id)) return false;
  const d = laneDirs(lane);
  return (
    fs.existsSync(path.join(d.queue, `${id}.json`)) ||
    fs.existsSync(path.join(d.active, id)) ||
    fs.existsSync(path.join(d.done, id)) ||
    fs.existsSync(path.join(d.state, `${id}.status`))
  );
}
