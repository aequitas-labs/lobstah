import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { PasskeyError } from './run-passkey.js';

export const RUN_WINDOW_MS = 15 * 60_000;

export function pageKeySigned(publicKey: string, text: string, signature: unknown): boolean {
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{80,200}$/.test(signature)) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
    return verifySignature('sha256', Buffer.from(text, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

interface OpenWindow {
  publicKey: string;
  credentialId: string;
  hosted: boolean;
  until: number;
}

export class RunWindows {
  private readonly open = new Map<string, OpenWindow>();

  constructor(private readonly now: () => number = Date.now) {}

  start(publicKey: unknown, credentialId: string, hosted: boolean): { id: string; until: number } {
    if (typeof publicKey !== 'string' || !/^[A-Za-z0-9_-]{40,400}$/.test(publicKey)) throw new PasskeyError('the window key is not base64url', 400);
    let key;
    try {
      key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
    } catch {
      throw new PasskeyError('the window key is not SPKI DER', 400);
    }
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new PasskeyError('the window key must be a P-256 key', 400);
    this.prune();
    const id = createHash('sha256').update(publicKey).digest('base64url');
    const until = this.now() + RUN_WINDOW_MS;
    this.open.set(id, { publicKey, credentialId, hosted, until });
    return { id, until };
  }

  get(id: unknown, hosted: boolean): (OpenWindow & { id: string }) | undefined {
    if (typeof id !== 'string') return undefined;
    const w = this.open.get(id);
    if (!w || w.until <= this.now() || w.hosted !== hosted) return undefined;
    return { ...w, id };
  }

  verify(id: unknown, hosted: boolean, challenge: string, signature: unknown): string {
    const w = this.get(id, hosted);
    if (!w) throw new PasskeyError('the 15-minute window has ended: confirm with your passkey');
    if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{80,200}$/.test(signature)) throw new PasskeyError('the window signature is not base64url', 400);
    if (!pageKeySigned(w.publicKey, challenge, signature)) throw new PasskeyError('the window signature does not verify');
    return w.credentialId;
  }

  private prune(): void {
    for (const [id, w] of this.open) if (w.until <= this.now()) this.open.delete(id);
  }
}
