import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from '@lobstah/core';

export interface PickHeartbeat {
  pid: number;
  heartbeat: string;
  pollSecs: number;
  operation?: string;
  operationStartedAt?: string;
}

export const pickHeartbeatFile = (): string => path.join(lobstahHome(), 'pick.json');

export function readPickHeartbeat(): PickHeartbeat | undefined {
  try {
    return JSON.parse(fs.readFileSync(pickHeartbeatFile(), 'utf8')) as PickHeartbeat;
  } catch {
    return undefined;
  }
}

function writePickHeartbeatFile(beat: PickHeartbeat): void {
  const file = pickHeartbeatFile();
  const tmp = uniqueTempPath(file);
  try {
    fs.writeFileSync(tmp, JSON.stringify(beat));
    atomicRenameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function writePickHeartbeat(pollSecs: number, now: number = Date.now()): void {
  writePickHeartbeatFile({ pid: process.pid, heartbeat: new Date(now).toISOString(), pollSecs });
}

export interface PickOperation {
  operation: string;
  operationStartedAt: string;
}

function setPickOperation(running: PickOperation | undefined): void {
  const beat = readPickHeartbeat();
  if (beat?.pid !== process.pid) return;
  const next: PickHeartbeat = { pid: beat.pid, heartbeat: beat.heartbeat, pollSecs: beat.pollSecs };
  writePickHeartbeatFile(running ? { ...next, ...running } : next);
}

export function recordPickOperation(operation: string | undefined, now: number = Date.now()): void {
  setPickOperation(operation ? { operation, operationStartedAt: new Date(now).toISOString() } : undefined);
}

export async function duringPickOperation<T>(operation: string, run: () => Promise<T>): Promise<T> {
  const outer = readPickHeartbeat();
  const resumed: PickOperation | undefined = outer?.pid === process.pid && outer.operation && outer.operationStartedAt
    ? { operation: outer.operation, operationStartedAt: outer.operationStartedAt } : undefined;
  recordPickOperation(operation);
  try {
    return await run();
  } finally {
    setPickOperation(resumed);
  }
}
