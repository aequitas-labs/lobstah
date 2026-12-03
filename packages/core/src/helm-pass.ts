import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HelmConfig } from './config.js';
import { goalDate, goalsFile } from './goals.js';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import { listTodos, staleTodos, type Todo } from './todos.js';

export interface HelmPass {
  at: string;
  note?: string;
  reviewedTodos: Array<{ id: number; updatedAt: string }>;
}

export interface HelmPassView {
  grounds: string;
  lastPassAt?: string;
  requestedAt?: string;
}

export interface HelmPassRequest {
  at: string;
}

export type HelmPassReason = 'requested' | 'daily' | 'interval' | 'stale-todos';

export interface HelmPassStatus {
  lastPass?: HelmPass;
  reasons: HelmPassReason[];
  staleTodos: Todo[];
}

function helmPassFile(grounds: string): string {
  goalsFile(grounds, '2000-01-01');
  return path.join(lobstahHome(), 'passes', `${grounds}.json`);
}

function helmPassRequestFile(grounds: string): string {
  return helmPassFile(grounds).replace(/\.json$/, '.request.json');
}

export function readHelmPassRequest(grounds: string): HelmPassRequest | undefined {
  try {
    const request = JSON.parse(fs.readFileSync(helmPassRequestFile(grounds), 'utf8')) as HelmPassRequest;
    return request && Number.isFinite(Date.parse(request.at)) ? request : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function requestHelmPass(grounds: string, now: number = Date.now()): HelmPassRequest {
  const pending = readHelmPassRequest(grounds);
  if (pending) return pending;
  const request: HelmPassRequest = { at: new Date(now).toISOString() };
  const file = helmPassRequestFile(grounds);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, `${JSON.stringify(request)}\n`);
  atomicRenameSync(temporary, file);
  return request;
}

export function readHelmPass(grounds: string): HelmPass | undefined {
  try {
    const record = JSON.parse(fs.readFileSync(helmPassFile(grounds), 'utf8')) as HelmPass;
    if (!Number.isFinite(Date.parse(record.at)) || !Array.isArray(record.reviewedTodos)) return undefined;
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function helmPassStatus(grounds: string, config: HelmConfig, now = Date.now()): HelmPassStatus {
  const lastPass = readHelmPass(grounds);
  const stale = staleTodos(listTodos(grounds), config.todoStaleDays, now);
  const reasons: HelmPassReason[] = [];
  if (readHelmPassRequest(grounds)) reasons.push('requested');
  if (!lastPass || goalDate(new Date(lastPass.at), config.timezone) !== goalDate(new Date(now), config.timezone)) reasons.push('daily');
  if (lastPass && config.passIntervalSecs > 0 && now - Date.parse(lastPass.at) >= config.passIntervalSecs * 1000) reasons.push('interval');
  if (stale.some((todo) => !lastPass?.reviewedTodos.some((reviewed) => reviewed.id === todo.id && reviewed.updatedAt === todo.updatedAt))) reasons.push('stale-todos');
  return { lastPass, reasons, staleTodos: stale };
}

export function recordHelmPass(grounds: string, config: HelmConfig, note?: string, now = Date.now()): HelmPass {
  const record: HelmPass = {
    at: new Date(now).toISOString(),
    ...(note ? { note } : {}),
    reviewedTodos: staleTodos(listTodos(grounds), config.todoStaleDays, now).map(({ id, updatedAt }) => ({ id, updatedAt })),
  };
  const file = helmPassFile(grounds);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
  atomicRenameSync(temporary, file);
  const request = readHelmPassRequest(grounds);
  if (request && Date.parse(request.at) <= now) fs.rmSync(helmPassRequestFile(grounds), { force: true });
  return record;
}
