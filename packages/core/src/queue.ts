import { readSessionClaim, readTrap, trapSessionLiveness, releaseCatch } from './soak.js';
import { stageAssistance } from './assistance.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dispatchTarget, type Descriptor, type Lane } from './types.js';
import { uniqueTempPath, atomicRenameSync, laneDirs, readDirIfPresent } from './paths.js';
import { appendStatus } from './status.js';
import { dropHeavyTickets } from './heavy.js';
import { observeLocalCatch } from './catch-context.js';

function atomicWrite(file: string, content: string): void {
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, content);
  atomicRenameSync(tmp, file);
}

export function enqueue(d: Descriptor, lane: Lane = 'work'): void {
  dispatchTarget(d);
  if (!d.id || !d.brief) {
    throw new Error('descriptor requires id, repo, and brief');
  }
  stageAssistance(d, lane);
  const originAttachments = d.followUp && d.attachments === undefined
    ? storedDescriptor(d.followUp, 'work')?.attachments ?? storedDescriptor(d.followUp, 'chore')?.attachments
    : undefined;
  const descriptor: Descriptor = {
    ...d,
    sessionMode: d.sessionMode ?? (d.for || d.followUp || d.systemRepair || d.target ? 'continue' : 'fresh'),
    ...(originAttachments?.length ? { attachments: originAttachments } : {}),
    queuedAt: d.queuedAt ?? new Date().toISOString(),
  };
  atomicWrite(path.join(laneDirs(lane).queue, `${d.id}.json`), JSON.stringify(descriptor, null, 2));
}

function mtimeIfPresent(file: string): number | undefined {
  try {
    return fs.statSync(file).mtimeMs;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export function pendingIds(lane: Lane): string[] {
  const dir = laneDirs(lane).queue;
  return readDirIfPresent(dir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      const m = mtimeIfPresent(path.join(dir, f));
      return m === undefined ? [] : [{ f, m }];
    })
    .sort((a, b) => a.m - b.m)
    .map(({ f }) => f.slice(0, -'.json'.length));
}

export function queuedDescriptor(id: string, lane: Lane): Descriptor | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(laneDirs(lane).queue, `${id}.json`), 'utf8')) as Descriptor;
  } catch {
    return undefined;
  }
}

export function queuedAt(id: string, lane: Lane): string | undefined {
  const file = path.join(laneDirs(lane).queue, `${id}.json`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return undefined;
  }
  const stamped = queuedDescriptor(id, lane)?.queuedAt;
  return stamped && !Number.isNaN(Date.parse(stamped)) ? stamped : stat.mtime.toISOString();
}

export function claimNext(lane: Lane, skip?: (d: Descriptor) => boolean): string | null {
  for (const id of pendingIds(lane)) {
    if (skip) {
      const d = queuedDescriptor(id, lane);
      if (!d || skip(d)) continue;
    }
    if (claimQueuedDispatch(id, lane)) {
      try { observeLocalCatch(id, lane, 'claim'); } catch { }
      return id;
    }
  }
  return null;
}

export function claimQueuedDispatch(id: string, lane: Lane): boolean {
  const dirs = laneDirs(lane);
  const activeDir = path.join(dirs.active, id);
  try {
    fs.mkdirSync(activeDir);
  } catch {
    return false;
  }
  try {
    fs.renameSync(path.join(dirs.queue, `${id}.json`), path.join(activeDir, 'descriptor.json'));
    return true;
  } catch {
    fs.rmdirSync(activeDir, { recursive: true });
    return false;
  }
}

export function requeue(id: string, lane: Lane, readdress?: (descriptor: Descriptor) => Descriptor): void {
  const dirs = laneDirs(lane);
  const activeDir = path.join(dirs.active, id);
  const file = path.join(activeDir, 'descriptor.json');
  const current = readDescriptor(id, lane);
  const stampedBeforePublishing = { ...(readdress ? readdress(current) : current), queuedAt: new Date().toISOString() };
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(stampedBeforePublishing, null, 2));
  atomicRenameSync(tmp, file);
  fs.renameSync(file, path.join(dirs.queue, `${id}.json`));
  fs.rmSync(activeDir, { recursive: true, force: true });
}

export function rewriteQueued(id: string, lane: Lane, rewrite: (descriptor: Descriptor) => Descriptor): boolean {
  const file = path.join(laneDirs(lane).queue, `${id}.json`);
  const held = uniqueTempPath(file);
  try {
    fs.renameSync(file, held);
  } catch {
    return false;
  }
  try {
    fs.writeFileSync(held, JSON.stringify(rewrite(JSON.parse(fs.readFileSync(held, 'utf8')) as Descriptor), null, 2));
  } finally {
    atomicRenameSync(held, file);
  }
  return true;
}

export function readDescriptor(id: string, lane: Lane): Descriptor {
  const file = path.join(laneDirs(lane).active, id, 'descriptor.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Descriptor;
}

export function storedDescriptor(id: string, lane: Lane): Descriptor | undefined {
  const dirs = laneDirs(lane);
  for (const file of [
    path.join(dirs.queue, `${id}.json`),
    path.join(dirs.active, id, 'descriptor.json'),
    path.join(dirs.done, id, 'descriptor.json'),
  ]) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as Descriptor;
    } catch {
    }
  }
  return undefined;
}

export function activeIds(lane: Lane): string[] {
  return readDirIfPresent(laneDirs(lane).active).filter((f) => !f.startsWith('.'));
}

export function complete(id: string, lane: Lane): void {
  const dirs = laneDirs(lane);
  fs.renameSync(path.join(dirs.active, id), path.join(dirs.done, id));
}

export function requestCancel(id: string, lane: Lane): boolean {
  fs.writeFileSync(path.join(laneDirs(lane).active, id, 'cancel'), new Date().toISOString());
  try {
    dropHeavyTickets({ dispatch: id }, 'its dispatch was cancelled');
  } catch {
  }
  const claim = readSessionClaim(id, lane);
  if (claim?.by.startsWith('wt:')) {
    const trap = readTrap(claim.by.slice(3));
    if (!trap || trap.sessionId !== claim.sessionId || trap.claimed !== id || trapSessionLiveness(trap) === 'dead') {
      return releaseCatch({ claimed: id }).finalized === id;
    }
  }
  return false;
}

export function cancelQueued(id: string, lane: Lane): boolean {
  const dirs = laneDirs(lane);
  const finishedRecordDir = path.join(dirs.done, id);
  try {
    fs.mkdirSync(finishedRecordDir);
  } catch {
    return false;
  }
  const queuedFile = path.join(dirs.queue, `${id}.json`);
  try {
    fs.renameSync(queuedFile, path.join(finishedRecordDir, 'descriptor.json'));
  } catch {
    fs.rmdirSync(finishedRecordDir, { recursive: true });
    return false;
  }
  appendStatus(id, lane, 'failed', 'cancelled before claim');
  return true;
}

export function cancelRequested(id: string, lane: Lane): boolean {
  return fs.existsSync(path.join(laneDirs(lane).active, id, 'cancel'));
}

export function dispatchWasCancelled(id: string, lane: Lane): boolean {
  return cancelRequested(id, lane) || fs.existsSync(path.join(laneDirs(lane).done, id, 'cancel'));
}
