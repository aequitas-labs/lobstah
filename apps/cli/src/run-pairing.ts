import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from '@lobstah/core';
import type { MirrorStatus } from '@lobstah/core';

export const PAIRING_MS = 5 * 60_000;

interface PendingPairing {
  codeHash: string;
  origin: string;
  rpId: string;
  issuedAt: string;
}

export function pairingFile(): string {
  return path.join(lobstahHome(), 'run', 'pairing.json');
}

const hash = (code: string): string => createHash('sha256').update(code).digest('base64url');

export function pairingOrigin(value: string): { origin: string; rpId: string } | undefined {
  try {
    const u = new URL(value);
    const loopback = u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
    if (u.origin !== value || (u.protocol !== 'https:' && !loopback)) return undefined;
    return { origin: u.origin, rpId: u.hostname };
  } catch {
    return undefined;
  }
}

export async function pairingBoatName(status: MirrorStatus | undefined, askWharf: (wharf: string) => Promise<unknown>): Promise<string | undefined> {
  if (!status?.glass) return undefined;
  if (status.boat) return status.boat;
  const answer = await askWharf(status.wharf);
  const name = answer && typeof answer === 'object' ? (answer as { name?: unknown }).name : undefined;
  return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

export function issuePairing(glassOrigin: string, now = Date.now(), file = pairingFile()): string {
  const target = pairingOrigin(glassOrigin);
  if (!target) throw new Error(`${glassOrigin} is not a hosted glass address`);
  const code = randomBytes(18).toString('base64url');
  const pending: PendingPairing = { codeHash: hash(code), origin: target.origin, rpId: target.rpId, issuedAt: new Date(now).toISOString() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(pending, null, 2)}\n`, { mode: 0o600 });
  atomicRenameSync(tmp, file);
  return code;
}

export function pendingPairing(code: unknown, now = Date.now(), file = pairingFile()): Omit<PendingPairing, 'codeHash'> | undefined {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(code)) return undefined;
  let pending: PendingPairing;
  try {
    pending = JSON.parse(fs.readFileSync(file, 'utf8')) as PendingPairing;
  } catch {
    return undefined;
  }
  const given = Buffer.from(hash(code));
  const stored = Buffer.from(String(pending.codeHash));
  if (given.length !== stored.length || !timingSafeEqual(given, stored)) return undefined;
  if (now - Date.parse(pending.issuedAt) > PAIRING_MS) return undefined;
  return { origin: pending.origin, rpId: pending.rpId, issuedAt: pending.issuedAt };
}

export function endPairing(file = pairingFile()): void {
  fs.rmSync(file, { force: true });
}
