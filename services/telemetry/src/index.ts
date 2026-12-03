import type { D1Database, Env, ExecutionContext, ScheduledController } from './bindings.js';
import { WORKER_HARNESSES, WORKER_MODELS, WORKER_MODEL_RE } from '../../../packages/core/src/worker-profile.js';
import { WORKER_EFFORTS, WORKER_PERMISSIONS } from '../../../packages/core/src/worker-metadata.js';
import type { WorkerProfile } from '../../../packages/core/src/worker-profile.js';
import { CATCH_USAGE_KEYS, USAGE_BUCKETS, GROUNDS_BUCKETS, HELM_COUNTS, WHARF_KINDS } from '../../../packages/core/src/telemetry-usage.js';
import type { CatchUsage, BoatAccess, GroundsBucket, UsageBucket } from '../../../packages/core/src/telemetry-usage.js';

export const RETENTION_DAYS = 90;
export const ACTIVE_DAYS = 30;
export const MAX_BODY_BYTES = 64 * 1024;
const DAY_MS = 86_400_000;
export const MAX_TRAPS = 100;
export const MAX_WORKERS = 100;
export const FIELDS = ['schema', 'version', 'os', 'arch', 'installId', 'date', 'catches', 'helms', 'helm', 'traps', 'byWorker', 'grounds', 'wharf', 'boats', 'boatAccess'] as const;
const TRAP_NAME = /^[a-z]{2,8}-[a-z]{2,8}$/;
const OS = ['macos', 'linux', 'windows', 'other'];
const ARCH = ['x64', 'arm64', 'other'];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,32})?$/;
const MAX_CATCHES_TODAY = 10_000;
const MAX_TOTAL_CATCHES = 10_000_000;

export interface Submission {
  schema: 2;
  version: string;
  os: string;
  arch: string;
  installId: string;
  date: string;
  catches: { today: number; total: number } & CatchUsage;
  helms: 'none' | 'one' | 'several' | null;
  helm: WorkerProfile | null;
  traps: Array<WorkerProfile & { name: string; today: number }>;
  byWorker: Array<WorkerProfile & { today: number }>;
  grounds: { total: GroundsBucket; local: GroundsBucket; wharf: GroundsBucket };
  wharf: 'none' | 'hosted' | 'self-hosted' | 'both';
  boats: Exclude<UsageBucket, '0'> | null;
  boatAccess: BoatAccess;
}

export function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function count(v: unknown, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
}

function object(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function enumOrNull(v: unknown, choices: readonly string[]): boolean {
  return v === null || typeof v === 'string' && choices.includes(v);
}

function profile(v: Record<string, unknown>): WorkerProfile | undefined {
  if (!enumOrNull(v.harness, WORKER_HARNESSES) ||
      !(v.model === null || typeof v.model === 'string' && WORKER_MODEL_RE.test(v.model) && (WORKER_MODELS as readonly string[]).includes(v.model)) ||
      !object(v.config) || Object.keys(v.config).some((k) => k !== 'effort' && k !== 'permissionMode') ||
      !enumOrNull(v.config.effort, WORKER_EFFORTS) || !enumOrNull(v.config.permissionMode, WORKER_PERMISSIONS)) return undefined;
  return { harness: v.harness, model: v.model, config: { effort: v.config.effort, permissionMode: v.config.permissionMode } } as WorkerProfile;
}

const PROFILE_KEYS = ['harness', 'model', 'config'];
function keys(v: unknown, allowed: readonly string[]): v is Record<string, unknown> {
  return object(v) && Object.keys(v).length === allowed.length && Object.keys(v).every((k) => allowed.includes(k));
}
function bounds(bucket: string): [number, number] {
  if (bucket.endsWith('+')) return [Number.parseInt(bucket), Infinity];
  const parts = bucket.split('-').map(Number); return [parts[0]!, parts[1] ?? parts[0]!];
}
function fits(n: number, values: string[]): boolean {
  return values.reduce((sum, v) => sum + bounds(v)[0], 0) <= n && values.reduce((sum, v) => sum + bounds(v)[1], 0) >= n;
}

export function validate(body: unknown, now: number): { ok: true; value: Submission } | { ok: false; error: string } {
  if (!object(body)) return { ok: false, error: 'body must be a JSON object' };
  const b = body;
  const unknown = Object.keys(b).filter((k) => !(FIELDS as readonly string[]).includes(k));
  if (unknown.length > 0) return { ok: false, error: `unknown field: ${unknown[0]!.slice(0, 40)}` };
  const missing = FIELDS.filter((k) => !(k in b));
  if (missing.length > 0) return { ok: false, error: `missing field: ${missing[0]}` };
  if (b.schema !== 2) return { ok: false, error: 'schema must be 2' };
  if (typeof b.version !== 'string' || !VERSION.test(b.version)) return { ok: false, error: 'invalid version' };
  if (typeof b.os !== 'string' || !OS.includes(b.os)) return { ok: false, error: 'invalid os' };
  if (typeof b.arch !== 'string' || !ARCH.includes(b.arch)) return { ok: false, error: 'invalid arch' };
  if (typeof b.installId !== 'string' || !UUID_V4.test(b.installId)) return { ok: false, error: 'invalid installId' };
  const todayGiveOrTakeADayOfClockSkew = [utcDate(now - DAY_MS), utcDate(now), utcDate(now + DAY_MS)];
  if (typeof b.date !== 'string' || !todayGiveOrTakeADayOfClockSkew.includes(b.date)) {
    return { ok: false, error: 'date must be the current UTC date' };
  }
  if (!keys(b.catches, ['today', 'total', ...CATCH_USAGE_KEYS])) return { ok: false, error: 'invalid catches' };
  const { today, total } = b.catches;
  if (!count(today, MAX_CATCHES_TODAY) || !count(total, MAX_TOTAL_CATCHES) || today > total) return { ok: false, error: 'invalid catches counts' };
  const c = b.catches;
  if (!CATCH_USAGE_KEYS.every((k) => typeof c[k] === 'string' && (USAGE_BUCKETS as readonly string[]).includes(c[k] as string))) return { ok: false, error: 'invalid catch usage bucket' };
  const catches: Submission['catches'] = { today, total, withHelm: c.withHelm as UsageBucket, withoutHelm: c.withoutHelm as UsageBucket,
    helmUnknown: c.helmUnknown as UsageBucket, onLocal: c.onLocal as UsageBucket, onWharf: c.onWharf as UsageBucket, locationUnknown: c.locationUnknown as UsageBucket };
  if (!fits(today, [catches.withHelm, catches.withoutHelm, catches.helmUnknown]) || !fits(today, [catches.onLocal, catches.onWharf, catches.locationUnknown])) return { ok: false, error: 'inconsistent catch usage buckets' };
  if (!enumOrNull(b.helms, HELM_COUNTS)) return { ok: false, error: 'invalid helms' };
  if (b.helms !== 'one' && b.helm !== null) return { ok: false, error: 'helm profile requires one live helm' };
  if (!keys(b.grounds, ['total', 'local', 'wharf']) || !Object.values(b.grounds).every((v) => typeof v === 'string' && (GROUNDS_BUCKETS as readonly string[]).includes(v)) || b.grounds.total === '0') return { ok: false, error: 'invalid grounds' };
  const grounds = b.grounds as Submission['grounds'];
  const [lo, hi] = bounds(grounds.total), [localLo, localHi] = bounds(grounds.local), [wharfLo, wharfHi] = bounds(grounds.wharf);
  if (lo > localHi + wharfHi || hi < localLo + wharfLo) return { ok: false, error: 'inconsistent grounds' };
  if (typeof b.wharf !== 'string' || !(WHARF_KINDS as readonly string[]).includes(b.wharf) || (b.wharf === 'none') !== (grounds.wharf === '0')) return { ok: false, error: 'invalid wharf' };
  if (!enumOrNull(b.boats, USAGE_BUCKETS.slice(1)) || b.wharf === 'none' && b.boats !== '1') return { ok: false, error: 'invalid boats' };
  if (!keys(b.boatAccess, ['work', 'read', 'helm']) || !Object.values(b.boatAccess).every((v) => v === null || typeof v === 'boolean') || b.wharf === 'none' && Object.values(b.boatAccess).some((v) => v !== false)) return { ok: false, error: 'invalid boatAccess' };
  let helm: WorkerProfile | null = null;
  if (b.helm !== null) {
    if (!object(b.helm) || Object.keys(b.helm).some((k) => !PROFILE_KEYS.includes(k))) return { ok: false, error: 'invalid helm' };
    const p = profile(b.helm);
    if (!p) return { ok: false, error: 'invalid helm worker' };
    helm = p;
  }
  if (!Array.isArray(b.traps) || b.traps.length > MAX_TRAPS) return { ok: false, error: 'invalid traps: maximum 100' };
  const traps: Submission['traps'] = [];
  const names = new Set<string>();
  let trapCatches = 0;
  for (const t of b.traps) {
    if (!object(t) || Object.keys(t).some((k) => !['name', 'today', ...PROFILE_KEYS].includes(k)) ||
        typeof t.name !== 'string' || t.name.length < 5 || t.name.length > 17 || t.name.trim() !== t.name || !TRAP_NAME.test(t.name) ||
        !count(t.today, MAX_CATCHES_TODAY) || t.today === 0 || names.has(t.name)) return { ok: false, error: 'invalid trap' };
    names.add(t.name);
    trapCatches += t.today;
    const p = profile(t);
    if (!p) return { ok: false, error: 'invalid trap worker' };
    traps.push({ name: t.name, today: t.today, ...p });
  }
  if (!Array.isArray(b.byWorker) || b.byWorker.length > MAX_WORKERS) return { ok: false, error: 'invalid byWorker: maximum 100' };
  const byWorker: Submission['byWorker'] = [];
  const workers = new Set<string>();
  for (const w of b.byWorker) {
    if (!object(w) || Object.keys(w).some((k) => !['today', ...PROFILE_KEYS].includes(k)) || !count(w.today, MAX_CATCHES_TODAY) || w.today === 0) return { ok: false, error: 'invalid headless worker' };
    const p = profile(w);
    if (!p || workers.has(JSON.stringify(p))) return { ok: false, error: 'invalid/duplicate headless worker' };
    workers.add(JSON.stringify(p));
    trapCatches += w.today;
    byWorker.push({ ...p, today: w.today });
  }
  if (trapCatches > today) return { ok: false, error: 'worker counts exceed catches.today' };
  return { ok: true, value: { schema: 2, version: b.version, os: b.os, arch: b.arch, installId: b.installId, date: b.date,
    catches: { today, total, withHelm: catches.withHelm, withoutHelm: catches.withoutHelm, helmUnknown: catches.helmUnknown,
      onLocal: catches.onLocal, onWharf: catches.onWharf, locationUnknown: catches.locationUnknown },
    helms: b.helms as Submission['helms'], helm, traps, byWorker, grounds,
    wharf: b.wharf as Submission['wharf'], boats: b.boats as Submission['boats'],
    boatAccess: { work: b.boatAccess.work as boolean | null, read: b.boatAccess.read as boolean | null, helm: b.boatAccess.helm as boolean | null } } };
}

function usage(s: Submission): Record<string, string> {
  const flag = (v: boolean | null) => v === null ? 'unknown' : v ? 'yes' : 'no';
  return { helms: s.helms ?? 'unknown', wharf: s.wharf, boats: s.boats ?? 'unknown',
    groundsTotal: s.grounds.total, groundsLocal: s.grounds.local, groundsWharf: s.grounds.wharf,
    workAccess: flag(s.boatAccess.work), readAccess: flag(s.boatAccess.read), helmAccess: flag(s.boatAccess.helm),
    withHelm: s.catches.withHelm, withoutHelm: s.catches.withoutHelm, helmUnknown: s.catches.helmUnknown,
    onLocal: s.catches.onLocal, onWharf: s.catches.onWharf, locationUnknown: s.catches.locationUnknown };
}

function attribution(s: Submission): Array<{ harness: string; model: string; today: number }> {
  const rows = new Map<string, { harness: string; model: string; today: number }>();
  const add = (harness: string | null, model: string | null, today: number) => {
    const key = JSON.stringify([harness, model]);
    const previous = rows.get(key);
    rows.set(key, { harness: harness ?? '', model: model ?? '', today: (previous?.today ?? 0) + today });
  };
  for (const r of [...s.traps, ...s.byWorker]) add(r.harness, r.model, r.today);
  const missing = s.catches.today - [...rows.values()].reduce((n, r) => n + r.today, 0);
  if (missing > 0) add(null, null, missing);
  return [...rows.values()];
}

export async function record(db: D1Database, s: Submission): Promise<void> {
  const attributed = JSON.stringify(attribution(s));
  const snapshot = JSON.stringify(usage(s));
  await db.batch([
    db.prepare(`INSERT INTO daily_usage_totals (date, dimension, bucket, installs)
      SELECT ?2, key, value, SUM(n) FROM (
        SELECT key, value, 1 AS n FROM json_each(?3)
        UNION ALL SELECT j.key, j.value, -1 AS n FROM usage_submissions u, json_each(u.data) j WHERE u.install_id=?1 AND u.date=?2
      ) WHERE true GROUP BY key, value
      ON CONFLICT(date, dimension, bucket) DO UPDATE SET installs=installs+excluded.installs`).bind(s.installId, s.date, snapshot),
    db.prepare(`INSERT INTO usage_submissions VALUES (?1,?2,?3)
      ON CONFLICT(install_id,date) DO UPDATE SET data=excluded.data`).bind(s.installId, s.date, snapshot),
    db.prepare(`INSERT INTO daily_worker_totals (date, harness, model, catches_today)
      SELECT ?2, harness, model, SUM(n) FROM (
        SELECT json_extract(value, '$.harness') AS harness, json_extract(value, '$.model') AS model,
               json_extract(value, '$.today') AS n FROM json_each(?3)
        UNION ALL SELECT harness, model, -catches_today FROM attribution_submissions WHERE install_id = ?1 AND date = ?2
      ) WHERE true GROUP BY harness, model
      ON CONFLICT(date, harness, model) DO UPDATE SET catches_today = catches_today + excluded.catches_today`)
      .bind(s.installId, s.date, attributed),
    db.prepare('DELETE FROM attribution_submissions WHERE install_id = ?1 AND date = ?2').bind(s.installId, s.date),
    db.prepare(`INSERT INTO attribution_submissions (install_id, date, harness, model, catches_today)
      SELECT ?1, ?2, json_extract(value, '$.harness'), json_extract(value, '$.model'), json_extract(value, '$.today') FROM json_each(?3)`)
      .bind(s.installId, s.date, attributed),
    db
      .prepare(
        `INSERT INTO daily_totals (date, active_installs, catches_today, new_catches)
         SELECT ?2,
                CASE WHEN prev.today IS NULL THEN 1 ELSE 0 END,
                MAX(0, ?3 - COALESCE(prev.today, 0)),
                MAX(0, ?3 - COALESCE(prev.today, 0))
         FROM (SELECT (SELECT catches_today FROM submissions WHERE install_id = ?1 AND date = ?2) AS today) AS prev
         WHERE true
         ON CONFLICT(date) DO UPDATE SET
           active_installs = active_installs + excluded.active_installs,
           catches_today = catches_today + excluded.catches_today,
           new_catches = new_catches + excluded.new_catches`,
      )
      .bind(s.installId, s.date, s.catches.today),
    db
      .prepare(
        `INSERT INTO submissions (install_id, date, version, os, arch, catches_today, total_catches, helm)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(install_id, date) DO UPDATE SET
           version = excluded.version, os = excluded.os, arch = excluded.arch, helm = excluded.helm,
           catches_today = MAX(catches_today, excluded.catches_today),
           total_catches = MAX(total_catches, excluded.total_catches)`,
      )
      .bind(s.installId, s.date, s.version, s.os, s.arch, s.catches.today, s.catches.total, s.helm === null ? null : JSON.stringify(s.helm)),
    db.prepare('DELETE FROM trap_submissions WHERE install_id = ?1 AND date = ?2').bind(s.installId, s.date),
    db.prepare(`INSERT INTO trap_submissions (install_id, date, name, catches_today, harness, model, effort, permission_mode)
                SELECT ?1, ?2, json_extract(value, '$.name'), json_extract(value, '$.today'), json_extract(value, '$.harness'),
                       json_extract(value, '$.model'), json_extract(value, '$.config.effort'), json_extract(value, '$.config.permissionMode') FROM json_each(?3)`)
      .bind(s.installId, s.date, JSON.stringify(s.traps)),
    db.prepare('DELETE FROM worker_submissions WHERE install_id = ?1 AND date = ?2').bind(s.installId, s.date),
    db.prepare(`INSERT INTO worker_submissions (install_id, date, harness, model, effort, permission_mode, catches_today)
      SELECT ?1, ?2, COALESCE(json_extract(value, '$.harness'), ''), COALESCE(json_extract(value, '$.model'), ''),
             COALESCE(json_extract(value, '$.config.effort'), ''), COALESCE(json_extract(value, '$.config.permissionMode'), ''),
             json_extract(value, '$.today') FROM json_each(?3)`)
      .bind(s.installId, s.date, JSON.stringify(s.byWorker)),
  ]);
}

export async function prune(db: D1Database, now: number): Promise<void> {
  const cutoff = utcDate(now - RETENTION_DAYS * DAY_MS);
  await db.batch([
    db.prepare('DELETE FROM usage_submissions WHERE date < ?1').bind(cutoff),
    db.prepare('DELETE FROM trap_submissions WHERE date < ?1').bind(cutoff),
    db.prepare('DELETE FROM worker_submissions WHERE date < ?1').bind(cutoff),
    db.prepare('DELETE FROM attribution_submissions WHERE date < ?1').bind(cutoff),
    db.prepare('DELETE FROM submissions WHERE date < ?1').bind(cutoff),
  ]);
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

async function readBodyWhateverContentLengthSays(request: Request, maxBytes: number): Promise<Uint8Array | undefined> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function submit(request: Request, env: Env, now: number): Promise<Response> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return json({ error: 'content-type must be application/json' }, 415);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ error: 'body too large' }, 413);
  const bytes = await readBodyWhateverContentLengthSays(request, MAX_BODY_BYTES);
  if (!bytes) return json({ error: 'body too large' }, 413);
  const text = new TextDecoder().decode(bytes);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'body is not JSON' }, 400);
  }
  const v = validate(body, now);
  if (!v.ok) return json({ error: v.error }, 400);
  if (env.GLOBAL_LIMITER && !(await env.GLOBAL_LIMITER.limit({ key: 'submit' })).success) return json({ error: 'rate limited' }, 429);
  if (env.SUBMIT_LIMITER && !(await env.SUBMIT_LIMITER.limit({ key: v.value.installId })).success) return json({ error: 'rate limited' }, 429);
  await record(env.DB, v.value);
  return new Response(null, { status: 204 });
}

async function activeCounts(env: Env, now: number): Promise<{ activeBoats: number; activeTraps: number }> {
  const since = utcDate(now - (ACTIVE_DAYS - 1) * DAY_MS);
  const today = utcDate(now);
  const [boats, traps] = await Promise.all([
    env.DB.prepare('SELECT COUNT(DISTINCT install_id) AS n FROM submissions WHERE date BETWEEN ?1 AND ?2')
      .bind(since, today).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM
      (SELECT install_id, name FROM trap_submissions WHERE date BETWEEN ?1 AND ?2 GROUP BY install_id, name)`)
      .bind(since, today).first<{ n: number }>(),
  ]);
  return { activeBoats: boats?.n ?? 0, activeTraps: traps?.n ?? 0 };
}

async function totalCatches(env: Env): Promise<number> {
  const row = await env.DB.prepare('SELECT COALESCE(SUM(new_catches), 0) AS n FROM daily_totals').first<{ n: number }>();
  return row?.n ?? 0;
}

async function badge(env: Env, kind: 'catches' | 'boats' | 'traps', now: number): Promise<Response> {
  const n = kind === 'catches' ? await totalCatches(env) : (await activeCounts(env, now))[kind === 'boats' ? 'activeBoats' : 'activeTraps'];
  const label = kind === 'catches' ? '🦞' : `${kind} (30d)`;
  return json(
    { schemaVersion: 1, label, message: String(n), color: 'e05d44', cacheSeconds: 3600 },
    200,
    { 'cache-control': 'public, max-age=300' },
  );
}

async function stats(env: Env, url: URL, now: number): Promise<Response> {
  const days = Math.min(Math.max(Number.parseInt(url.searchParams.get('days') ?? '30', 10) || 30, 1), 3660);
  const since = utcDate(now - (days - 1) * DAY_MS);
  const [total, active, rows, workers, usages] = await Promise.all([
    totalCatches(env),
    activeCounts(env, now),
    env.DB.prepare(
      'SELECT date, active_installs AS activeInstalls, catches_today AS catchesToday, new_catches AS newCatches FROM daily_totals WHERE date >= ?1 ORDER BY date',
    )
      .bind(since)
      .all(),
    env.DB.prepare(`SELECT date, NULLIF(harness, '') AS harness, NULLIF(model, '') AS model, catches_today AS catchesToday
                    FROM daily_worker_totals WHERE date >= ?1 AND catches_today > 0 ORDER BY date, harness, model`).bind(since).all(),
    env.DB.prepare('SELECT date, dimension, bucket, installs FROM daily_usage_totals WHERE date >= ?1 AND installs > 0 ORDER BY date, dimension, bucket').bind(since).all(),
  ]);
  return json({ totalCatches: total, ...active, activeDays: ACTIVE_DAYS, retentionDays: RETENTION_DAYS, days: rows.results, byWorker: workers.results, usage: usages.results });
}

export async function handle(request: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (url.pathname === '/v1/daily') return request.method === 'POST' ? await submit(request, env, now) : json({ error: 'method not allowed' }, 405, { allow: 'POST' });
    for (const kind of ['catches', 'boats', 'traps'] as const) {
      if (url.pathname === `/badge/${kind}.json`) return request.method === 'GET' ? await badge(env, kind, now) : json({ error: 'method not allowed' }, 405, { allow: 'GET' });
    }
    if (url.pathname === '/v1/stats') return request.method === 'GET' ? await stats(env, url, now) : json({ error: 'method not allowed' }, 405, { allow: 'GET' });
    return json({ error: 'not found' }, 404);
  } catch {
    return json({ error: 'internal error' }, 500);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(prune(env.DB, controller.scheduledTime));
  },
};
