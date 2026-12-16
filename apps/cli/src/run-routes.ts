import { decisionDir, readDecision, readDecisionAnswer, readStoredRunScript, withdrawDecision } from '@lobstah/core';
import type { DecisionMeta } from '@lobstah/core';
import {
  APPROVED_ANDROID_APP_ORIGINS,
  PasskeyError,
  RUN_RP_ID,
  RunChallenges,
  addRunPasskey,
  hostedPasskeysFile,
  readRunPasskeys,
  verifyExistingPasskey,
  verifyHostedRunAssertion,
  verifyRegistration,
  verifyRunAssertion,
  type AssertionResponse,
  type RegistrationResponse,
} from './run-passkey.js';
import { RunRegistry, runInterpreterRefusal, runStdin } from './run-exec.js';
import { createHostedPairing, endPairing, pendingPairing, phonePairingRequest } from './run-pairing.js';
import type { HostedPairingOptions } from './run-pairing.js';
import qrcode from 'qrcode-generator';
import { RunWindows, pageKeySigned } from './run-window.js';
import { openRunInputs, openSealedInput, runSealKey } from './run-seal.js';
import { RUN_LINE_SEAL_INFO, isSealedInput, runInputsText, runLineSignedText, sha256Hex, phonePairingSignedText } from '@lobstah/core';
import type { RunInputValues } from '@lobstah/core';

export const RUN_REQUEST_KINDS = [
  'run-passkey-challenge',
  'run-passkey-register',
  'run-challenge',
  'run',
  'run-output',
  'run-line',
  'run-stop',
  'run-dismiss',
  'run-pair-challenge',
  'run-pair-register',
  'run-pair-start',
  'run-pair-request',
] as const;
export type RunRequestKind = (typeof RUN_REQUEST_KINDS)[number];

export const isRunRequestKind = (kind: unknown): kind is RunRequestKind => RUN_REQUEST_KINDS.includes(kind as RunRequestKind);

export interface RunReply {
  status: number;
  body: Record<string, unknown>;
}

export interface RunRequestContext {
  origin: string;
  challenges: RunChallenges;
  confirmRegistration: () => Promise<string | undefined>;
  passkeysFile?: string;
  hostedPasskeysFile?: string;
  pairingFile?: string;
  phonePairing?: Omit<HostedPairingOptions, 'file' | 'phone'>;
  androidAppOrigins?: readonly string[];
  runs: RunRegistry;
  relayed?: boolean;
  windows: RunWindows;
  maxBytes: number;
}

const refuse = (status: number, reason: string): RunReply => ({ status, body: { ok: false, reason } });
const CARD_KEY_RE = /^decision:[a-f0-9]{8}$/;

const PAIRING_EXPIRED = 'This pairing link has expired or was used. Run lobstah run passkey add --hosted on the Mac again.';
const PAIR_FIRST = 'Pair this phone first: run lobstah run passkey add --hosted on the Mac.';

export function runnableCard(key: unknown): { meta: DecisionMeta & { run: NonNullable<DecisionMeta['run']> } } | RunReply {
  if (typeof key !== 'string' || !CARD_KEY_RE.test(key)) return refuse(400, 'A run card key is required.');
  const meta = readDecision(key);
  if (!meta?.run) return refuse(404, `No run card ${key}.`);
  if (readDecisionAnswer(key)) return refuse(409, `Run card ${key} is already answered.`);
  const stored = readStoredRunScript(decisionDir(key)!);
  if (stored?.sha256 !== meta.run.scriptSha256) return refuse(409, "This script changed after it was proposed, so it can't run.");
  return { meta: meta as DecisionMeta & { run: NonNullable<DecisionMeta['run']> } };
}

function unrunnableCard(key: string): RunReply | undefined {
  const stored = readStoredRunScript(decisionDir(key)!);
  const reason = stored ? runInterpreterRefusal(stored.text) : undefined;
  return reason ? refuse(409, reason) : undefined;
}

const passkeyOrigin = (ctx: RunRequestContext): RunReply | undefined =>
  new URL(ctx.origin).hostname === RUN_RP_ID
    ? undefined
    : refuse(409, `Passkeys work from ${ctx.origin.replace('127.0.0.1', RUN_RP_ID)}: open the glass there.`);

function deliverRunLine(key: string, p: Record<string, unknown>, relayed: boolean, runs: RunRegistry): RunReply {
  if (!relayed) {
    const refused = runs.sendLine(key, p.line, p.secret === true);
    return refused ? refuse(409, refused) : { status: 200, body: { ok: true } };
  }
  const hosted = runs.relayedConsole(key);
  if (!hosted) return refuse(409, 'That card has no run from the hosted glass waiting for a line.');
  if (!hosted.lineKey) return refuse(403, 'Only the page that started this run can type into it.');
  if (!isSealedInput(p.sealed)) return refuse(400, 'A line from the hosted glass must be sealed to the boat.');
  if (p.attempt !== hosted.attempt || typeof p.seq !== 'number' || !Number.isSafeInteger(p.seq)) return refuse(403, 'That line is for another run.');
  if (!pageKeySigned(hosted.lineKey, runLineSignedText(key, hosted.attempt, p.seq, p.secret === true, p.sealed), p.signature))
    return refuse(403, "The line's signature does not verify.");
  if (p.seq !== hosted.next) return refuse(409, 'That line was already sent, or one before it is missing.');
  let line: string;
  try {
    line = openSealedInput(p.sealed, runSealKey().privateKey, RUN_LINE_SEAL_INFO);
  } catch (err) {
    if (err instanceof PasskeyError) return refuse(err.status, err.message);
    throw err;
  }
  const refused = runs.sendLine(key, line, p.secret === true, p.seq);
  return refused ? refuse(409, refused) : { status: 200, body: { ok: true } };
}

function logUndeliveredLine(key: string, runs: RunRegistry, relayed: boolean, reply: RunReply): void {
  const cardKeyOnlyInLog = CARD_KEY_RE.test(key) ? key : '(no such card)';
  const attempt = runs.get(key)?.attempt.id ?? 'no run';
  const from = relayed ? 'the hosted glass' : 'this Mac';
  console.info(`Run ${cardKeyOnlyInLog} line from ${from} not delivered (${attempt}): ${String(reply.body.reason ?? reply.status)}`);
}

export async function handleRunRequest(kind: RunRequestKind, payload: unknown, ctx: RunRequestContext): Promise<RunReply> {
  const relayed = ctx.relayed === true;
  if (relayed && (kind === 'run-passkey-challenge' || kind === 'run-passkey-register')) return refuse(403, 'Set up the Mac’s passkey on the Mac.');
  if (relayed && kind === 'run-pair-start') return refuse(403, 'Pair a phone from the Mac');
  if (!relayed && kind === 'run-pair-request') return refuse(403, 'Request pairing from the hosted glass');
  const wrongOrigin = !relayed && ['run-passkey-challenge', 'run-passkey-register', 'run-challenge', 'run'].includes(kind) ? passkeyOrigin(ctx) : undefined;
  if (wrongOrigin) return wrongOrigin;
  const keysFile = relayed ? (ctx.hostedPasskeysFile ?? hostedPasskeysFile()) : ctx.passkeysFile;
  const p = (payload ?? {}) as Record<string, unknown>;
  try {
    switch (kind) {
      case 'run-passkey-challenge': {
        const existing = readRunPasskeys(ctx.passkeysFile);
        return {
          status: 200,
          body: {
            ok: true,
            challenge: ctx.challenges.issue({ kind: 'register' }),
            rpId: RUN_RP_ID,
            registered: existing.length,
            ...(existing.length
              ? { existingChallenge: ctx.challenges.issue({ kind: 'existing' }), credentialIds: existing.map((k) => k.credentialId) }
              : {}),
          },
        };
      }
      case 'run-passkey-register': {
        const passkey = verifyRegistration(p as unknown as RegistrationResponse, ctx.challenges, ctx.origin);
        if (readRunPasskeys(ctx.passkeysFile).length) {
          if (!p.existing) return refuse(403, 'A passkey is already registered: confirm with it to register another.');
          verifyExistingPasskey(p.existing as AssertionResponse, ctx.challenges, ctx.origin, ctx.passkeysFile);
        }
        const refused = await ctx.confirmRegistration();
        if (refused) return refuse(403, refused);
        addRunPasskey(passkey, ctx.passkeysFile);
        return { status: 201, body: { ok: true, credentialId: passkey.credentialId, createdAt: passkey.createdAt } };
      }
      case 'run-challenge': {
        const card = runnableCard(p.key);
        if ('status' in card) return card;
        if (p.sha256 !== card.meta.run.scriptSha256) return refuse(409, "The script this page shows is not the card's: reload it.");
        const missing = unrunnableCard(card.meta.key);
        if (missing) return missing;
        const inputs = typeof p.inputsSha256 === 'string' && /^[a-f0-9]{64}$/.test(p.inputsSha256) ? p.inputsSha256 : undefined;
        if (relayed && !inputs) return refuse(400, "The inputs' hash is required.");
        const sha256 = card.meta.run.scriptSha256;
        const window = p.window === undefined ? undefined : ctx.windows.get(p.window, relayed);
        if (window)
          return {
            status: 200,
            body: {
              ok: true,
              challenge: ctx.challenges.issue({ kind: 'run', key: card.meta.key, sha256, window: window.id, ...(inputs ? { inputs } : {}) }),
              window: window.id,
              windowUntil: window.until,
              sha256,
            },
          };
        const keys = readRunPasskeys(keysFile);
        if (!keys.length) return refuse(409, relayed ? PAIR_FIRST : 'Set up a passkey in Configuration to run cards.');
        const rpId = relayed ? keys[0]!.rpId : RUN_RP_ID;
        return {
          status: 200,
          body: {
            ok: true,
            challenge: ctx.challenges.issue({ kind: 'run', key: card.meta.key, sha256, ...(inputs ? { inputs } : {}) }),
            rpId,
            credentialIds: keys.filter((k) => !relayed || k.rpId === rpId).map((k) => k.credentialId),
            sha256,
          },
        };
      }
      case 'run': {
        let verified: { key: string; sha256: string; credentialId: string; inputs?: string };
        if (p.window !== undefined) {
          const scope = typeof p.challenge === 'string' ? ctx.challenges.spend(p.challenge) : undefined;
          if (scope?.kind !== 'run' || scope.window !== p.window) return refuse(403, 'The run challenge is unknown, spent or older than two minutes.');
          const credentialId = ctx.windows.verify(p.window, relayed, p.challenge as string, p.windowSignature);
          verified = { key: scope.key, sha256: scope.sha256, credentialId, ...(scope.inputs ? { inputs: scope.inputs } : {}) };
        } else
          verified = relayed
            ? verifyHostedRunAssertion(p as unknown as AssertionResponse, ctx.challenges, keysFile, ctx.androidAppOrigins ?? APPROVED_ANDROID_APP_ORIGINS)
            : verifyRunAssertion(p as unknown as AssertionResponse, ctx.challenges, ctx.origin, ctx.passkeysFile);
        if (verified.key !== p.key) return refuse(403, 'The passkey signed a different card.');
        const card = runnableCard(p.key);
        if ('status' in card) return card;
        if (verified.sha256 !== card.meta.run.scriptSha256) return refuse(409, "The passkey signed a script that is not the card's.");
        const missing = unrunnableCard(card.meta.key);
        if (missing) return missing;
        if (relayed && !verified.inputs) return refuse(403, 'The inputs were not confirmed.');
        if (verified.inputs && (!p.inputs || typeof p.inputs !== 'object' || sha256Hex(runInputsText(p.inputs as RunInputValues)) !== verified.inputs))
          return refuse(403, 'The inputs are not the ones that were confirmed.');
        if (ctx.runs.get(card.meta.key)?.attempt.state === 'running') return refuse(409, 'This card is already running.');
        const plain = openRunInputs(card.meta.run, p.inputs, relayed);
        if ('reason' in plain) return refuse(400, plain.reason);
        const input = runStdin(card.meta.run, plain);
        if ('reason' in input) return refuse(400, input.reason);
        const opened = p.window === undefined && p.windowKey !== undefined ? ctx.windows.start(p.windowKey, verified.credentialId, relayed) : undefined;
        const lineKey = opened ? (p.windowKey as string) : p.window !== undefined ? ctx.windows.get(p.window, relayed)?.publicKey : undefined;
        void ctx.runs.start(card.meta, input.values, input.stdin, verified.credentialId, {
          maxBytes: ctx.maxBytes,
          ...(relayed ? { relayed: lineKey ? { lineKey } : {} } : {}),
        });
        return { status: 202, body: { ok: true, running: true, key: card.meta.key, ...(opened ? { window: opened.id, windowUntil: opened.until } : {}) } };
      }
      case 'run-line': {
        const key = typeof p.key === 'string' ? p.key : '';
        const reply = deliverRunLine(key, p, relayed, ctx.runs);
        if (reply.status >= 400) logUndeliveredLine(key, ctx.runs, relayed, reply);
        return reply;
      }
      case 'run-stop': {
        const refused = ctx.runs.stop(typeof p.key === 'string' ? p.key : '');
        return refused ? refuse(409, refused) : { status: 202, body: { ok: true } };
      }
      case 'run-dismiss': {
        const card = runnableCard(p.key);
        if ('status' in card) return card;
        if (!ctx.runs.get(card.meta.key)?.result) return refuse(409, 'Stop the command before dismissing this card.');
        withdrawDecision(card.meta.key, 'you dismissed its run');
        return { status: 200, body: { ok: true } };
      }
      case 'run-pair-start': {
        const pairing = await createHostedPairing({ ...ctx.phonePairing, file: ctx.pairingFile });
        const qr = qrcode(0, 'M');
        qr.addData(pairing.link);
        qr.make();
        return { status: 201, body: { ok: true, link: pairing.link, expiresAt: pairing.expiresAt, qr: qr.createDataURL(4, 16) } };
      }
      case 'run-pair-request': {
        const phone = phonePairingRequest(p);
        if (!phone) return refuse(400, 'Not approved');
        const pairing = await createHostedPairing({ ...ctx.phonePairing, file: ctx.pairingFile, phone });
        return { status: 201, body: { ok: true, pair: pairing.pair, expiresAt: pairing.expiresAt } };
      }
      case 'run-pair-challenge': {
        const pairing = pendingPairing(p.pair, Date.now(), ctx.pairingFile);
        if (!pairing) return refuse(403, PAIRING_EXPIRED);
        if (pairing.phone && !pageKeySigned(pairing.phone.publicKey, phonePairingSignedText(p.pair as string, 'challenge'), p.signature)) return refuse(403, 'Not approved');
        return { status: 200, body: { ok: true, challenge: ctx.challenges.issue({ kind: 'pair', code: p.pair as string }), rpId: pairing.rpId } };
      }
      case 'run-pair-register': {
        const pairing = pendingPairing(p.pair, Date.now(), ctx.pairingFile);
        if (!pairing) return refuse(403, PAIRING_EXPIRED);
        if (pairing.phone && !pageKeySigned(pairing.phone.publicKey, phonePairingSignedText(p.pair as string, 'register', p.registration), p.signature)) return refuse(403, 'Not approved');
        const passkey = verifyRegistration(p.registration as RegistrationResponse, ctx.challenges, pairing.origin, new Date(), {
          rpId: pairing.rpId,
          scope: (s) => s.kind === 'pair' && s.code === p.pair,
          androidAppOrigins: ctx.androidAppOrigins ?? APPROVED_ANDROID_APP_ORIGINS,
        });
        endPairing(ctx.pairingFile);
        addRunPasskey(passkey, ctx.hostedPasskeysFile ?? hostedPasskeysFile());
        return { status: 201, body: { ok: true, credentialId: passkey.credentialId, createdAt: passkey.createdAt } };
      }
      case 'run-output': {
        const key = typeof p.key === 'string' ? p.key : '';
        const live = ctx.runs.get(key);
        if (!live) return refuse(404, 'No run for that card on this glass.');
        const after = p.id && p.id !== live.attempt.id ? 0 : typeof p.after === 'number' && p.after >= 0 ? p.after : 0;
        const from = Math.max(0, after - live.dropped);
        return {
          status: 200,
          body: {
            ok: true,
            id: live.attempt.id,
            state: live.attempt.state,
            startedAt: live.attempt.startedAt,
            finishedAt: live.attempt.finishedAt,
            warning: live.error,
            text: live.output.slice(from),
            next: live.dropped + live.output.length,
            ...(live.result ? { result: live.result } : {}),
          },
        };
      }
    }
  } catch (err) {
    if (err instanceof PasskeyError) return refuse(err.status, err.message);
    throw err;
  }
}
