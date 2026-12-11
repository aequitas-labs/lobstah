import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, sign } from 'node:crypto';
import { ensureLayout, PHONE_PAIRING_REQUEST_MS, phonePairingSignedText } from '@lobstah/core';
import { serveGlass } from '../src/glass.js';
import { RunChallenges, readRunPasskeys } from '../src/run-passkey.js';
import { PAIRING_MS, createHostedPairing, endPairing, issuePairing, pairingBoatName, pairingOrigin, pendingPairing } from '../src/run-pairing.js';
import { RunRegistry } from '../src/run-exec.js';
import { SoftPasskey } from './fixtures/soft-passkey.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const GLASS = 'https://glass.test';
const ANDROID_APP = `android:apk-key-hash:${'A'.repeat(43)}`;

let home: string;
let server: Server | undefined;
let port: number;
let runs: RunRegistry;
let passkeysFile: string;
let hostedFile: string;
let pairFile: string;
let challenges: RunChallenges;
let confirmations: number;
let confirmPhone: () => Promise<string | undefined>;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-run-pairing-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  runs = new RunRegistry();
  passkeysFile = path.join(home, 'run', 'passkeys.json');
  hostedFile = path.join(home, 'run', 'hosted-passkeys.json');
  pairFile = path.join(home, 'run', 'pairing.json');
  challenges = new RunChallenges();
  confirmations = 0;
  confirmPhone = async () => undefined;
  server = serveGlass(0, { runChallenges: challenges, confirmPasskeyRegistration: async () => undefined, passkeysFile, hostedPasskeysFile: hostedFile, androidAppOrigins: [ANDROID_APP], pairingFile: pairFile, runs,
    phonePairing: { target: async () => ({ glass: GLASS, boat: 'studio' }), confirm: async () => { confirmations++; return confirmPhone(); } } });
  await new Promise<void>((resolve) => server!.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  await runs.settled();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function call(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const host = `127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    const body = init.body === undefined ? undefined : JSON.stringify(init.body);
    const req = httpRequest(`http://${host}${url}`, { method: init.method ?? 'GET', headers: { Host: host, ...(body ? { 'content-type': 'application/json' } : {}), ...init.headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function relayed(kind: string, payload: unknown) {
  const token = (await call('/data')).json.focusToken as string;
  return call('/requests', { method: 'POST', body: { kind, payload }, headers: { Origin: `http://127.0.0.1:${port}`, 'x-lobstah-token': token, 'x-lobstah-relay': 'wharf' } });
}

async function local(kind: string, payload: unknown = {}) {
  const token = (await call('/data')).json.focusToken as string;
  return call('/requests', { method: 'POST', body: { kind, payload }, headers: { Origin: `http://127.0.0.1:${port}`, 'x-lobstah-token': token } });
}

function phoneRequest() {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const phone = { id: 'phone-request', publicKey: key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), expiresAt: Date.now() + PHONE_PAIRING_REQUEST_MS - 1000 };
  const proof = (pair: string, action: 'challenge' | 'register', registration?: unknown) => sign('sha256', Buffer.from(phonePairingSignedText(pair, action, registration)), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return { phone, proof };
}

describe('pairing buttons', () => {
  it('issues no local link until the Mac password is accepted, then returns its QR code', async () => {
    let approve!: (reason: string | undefined) => void;
    confirmPhone = () => new Promise((resolve) => { approve = resolve; });
    const pending = local('run-pair-start');
    for (let i = 0; i < 100 && !approve; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(confirmations).toBe(1);
    expect(fs.existsSync(pairFile)).toBe(false);
    approve(undefined);
    const result = await pending;
    expect(result.status).toBe(201);
    const link = new URL(result.json.link as string);
    expect(link.origin).toBe(GLASS);
    expect(link.searchParams.get('boat')).toBe('studio');
    expect(pendingPairing(link.searchParams.get('pair'), Date.now(), pairFile)).toBeTruthy();
    expect(result.json.qr).toMatch(/^data:image\/gif;base64,/);
    expect(readRunPasskeys(hostedFile)).toEqual([]);
  });

  it('refuses local cancellation and keeps the local link route off the relay', async () => {
    confirmPhone = async () => 'Password refused';
    expect((await local('run-pair-start')).status).toBe(403);
    expect(fs.existsSync(pairFile)).toBe(false);
    expect((await relayed('run-pair-start', {})).status).toBe(403);
    expect(confirmations).toBe(1);
    expect(readRunPasskeys(hostedFile)).toEqual([]);
  });

  it('requires the local page token and origin before asking for the Mac password', async () => {
    expect((await call('/requests', { method: 'POST', body: { kind: 'run-pair-start' } })).status).toBe(403);
    const token = (await call('/data')).json.focusToken as string;
    expect((await call('/requests', { method: 'POST', body: { kind: 'run-pair-start' }, headers: { Origin: 'https://evil.test', 'x-lobstah-token': token } })).status).toBe(403);
    expect(confirmations).toBe(0);
  });

  it('binds the approved pairing to the requesting phone and spends its registration once', async () => {
    const { phone, proof } = phoneRequest();
    const approved = await relayed('run-pair-request', phone);
    expect(approved.status).toBe(201);
    expect(confirmations).toBe(1);
    const pair = approved.json.pair as string;
    expect((await relayed('run-pair-request', phone)).status).toBe(403);
    expect(confirmations).toBe(1);
    expect((await relayed('run-pair-challenge', { pair })).status).toBe(403);
    expect((await relayed('run-pair-challenge', { pair, signature: phoneRequest().proof(pair, 'challenge') })).status).toBe(403);
    const challenge = await relayed('run-pair-challenge', { pair, signature: proof(pair, 'challenge') });
    expect(challenge.status).toBe(200);
    const registration = new SoftPasskey('glass.test').register(challenge.json.challenge as string, GLASS);
    expect((await relayed('run-pair-register', { pair, registration })).status).toBe(403);
    const signed = { pair, registration, signature: proof(pair, 'register', registration) };
    expect((await relayed('run-pair-register', { ...signed, registration: { ...registration, credentialId: 'other' } })).status).toBe(403);
    expect((await relayed('run-pair-register', signed)).status).toBe(201);
    expect((await relayed('run-pair-register', signed)).status).toBe(403);
    expect(readRunPasskeys(hostedFile)).toHaveLength(1);
  });

  it.each(['refused', 'expired'])('never pairs a hosted request that is %s, or prompts again on replay', async (outcome) => {
    const { phone } = phoneRequest();
    confirmPhone = async () => 'Not approved';
    if (outcome === 'expired') phone.expiresAt = Date.now() - 1;
    expect((await relayed('run-pair-request', phone)).status).toBe(403);
    expect((await relayed('run-pair-request', phone)).status).toBe(403);
    expect(confirmations).toBe(outcome === 'refused' ? 1 : 0);
    expect(fs.existsSync(pairFile)).toBe(false);
    expect((await relayed('run-pair-register', { pair: 'x'.repeat(24), registration: {} })).status).toBe(403);
    expect(readRunPasskeys(hostedFile)).toEqual([]);
  });

  it('checks expiry again when the password is finally accepted', async () => {
    const { phone } = phoneRequest();
    let now = Date.now();
    await expect(createHostedPairing({ phone, now: () => now, file: pairFile, target: async () => ({ glass: GLASS, boat: 'studio' }), confirm: async () => { now = phone.expiresAt; return undefined; } })).rejects.toThrow('Not approved');
    expect(fs.existsSync(pairFile)).toBe(false);
    expect(readRunPasskeys(hostedFile)).toEqual([]);
  });

  it('expires an approval before registration even with a valid phone signature', async () => {
    const { phone, proof } = phoneRequest();
    const approved = await relayed('run-pair-request', phone);
    const pair = approved.json.pair as string;
    const asked = await relayed('run-pair-challenge', { pair, signature: proof(pair, 'challenge') });
    const registration = new SoftPasskey('glass.test').register(asked.json.challenge as string, GLASS);
    const stored = JSON.parse(fs.readFileSync(pairFile, 'utf8'));
    stored.phone.expiresAt = Date.now() - 1;
    fs.writeFileSync(pairFile, JSON.stringify(stored));
    expect((await relayed('run-pair-register', { pair, registration, signature: proof(pair, 'register', registration) })).status).toBe(403);
    expect(readRunPasskeys(hostedFile)).toEqual([]);
  });
});

async function pair(code: string, passkey = new SoftPasskey('glass.test'), origin = GLASS) {
  const challenge = await relayed('run-pair-challenge', { pair: code });
  if (challenge.status !== 200) return challenge;
  expect(challenge.json.rpId).toBe('glass.test');
  return relayed('run-pair-register', { pair: code, registration: passkey.register(challenge.json.challenge as string, origin) });
}

describe('a pairing code', () => {
  it('names an https hosted glass, or http on this machine for tests', () => {
    expect(pairingOrigin('https://glass.lobstah.dev')).toEqual({ origin: 'https://glass.lobstah.dev', rpId: 'glass.lobstah.dev' });
    expect(pairingOrigin('http://localhost:8787')).toEqual({ origin: 'http://localhost:8787', rpId: 'localhost' });
    for (const bad of ['http://glass.lobstah.dev', 'https://glass.lobstah.dev/passkey', 'https://user@glass.lobstah.dev', 'nope']) expect(pairingOrigin(bad)).toBeUndefined();
  });

  it('works for five minutes, only as issued, and a newer one replaces it', () => {
    const t = Date.parse('2026-11-11T08:00:00Z');
    const code = issuePairing(GLASS, t, pairFile);
    expect(fs.readFileSync(pairFile, 'utf8')).not.toContain(code);
    expect(pendingPairing(code, t + PAIRING_MS, pairFile)).toMatchObject({ origin: GLASS, rpId: 'glass.test' });
    expect(pendingPairing(code, t + PAIRING_MS + 1, pairFile)).toBeUndefined();
    expect(pendingPairing(code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A'), t, pairFile)).toBeUndefined();
    const newer = issuePairing(GLASS, t, pairFile);
    expect(pendingPairing(code, t, pairFile)).toBeUndefined();
    expect(pendingPairing(newer, t, pairFile)).toBeTruthy();
    endPairing(pairFile);
    expect(pendingPairing(newer, t, pairFile)).toBeUndefined();
  });
});

describe("the pairing link's boat", () => {
  const status = { wharf: 'lobstah', glass: 'https://glass.lobstah.dev', calls: 0, at: '2026-11-11T00:00:00.000Z' };

  it("asks the wharf for this boat's name when the mirror hasn't recorded it", async () => {
    const asked: string[] = [];
    const name = await pairingBoatName(status, async (wharf) => {
      asked.push(wharf);
      return { id: 'b-1', name: 'studio', permissions: ['mirror'] };
    });
    expect(name).toBe('studio');
    expect(asked).toEqual(['lobstah']);
  });

  it("uses a recorded name, and has none when there's no hosted glass or the wharf names none", async () => {
    const never = async () => { throw new Error('not asked'); };
    expect(await pairingBoatName({ ...status, boat: 'mini' }, never)).toBe('mini');
    expect(await pairingBoatName({ ...status, glass: undefined }, never)).toBeUndefined();
    expect(await pairingBoatName(undefined, never)).toBeUndefined();
    expect(await pairingBoatName(status, async () => ({ id: 'b-1' }))).toBeUndefined();
  });
});

describe('pairing through the relay', () => {
  it('stores the phone passkey for the hosted glass, apart from the Mac’s own, and spends the code', async () => {
    const code = issuePairing(GLASS, Date.now(), pairFile);
    const passkey = new SoftPasskey('glass.test');
    const res = await pair(code, passkey);
    expect(res.status).toBe(201);
    expect(readRunPasskeys(hostedFile)).toEqual([
      expect.objectContaining({ credentialId: passkey.credentialId.toString('base64url'), publicKey: passkey.spki.toString('base64url'), origin: GLASS, rpId: 'glass.test' }),
    ]);
    expect(readRunPasskeys(passkeysFile)).toEqual([]);
    expect((await call('/data')).json.runPasskeys).toMatchObject({ count: 0, hosted: 1 });
    expect((await pair(code)).status).toBe(403);
  });

  it('stores a passkey made in the approved Android app with its signing origin', async () => {
    const passkey = new SoftPasskey('glass.test');
    expect((await pair(issuePairing(GLASS, Date.now(), pairFile), passkey, ANDROID_APP)).status).toBe(201);
    expect(readRunPasskeys(hostedFile)).toEqual([expect.objectContaining({ kind: 'android-app', origin: ANDROID_APP, rpId: 'glass.test' })]);
    expect((await pair(issuePairing(GLASS, Date.now(), pairFile), new SoftPasskey('glass.test'), `android:apk-key-hash:${'B'.repeat(43)}`)).status).toBe(403);
    expect(readRunPasskeys(hostedFile)).toHaveLength(1);
  });

  it('refuses an unknown or expired code before issuing a challenge', async () => {
    const res = await relayed('run-pair-challenge', { pair: 'x'.repeat(24) });
    expect(res.status).toBe(403);
    expect(res.json.reason).toContain('run passkey add --hosted');
    const code = issuePairing(GLASS, Date.now() - PAIRING_MS - 1, pairFile);
    expect((await relayed('run-pair-challenge', { pair: code })).status).toBe(403);
  });

  it('refuses a passkey made anywhere but the hosted glass', async () => {
    const code = issuePairing(GLASS, Date.now(), pairFile);
    expect((await pair(code, new SoftPasskey('glass.test'), `http://localhost:${port}`)).status).toBe(403);
    expect((await pair(code, new SoftPasskey('evil.test'))).status).toBe(403);
    expect(readRunPasskeys(hostedFile)).toEqual([]);
    expect((await pair(code)).status).toBe(201);
  });

  it('takes no challenge but the pairing’s own', async () => {
    const code = issuePairing(GLASS, Date.now(), pairFile);
    const passkey = new SoftPasskey('glass.test');
    for (const scope of [{ kind: 'register' as const }, { kind: 'pair' as const, code: 'y'.repeat(24) }]) {
      const res = await relayed('run-pair-register', { pair: code, registration: passkey.register(challenges.issue(scope), GLASS) });
      expect(res.status).toBe(403);
    }
    expect(readRunPasskeys(hostedFile)).toEqual([]);
  });
});
