import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from '@lobstah/core';

export const RUN_RP_ID = 'localhost';
export const ES256 = -7;
export const RUN_CHALLENGE_MS = 120_000;

export const APPROVED_ANDROID_APP_ORIGINS: readonly string[] = [];

const ANDROID_APP_ORIGIN = /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/;

export type PasskeyKind = 'browser' | 'android-app';

export interface RunPasskey {
  credentialId: string;
  publicKey: string;
  alg: number;
  createdAt: string;
  signCount: number;
  origin?: string;
  rpId?: string;
  kind?: PasskeyKind;
}

export interface TrustedOrigins {
  browser: string;
  androidApps: readonly string[];
}

const browserOnly = (origin: string): TrustedOrigins => ({ browser: origin, androidApps: [] });

function originKind(origin: unknown, trusted: TrustedOrigins): PasskeyKind | undefined {
  if (origin === trusted.browser) return 'browser';
  if (typeof origin === 'string' && ANDROID_APP_ORIGIN.test(origin) && trusted.androidApps.includes(origin)) return 'android-app';
  return undefined;
}

function storedTrust(passkey: RunPasskey, androidAppOrigins: readonly string[]): TrustedOrigins | undefined {
  if (!passkey.origin) return undefined;
  if (passkey.kind !== 'android-app') return browserOnly(passkey.origin);
  return { browser: '', androidApps: androidAppOrigins.includes(passkey.origin) ? [passkey.origin] : [] };
}

export class PasskeyError extends Error {
  constructor(
    message: string,
    readonly status = 403,
  ) {
    super(message);
  }
}

export function runPasskeysFile(): string {
  return path.join(lobstahHome(), 'run', 'passkeys.json');
}

export function hostedPasskeysFile(): string {
  return path.join(lobstahHome(), 'run', 'hosted-passkeys.json');
}

export function readRunPasskeys(file = runPasskeysFile()): RunPasskey[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8')) as RunPasskey[];
    return Array.isArray(list) ? list.filter((k) => typeof k.credentialId === 'string' && typeof k.publicKey === 'string') : [];
  } catch {
    return [];
  }
}

export function runPasskeyStatus(file = runPasskeysFile()): { count: number; newestAt?: string } {
  const list = readRunPasskeys(file);
  const newestAt = list.map((k) => k.createdAt).sort().at(-1);
  return { count: list.length, ...(newestAt ? { newestAt } : {}) };
}

function writeRunPasskeys(list: RunPasskey[], file = runPasskeysFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  atomicRenameSync(tmp, file);
}

export type ChallengeScope =
  | { kind: 'register' }
  | { kind: 'existing' }
  | { kind: 'run'; key: string; sha256: string; window?: string; inputs?: string }
  | { kind: 'pair'; code: string };

interface IssuedChallenge {
  scope: ChallengeScope;
  issuedAt: number;
}

export class RunChallenges {
  private readonly issued = new Map<string, IssuedChallenge>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(scope: ChallengeScope): string {
    this.prune();
    const challenge = randomBytes(32).toString('base64url');
    this.issued.set(challenge, { scope, issuedAt: this.now() });
    return challenge;
  }

  spend(challenge: string): ChallengeScope | undefined {
    const hit = this.issued.get(challenge);
    this.issued.delete(challenge);
    if (!hit || this.now() - hit.issuedAt > RUN_CHALLENGE_MS) return undefined;
    return hit.scope;
  }

  private prune(): void {
    for (const [c, v] of this.issued) if (this.now() - v.issuedAt > RUN_CHALLENGE_MS) this.issued.delete(c);
  }
}

const b64u = (value: unknown, what: string): Buffer => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 16_384) throw new PasskeyError(`${what} is not base64url`, 400);
  return Buffer.from(value, 'base64url');
};

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function readClientData(raw: Buffer, type: 'webauthn.create' | 'webauthn.get', trusted: TrustedOrigins): ClientData & { kind: PasskeyKind } {
  let data: ClientData;
  try {
    data = JSON.parse(raw.toString('utf8')) as ClientData;
  } catch {
    throw new PasskeyError('client data is not JSON', 400);
  }
  if (data.type !== type) throw new PasskeyError(`client data is not a ${type}`);
  const kind = originKind(data.origin, trusted);
  if (!kind) throw new PasskeyError(`passkey origin ${String(data.origin)} is not ${trusted.browser || 'an approved app'}`);
  if (data.crossOrigin === true) throw new PasskeyError('a cross-origin ceremony is refused');
  if (typeof data.challenge !== 'string') throw new PasskeyError('client data has no challenge', 400);
  return { ...data, kind };
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

interface AuthenticatorData {
  flags: number;
  signCount: number;
  credentialId?: Buffer;
}

function readAuthenticatorData(raw: Buffer, rpId = RUN_RP_ID): AuthenticatorData {
  if (raw.length < 37) throw new PasskeyError('authenticator data is too short', 400);
  const rpIdHash = raw.subarray(0, 32);
  if (!rpIdHash.equals(createHash('sha256').update(rpId).digest())) throw new PasskeyError(`the passkey is not for ${rpId}`);
  const flags = raw[32]!;
  if (!(flags & FLAG_UP) || !(flags & FLAG_UV)) throw new PasskeyError('the passkey did not verify the user (Touch ID or the device password)');
  const signCount = raw.readUInt32BE(33);
  if (!(flags & FLAG_AT)) return { flags, signCount };
  if (raw.length < 55) throw new PasskeyError('attested credential data is too short', 400);
  const idLength = raw.readUInt16BE(53);
  if (raw.length < 55 + idLength) throw new PasskeyError('attested credential id is cut short', 400);
  return { flags, signCount, credentialId: raw.subarray(55, 55 + idLength) };
}

export interface RegistrationResponse {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  alg: number;
}

export function verifyRegistration(
  res: RegistrationResponse,
  challenges: RunChallenges,
  origin: string,
  now = new Date(),
  hosted?: { rpId: string; scope: (scope: ChallengeScope) => boolean; androidAppOrigins?: readonly string[] },
): RunPasskey {
  if (!res || typeof res !== 'object') throw new PasskeyError('a passkey registration is required', 400);
  const trusted = { browser: origin, androidApps: hosted?.androidAppOrigins ?? [] };
  const clientData = readClientData(b64u(res.clientDataJSON, 'clientDataJSON'), 'webauthn.create', trusted);
  const scope = challenges.spend(clientData.challenge);
  if (!scope || !(hosted ? hosted.scope(scope) : scope.kind === 'register')) throw new PasskeyError('the registration challenge is unknown, spent or older than two minutes');
  if (res.alg !== ES256) throw new PasskeyError('a run passkey must use ES256 (P-256)', 400);
  const id = b64u(res.credentialId, 'credentialId');
  const auth = readAuthenticatorData(b64u(res.authenticatorData, 'authenticatorData'), hosted?.rpId);
  if (!auth.credentialId?.equals(id)) throw new PasskeyError('the attested credential is not the one registered', 400);
  const spki = b64u(res.publicKey, 'publicKey');
  let key;
  try {
    key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch {
    throw new PasskeyError('the public key is not SPKI DER', 400);
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new PasskeyError('a run passkey must be a P-256 key', 400);
  const registered: RunPasskey = { credentialId: res.credentialId, publicKey: res.publicKey, alg: ES256, createdAt: now.toISOString(), signCount: auth.signCount };
  return hosted ? { ...registered, origin: clientData.origin, rpId: hosted.rpId, kind: clientData.kind } : registered;
}

export function addRunPasskey(passkey: RunPasskey, file = runPasskeysFile()): void {
  writeRunPasskeys([...readRunPasskeys(file).filter((k) => k.credentialId !== passkey.credentialId), passkey], file);
}

export interface AssertionResponse {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

function verifyAssertion<K extends 'run' | 'existing'>(
  res: AssertionResponse,
  challenges: RunChallenges,
  origin: string | undefined,
  kind: K,
  file: string,
  androidAppOrigins: readonly string[] = APPROVED_ANDROID_APP_ORIGINS,
): { scope: Extract<ChallengeScope, { kind: K }>; credentialId: string } {
  if (!res || typeof res !== 'object' || (['credentialId', 'clientDataJSON', 'authenticatorData', 'signature'] as const).some((f) => typeof res[f] !== 'string'))
    throw new PasskeyError('a passkey assertion is required');
  const passkeys = readRunPasskeys(file);
  const passkey = passkeys.find((k) => k.credentialId === res.credentialId);
  const trusted = origin !== undefined ? browserOnly(origin) : passkey && storedTrust(passkey, androidAppOrigins);
  const clientRaw = b64u(res.clientDataJSON, 'clientDataJSON');
  if (!trusted) {
    try {
      challenges.spend(JSON.parse(clientRaw.toString('utf8')).challenge);
    } catch {
    }
    throw new PasskeyError('that passkey is not registered for runs');
  }
  const clientData = readClientData(clientRaw, 'webauthn.get', trusted);
  const scope = challenges.spend(clientData.challenge);
  if (scope?.kind !== kind) throw new PasskeyError(`the ${kind === 'run' ? 'run' : 'passkey'} challenge is unknown, spent or older than two minutes`);
  if (!passkey) throw new PasskeyError('that passkey is not registered for runs');
  if (origin === undefined && !passkey.rpId) throw new PasskeyError('that passkey is not registered for runs');
  const authRaw = b64u(res.authenticatorData, 'authenticatorData');
  const auth = readAuthenticatorData(authRaw, origin === undefined ? passkey.rpId : RUN_RP_ID);
  const signed = Buffer.concat([authRaw, createHash('sha256').update(clientRaw).digest()]);
  const key = createPublicKey({ key: Buffer.from(passkey.publicKey, 'base64url'), format: 'der', type: 'spki' });
  if (!verifySignature('sha256', signed, key, b64u(res.signature, 'signature'))) throw new PasskeyError('the passkey signature does not verify');
  const syncedPasskeyWithoutCounter = auth.signCount === 0 && passkey.signCount === 0;
  if (!syncedPasskeyWithoutCounter) {
    const clonedAuthenticator = auth.signCount <= passkey.signCount;
    if (clonedAuthenticator) throw new PasskeyError('the passkey counter went backwards');
    writeRunPasskeys(passkeys.map((k) => (k.credentialId === passkey.credentialId ? { ...k, signCount: auth.signCount } : k)), file);
  }
  return { scope: scope as Extract<ChallengeScope, { kind: K }>, credentialId: passkey.credentialId };
}

export function verifyRunAssertion(
  res: AssertionResponse,
  challenges: RunChallenges,
  origin: string,
  file = runPasskeysFile(),
): { key: string; sha256: string; credentialId: string; inputs?: string } {
  const { scope, credentialId } = verifyAssertion(res, challenges, origin, 'run', file);
  if (scope.window) throw new PasskeyError('the run challenge was issued for a window key, not a passkey');
  return { key: scope.key, sha256: scope.sha256, credentialId, ...(scope.inputs ? { inputs: scope.inputs } : {}) };
}

export function verifyHostedRunAssertion(
  res: AssertionResponse,
  challenges: RunChallenges,
  file = hostedPasskeysFile(),
  androidAppOrigins: readonly string[] = APPROVED_ANDROID_APP_ORIGINS,
): { key: string; sha256: string; credentialId: string; inputs?: string } {
  const { scope, credentialId } = verifyAssertion(res, challenges, undefined, 'run', file, androidAppOrigins);
  if (scope.window) throw new PasskeyError('the run challenge was issued for a window key, not a passkey');
  return { key: scope.key, sha256: scope.sha256, credentialId, ...(scope.inputs ? { inputs: scope.inputs } : {}) };
}

export function verifyExistingPasskey(res: AssertionResponse, challenges: RunChallenges, origin: string, file = runPasskeysFile()): string {
  return verifyAssertion(res, challenges, origin, 'existing', file).credentialId;
}

export const PASSKEY_DIALOG_PROMPT = 'lobstah glass wants to register a passkey that confirms run cards. Allow it only if you just pressed Register in the glass.';
export const HOSTED_PASSKEY_DIALOG_PROMPT =
  'lobstah wants to pair a phone that can run cards on this Mac. Allow it only if you just chose Pair a phone or Request pairing in the glass, or ran lobstah run passkey add --hosted.';

export type ExitOf = (command: string, args: string[]) => Promise<number>;

const exitOf: ExitOf = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 120_000 }, (err) => resolve(err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0));
  });

export function macPasswordGate(run: ExitOf = exitOf, platform: NodeJS.Platform = process.platform, prompt = PASSKEY_DIALOG_PROMPT): () => Promise<string | undefined> {
  return async () => {
    if (platform !== 'darwin') return 'Run passkeys are registered on macOS, with its password dialog.';
    const script = `do shell script "/usr/bin/true" with prompt ${JSON.stringify(prompt)} with administrator privileges`;
    return (await run('/usr/bin/osascript', ['-e', script])) === 0 ? undefined : "The macOS password wasn't given, so the passkey was not stored.";
  };
}
