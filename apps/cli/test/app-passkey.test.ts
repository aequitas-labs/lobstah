import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  RunChallenges,
  addRunPasskey,
  readRunPasskeys,
  verifyHostedRunAssertion,
  verifyRegistration,
  type ChallengeScope,
  type RunPasskey,
} from '../src/run-passkey.js';
import { SoftPasskey } from './fixtures/soft-passkey.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const GLASS = 'https://glass.test';
const RP_ID = 'glass.test';
const signingOrigin = (certificate: string): string => `android:apk-key-hash:${createHash('sha256').update(certificate).digest('base64url')}`;
const RELEASE_APP = signingOrigin('release certificate');
const DEBUG_APP = signingOrigin('debug certificate');
const APPROVED = [RELEASE_APP];

let dir: string;
let challenges: RunChallenges;
let boatFile: string;
let otherBoatFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-app-passkey-'));
  challenges = new RunChallenges();
  boatFile = path.join(dir, 'studio-hosted-passkeys.json');
  otherBoatFile = path.join(dir, 'office-hosted-passkeys.json');
});
afterEach(() => removeTempDir(dir));

const pairScope = (code = 'p'.repeat(24)): ChallengeScope => ({ kind: 'pair', code });
const runScope = (key = 'card-1'): ChallengeScope => ({ kind: 'run', key, sha256: 'a'.repeat(64) });

function pairPasskey(passkey: SoftPasskey, origin: string, approved: readonly string[] = APPROVED, file = boatFile): RunPasskey {
  const scope = pairScope();
  const registration = passkey.register(challenges.issue(scope), origin);
  const stored = verifyRegistration(registration, challenges, GLASS, new Date(), {
    rpId: RP_ID,
    scope: (s) => s.kind === 'pair' && s.code === (scope as { code: string }).code,
    androidAppOrigins: approved,
  });
  addRunPasskey(stored, file);
  return stored;
}

const runWith = (passkey: SoftPasskey, origin: string, file = boatFile, approved: readonly string[] = APPROVED) =>
  verifyHostedRunAssertion(passkey.assert(challenges.issue(runScope()), origin), challenges, file, approved);

describe('a passkey made in the Android app', () => {
  it('pairs as an app credential under its approved signing origin and runs the paired boat', () => {
    const passkey = new SoftPasskey(RP_ID);
    expect(pairPasskey(passkey, RELEASE_APP)).toMatchObject({ kind: 'android-app', origin: RELEASE_APP, rpId: RP_ID });
    expect(readRunPasskeys(boatFile)).toEqual([expect.objectContaining({ kind: 'android-app', origin: RELEASE_APP })]);
    expect(runWith(passkey, RELEASE_APP)).toMatchObject({ key: 'card-1', credentialId: passkey.credentialId.toString('base64url') });
  });

  it('is refused at pairing when its signing certificate is not approved, or the origin only resembles an approved one', () => {
    for (const origin of [DEBUG_APP, `${RELEASE_APP}x`, RELEASE_APP.slice(0, -1), 'android:apk-key-hash:', RELEASE_APP.toUpperCase()])
      expect(() => pairPasskey(new SoftPasskey(RP_ID), origin), origin).toThrow(/is not https:\/\/glass\.test/);
    expect(readRunPasskeys(boatFile)).toEqual([]);
  });

  it('stops running once its certificate leaves the approved list', () => {
    const passkey = new SoftPasskey(RP_ID);
    pairPasskey(passkey, RELEASE_APP);
    expect(() => runWith(passkey, RELEASE_APP, boatFile, [DEBUG_APP])).toThrow(/not an approved app/);
  });

  it('cannot sign a run with another origin than the one it paired with', () => {
    const passkey = new SoftPasskey(RP_ID);
    pairPasskey(passkey, RELEASE_APP);
    expect(() => runWith(passkey, GLASS, boatFile, [RELEASE_APP, DEBUG_APP])).toThrow(/origin/);
    expect(() => runWith(passkey, DEBUG_APP, boatFile, [RELEASE_APP, DEBUG_APP])).toThrow(/origin/);
  });

  it('keeps the RP, presence and verification checks, and spends each challenge once', () => {
    expect(() => pairPasskey(new SoftPasskey('evil.test'), RELEASE_APP)).toThrow(/not for glass\.test/);
    const unverified = new SoftPasskey(RP_ID);
    const scope = pairScope();
    expect(() =>
      verifyRegistration(unverified.register(challenges.issue(scope), RELEASE_APP, 0x01), challenges, GLASS, new Date(), { rpId: RP_ID, scope: () => true, androidAppOrigins: APPROVED }),
    ).toThrow(/did not verify the user/);
    const passkey = new SoftPasskey(RP_ID);
    pairPasskey(passkey, RELEASE_APP);
    const assertion = passkey.assert(challenges.issue(runScope()), RELEASE_APP);
    verifyHostedRunAssertion(assertion, challenges, boatFile, APPROVED);
    expect(() => verifyHostedRunAssertion(assertion, challenges, boatFile, APPROVED)).toThrow(/unknown, spent/);
  });
});

describe('a passkey made in a browser', () => {
  it('keeps exact HTTPS origin validation and never runs from an app origin', () => {
    const passkey = new SoftPasskey(RP_ID);
    expect(pairPasskey(passkey, GLASS)).toMatchObject({ kind: 'browser', origin: GLASS });
    expect(() => runWith(passkey, 'https://evil.test')).toThrow(/is not https:\/\/glass\.test/);
    expect(() => runWith(passkey, 'https://glass.test:8443')).toThrow(/is not https:\/\/glass\.test/);
    expect(() => runWith(passkey, RELEASE_APP)).toThrow(/is not https:\/\/glass\.test/);
    expect(runWith(passkey, GLASS)).toMatchObject({ key: 'card-1' });
  });

  it('still runs when it was paired before credential kinds were recorded', () => {
    const passkey = new SoftPasskey(RP_ID);
    const { kind: _kind, ...legacy } = pairPasskey(passkey, GLASS, APPROVED, path.join(dir, 'scratch.json'));
    addRunPasskey(legacy, boatFile);
    expect(runWith(passkey, GLASS)).toMatchObject({ key: 'card-1' });
  });
});

describe('a passkey paired to one boat', () => {
  it('leaves other boats unauthorized', () => {
    const studio = new SoftPasskey(RP_ID);
    const office = new SoftPasskey(RP_ID);
    pairPasskey(studio, RELEASE_APP, APPROVED, boatFile);
    pairPasskey(office, GLASS, APPROVED, otherBoatFile);
    expect(() => runWith(studio, RELEASE_APP, otherBoatFile)).toThrow(/not registered for runs/);
    expect(runWith(office, GLASS, otherBoatFile)).toMatchObject({ key: 'card-1' });
  });
});
