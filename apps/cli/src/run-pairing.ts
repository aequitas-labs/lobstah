import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, createPublicKey, randomBytes, timingSafeEqual } from 'node:crypto';
import { atomicRenameSync, lobstahHome, uniqueTempPath, readMirrorStatus, wharfFor, loadConfig, PHONE_PAIRING_REQUEST_MS } from '@lobstah/core';
import type { MirrorStatus, PhonePairingRequest } from '@lobstah/core';
import { HOSTED_PASSKEY_DIALOG_PROMPT, macPasswordGate, PasskeyError } from './run-passkey.js';
import { mirrorScope } from './wharf-mirror.js';

export const PAIRING_MS = 5 * 60_000;

interface PendingPairing {
  codeHash: string;
  origin: string;
  rpId: string;
  issuedAt: string;
  phone?: PhonePairingRequest;
}

export interface HostedPairingTarget { glass: string; boat: string }
export interface HostedPairingOptions {
  confirm?: () => Promise<string | undefined>;
  target?: () => Promise<HostedPairingTarget | undefined>;
  file?: string;
  now?: () => number;
  phone?: PhonePairingRequest;
}

let approvingPhone = false;

async function hostedPairingTarget(): Promise<HostedPairingTarget | undefined> {
  const status = readMirrorStatus();
  const boat = await pairingBoatName(status, (wharf) => wharfFor(mirrorScope(loadConfig(), wharf)).request('_boat'));
  return status?.glass && boat ? { glass: status.glass, boat } : undefined;
}

export function phonePairingRequest(value: Record<string, unknown>): PhonePairingRequest | undefined {
  if (typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.id) || typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt)) return undefined;
  if (typeof value.publicKey !== 'string' || !/^[A-Za-z0-9_-]{40,400}$/.test(value.publicKey)) return undefined;
  try {
    const key = createPublicKey({ key: Buffer.from(value.publicKey, 'base64url'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return undefined;
  } catch { return undefined; }
  return { id: value.id, publicKey: value.publicKey, expiresAt: value.expiresAt };
}

function takePhoneRequest(phone: PhonePairingRequest, now: number, file: string): void {
  if (phone.expiresAt <= now || phone.expiresAt > now + PHONE_PAIRING_REQUEST_MS) throw new PasskeyError('Not approved');
  const requestsFile = `${file}.requests`;
  let requests: Record<string, number> = {};
  try { requests = JSON.parse(fs.readFileSync(requestsFile, 'utf8')) as Record<string, number>; } catch { }
  if (Object.hasOwn(requests, phone.id)) throw new PasskeyError('Not approved');
  requests = Object.fromEntries(Object.entries(requests).filter(([, until]) => until > now));
  requests = { ...requests, [phone.id]: phone.expiresAt };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(requestsFile);
  fs.writeFileSync(tmp, JSON.stringify(requests), { mode: 0o600 });
  atomicRenameSync(tmp, requestsFile);
}

export async function createHostedPairing(options: HostedPairingOptions = {}): Promise<{ pair: string; link: string; expiresAt: number }> {
  const now = options.now ?? Date.now;
  const file = options.file ?? pairingFile();
  if (options.phone) takePhoneRequest(options.phone, now(), file);
  if (approvingPhone) throw new PasskeyError('A phone pairing is already waiting for the Mac password', 409);
  approvingPhone = true;
  try {
    const target = await (options.target ?? hostedPairingTarget)();
    if (!target || !pairingOrigin(target.glass)) throw new PasskeyError('Connect this Mac to the hosted glass first', 409);
    if (options.phone && options.phone.expiresAt <= now()) throw new PasskeyError('Not approved');
    const refused = await (options.confirm ?? macPasswordGate(undefined, undefined, HOSTED_PASSKEY_DIALOG_PROMPT))();
    if (refused || (options.phone && options.phone.expiresAt <= now())) throw new PasskeyError('Not approved');
    const pair = issuePairing(target.glass, now(), file, options.phone);
    return { pair, link: `${target.glass}/passkey?boat=${encodeURIComponent(target.boat)}&pair=${pair}`, expiresAt: options.phone?.expiresAt ?? now() + PAIRING_MS };
  } finally { approvingPhone = false; }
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

export function issuePairing(glassOrigin: string, now = Date.now(), file = pairingFile(), phone?: PhonePairingRequest): string {
  const target = pairingOrigin(glassOrigin);
  if (!target) throw new Error(`${glassOrigin} is not a hosted glass address`);
  const code = randomBytes(18).toString('base64url');
  const pending: PendingPairing = { codeHash: hash(code), origin: target.origin, rpId: target.rpId, issuedAt: new Date(now).toISOString(), ...(phone ? { phone } : {}) };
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
  if (!Number.isFinite(Date.parse(pending.issuedAt)) || now - Date.parse(pending.issuedAt) > PAIRING_MS || (pending.phone && pending.phone.expiresAt <= now)) return undefined;
  return { origin: pending.origin, rpId: pending.rpId, issuedAt: pending.issuedAt, ...(pending.phone ? { phone: pending.phone } : {}) };
}

export function endPairing(file = pairingFile()): void {
  fs.rmSync(file, { force: true });
}
