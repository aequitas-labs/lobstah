import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lobstahHome } from '@lobstah/core';
import { validShowHash } from '@lobstah/glass-ui';

export { validShowHash };

export const PRESENCE_RECENT_MS = 180_000;
export const PRESENCE_VISIBLE_MS = 10_000;
export const PAGE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_PAGES = 64;
const UA_MAX = 512;

export type GlassHost = 'claude' | 'chrome' | 'edge' | 'firefox' | 'safari' | 'electron' | 'other';

export function glassHost(userAgent: string): GlassHost {
  if (/\bClaude\/\d/.test(userAgent)) return 'claude';
  if (/\bElectron\/\d/.test(userAgent)) return 'electron';
  if (/\bEdg\/\d/.test(userAgent)) return 'edge';
  if (/\bFirefox\/\d/.test(userAgent)) return 'firefox';
  if (/\b(?:Chrome|Chromium|CriOS)\/\d/.test(userAgent)) return 'chrome';
  if (/\bVersion\/\d.*\bSafari\/\d/.test(userAgent)) return 'safari';
  return 'other';
}

export interface GlassPage {
  id: string;
  visible: boolean;
  standalone: boolean;
  userAgent: string;
  host: GlassHost;
  seenAt: number;
}

export interface GlassShow {
  id: string;
  hash: string;
}

export interface ShowResult {
  delivered: boolean;
  id?: string;
  page?: string;
  host?: GlassHost;
  visible?: boolean;
  seenAgoMs?: number;
  userAgent?: string;
}

export class GlassPresence {
  private readonly pages = new Map<string, GlassPage>();
  private readonly shows = new Map<string, GlassShow>();

  constructor(private readonly clock: () => number = Date.now) {}

  seen(id: string, visible: boolean, userAgent: string, standalone = false): GlassShow | null {
    const now = this.clock();
    this.prune(now);
    const ua = userAgent.slice(0, UA_MAX);
    this.pages.delete(id);
    this.pages.set(id, { id, visible, standalone, userAgent: ua, host: glassHost(ua), seenAt: now });
    while (this.pages.size > MAX_PAGES) this.pages.delete(this.pages.keys().next().value!);
    const show = this.shows.get(id);
    if (!show) return null;
    this.shows.delete(id);
    return show;
  }

  gone(id: string): void {
    this.pages.delete(id);
    this.shows.delete(id);
  }

  target(installedOnly = false): GlassPage | undefined {
    const now = this.clock();
    this.prune(now);
    const recent = [...this.pages.values()].sort((a, b) => b.seenAt - a.seenAt);
    if (installedOnly) return recent.find((p) => p.standalone && p.host === 'chrome' && p.visible && now - p.seenAt <= PRESENCE_VISIBLE_MS);
    return recent.find((p) => p.visible && now - p.seenAt <= PRESENCE_VISIBLE_MS) ?? recent[0];
  }

  show(hash: string, installedOnly = false): ShowResult {
    const page = this.target(installedOnly);
    if (!page) return { delivered: false };
    const now = this.clock();
    const id = randomBytes(9).toString('base64url');
    this.shows.set(page.id, { id, hash });
    return {
      delivered: true,
      id,
      page: page.id,
      host: page.host,
      visible: page.visible && now - page.seenAt <= PRESENCE_VISIBLE_MS,
      seenAgoMs: now - page.seenAt,
      userAgent: page.userAgent,
    };
  }

  private prune(now: number): void {
    for (const [id, p] of this.pages) if (now - p.seenAt > PRESENCE_RECENT_MS) this.pages.delete(id);
    for (const id of this.shows.keys()) if (!this.pages.has(id)) this.shows.delete(id);
  }
}

export const showSecretPath = (): string => path.join(lobstahHome(), 'state', 'glass-show.secret');
const SECRET_RE = /^[0-9a-f]{64}$/;

export function readShowSecret(): string | undefined {
  try {
    const file = showSecretPath();
    if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) return undefined;
    const secret = fs.readFileSync(file, 'utf8').trim();
    return SECRET_RE.test(secret) ? secret : undefined;
  } catch {
    return undefined;
  }
}

export function ensureShowSecret(): string {
  const existing = readShowSecret();
  if (existing) return existing;
  const file = showSecretPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const secret = randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(file, secret, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const raced = readShowSecret();
    if (raced) return raced;
    fs.writeFileSync(file, secret, { mode: 0o600 });
  }
  fs.chmodSync(file, 0o600);
  return secret;
}

export function showSecretMatches(supplied: unknown): boolean {
  const secret = readShowSecret();
  if (!secret || typeof supplied !== 'string' || supplied.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(secret));
}

export function requestShow(port: number, hash: string, timeoutMs = 2000, installedOnly = false): Promise<ShowResult> {
  const secret = ensureShowSecret();
  const body = JSON.stringify({ hash, ...(installedOnly ? { app: true } : {}) });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/show',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-lobstah-show-secret': secret },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          let parsed: (ShowResult & { reason?: string }) | undefined;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ShowResult & { reason?: string };
          } catch {
            parsed = undefined;
          }
          if (res.statusCode === 200 && parsed && typeof parsed.delivered === 'boolean') return resolve(parsed);
          reject(new Error(`the glass on port ${port} refused the show (${res.statusCode}${parsed?.reason ? `: ${parsed.reason}` : ''})`));
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`the glass on port ${port} did not answer within ${timeoutMs} ms`)));
    req.on('error', (e) => reject((e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? new Error(`no glass is running on port ${port}`) : e));
    req.end(body);
  });
}
