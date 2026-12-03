import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, atomicRenameSync, laneDirs, lobstahHome, readDirIfPresent } from './paths.js';
import { withDirLock } from './dir-lock.js';
import type { Lane } from './types.js';
import type { Evidence } from './types.js';
import { sanitizeWorker, workerProfile } from './worker-profile.js';
import type { WorkerProfile } from './worker-profile.js';
import { readTrap } from './soak.js';
import { readCatchContext } from './catch-context.js';

export type WorkerCatches = WorkerProfile & { today: number };

export interface StatsStore {
  version: 1;
  totalCatches: number;
  perTrap: Record<string, number>;
  day: string;
  catchesToday: number;
  utc?: { date: string; catches: number; perTrap: Record<string, number>; trapWorkers?: Record<string, WorkerProfile>; byWorker?: WorkerCatches[];
    usage?: { withHelm: number; withoutHelm: number; onLocal: number; onWharf: number } };
  counted: string[];
  daily: Record<string, number>;
}

export const DAILY_RETENTION_DAYS = 400;

export interface TrapCatches {
  name: string;
  catches: number;
}

export interface Stats {
  catchesToday: number;
  totalCatches: number;
  perTrap: TrapCatches[];
}

export interface CatchRef {
  id: string;
  lane: Lane;
}

export function statsPath(): string {
  return path.join(lobstahHome(), 'stats.json');
}

export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return localDay(new Date(y, m - 1, d - days));
}

export function localDay(at: number | string | Date = Date.now()): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface CatchFacts {
  done: boolean;
  at?: string;
  trap?: string;
  worker?: WorkerProfile;
  helm?: boolean | null;
  location?: 'local' | 'wharf';
}

function readCatchFacts(stateDir: string, id: string): CatchFacts {
  let last: { verb?: unknown; at?: unknown } | undefined;
  try {
    for (const line of fs.readFileSync(path.join(stateDir, `${id}.status`), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        last = JSON.parse(line) as typeof last;
      } catch {
      }
    }
  } catch {
    return { done: false };
  }
  if (last?.verb !== 'done') return { done: false };
  let trap: string | undefined;
  let worker = workerProfile();
  try {
    const evidence = JSON.parse(fs.readFileSync(path.join(stateDir, `${id}.evidence`), 'utf8')) as Evidence;
    const to = evidence.deliveredTo;
    if (typeof to === 'string' && to.startsWith('wt:')) trap = to;
    const reg = trap ? readTrap(trap.slice('wt:'.length)) : undefined;
    worker = sanitizeWorker(reg ?? evidence.worker ?? workerProfile({ harness: evidence.harness }));
  } catch {
  }
  const context = readCatchContext(stateDir, id);
  return { done: true, worker, helm: context.helm, location: context.location, ...(typeof last.at === 'string' ? { at: last.at } : {}), ...(trap ? { trap } : {}) };
}

function emptyStore(now: number): StatsStore {
  return {
    version: 1, totalCatches: 0, perTrap: {}, day: localDay(now), catchesToday: 0, counted: [], daily: {},
    utc: { date: new Date(now).toISOString().slice(0, 10), catches: 0, perTrap: {}, trapWorkers: {}, byWorker: [] },
  };
}

function catchDay(facts: CatchFacts, now: number): string {
  return facts.at && Number.isFinite(Date.parse(facts.at)) ? localDay(facts.at) : localDay(now);
}

function addDaily(store: StatsStore, day: string, now: number): void {
  if (day < shiftDay(localDay(now), DAILY_RETENTION_DAYS - 1)) return;
  store.daily[day] = (store.daily[day] ?? 0) + 1;
}

function pruneDaily(store: StatsStore, now: number): void {
  const oldest = shiftDay(localDay(now), DAILY_RETENTION_DAYS - 1);
  for (const day of Object.keys(store.daily)) if (day < oldest) delete store.daily[day];
}

function add(store: StatsStore, facts: CatchFacts, now: number): void {
  store.totalCatches++;
  if (facts.trap) store.perTrap[facts.trap] = (store.perTrap[facts.trap] ?? 0) + 1;
  const today = localDay(now);
  if (store.day !== today) {
    store.day = today;
    store.catchesToday = 0;
  }
  const day = catchDay(facts, now);
  if (day === today) store.catchesToday++;
  addDaily(store, day, now);
  pruneDaily(store, now);
  const at = facts.at && Number.isFinite(Date.parse(facts.at)) ? facts.at : undefined;
  const utcDay = new Date(now).toISOString().slice(0, 10);
  if (store.utc?.date !== utcDay) store.utc = { date: utcDay, catches: 0, perTrap: {}, trapWorkers: {}, byWorker: [] };
  if ((at ? new Date(at).toISOString().slice(0, 10) : utcDay) === utcDay) {
    store.utc.catches++;
    const usage = store.utc.usage ??= { withHelm: 0, withoutHelm: 0, onLocal: 0, onWharf: 0 };
    if (facts.helm === true) usage.withHelm++;
    if (facts.helm === false) usage.withoutHelm++;
    if (facts.location === 'local') usage.onLocal++;
    if (facts.location === 'wharf') usage.onWharf++;
    const worker = sanitizeWorker(facts.worker);
    if (facts.trap) {
      store.utc.perTrap[facts.trap] = (store.utc.perTrap[facts.trap] ?? 0) + 1;
      (store.utc.trapWorkers ??= {})[facts.trap] = worker;
    } else {
      const rows = store.utc.byWorker ??= [];
      const key = JSON.stringify(worker);
      const row = rows.find((r) => JSON.stringify(sanitizeWorker(r)) === key);
      if (row) row.today++;
      else rows.push({ ...worker, today: 1 });
    }
  }
}

function backfillSources(): Array<{ dir: string; live: boolean }> {
  const live = (['work', 'chore'] as const).map((lane) => ({ dir: laneDirs(lane).state, live: true }));
  const backups = readDirIfPresent(lobstahHome())
    .filter((name) => name.startsWith('state-backup-'))
    .sort()
    .map((name) => ({ dir: path.join(lobstahHome(), name), live: false }))
    .filter((s) => fs.statSync(s.dir).isDirectory());
  return [...live, ...backups];
}

export function backfillStats(now = Date.now(), alreadyCounted?: ReadonlySet<string>): StatsStore {
  const store = emptyStore(now);
  const seen = new Set<string>();
  for (const { dir, live } of backfillSources()) {
    for (const file of readDirIfPresent(dir).sort()) {
      if (!file.endsWith('.status')) continue;
      const id = file.slice(0, -'.status'.length);
      if (seen.has(id)) continue;
      seen.add(id);
      if (live && alreadyCounted && !alreadyCounted.has(id)) continue;
      const facts = readCatchFacts(dir, id);
      if (!facts.done) continue;
      add(store, facts, now);
      if (live) store.counted.push(id);
    }
  }
  return store;
}

export function backfillDaily(store: StatsStore, now = Date.now()): StatsStore {
  const daily: Record<string, number> = {};
  const counted = new Set(store.counted);
  const seen = new Set<string>();
  const into = { ...store, daily };
  for (const { dir, live } of backfillSources()) {
    for (const file of readDirIfPresent(dir).sort()) {
      if (!file.endsWith('.status')) continue;
      const id = file.slice(0, -'.status'.length);
      if (seen.has(id)) continue;
      seen.add(id);
      if (live && !counted.has(id)) continue;
      const facts = readCatchFacts(dir, id);
      if (facts.done) addDaily(into, catchDay(facts, now), now);
    }
  }
  pruneDaily(into, now);
  return into;
}

const isDaily = (v: unknown): v is Record<string, number> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((n) => typeof n === 'number');

function parseStore(text: string): (Omit<StatsStore, 'daily'> & { daily?: Record<string, number> }) | undefined {
  try {
    const s = JSON.parse(text) as Partial<StatsStore>;
    if (s.version !== 1 || typeof s.totalCatches !== 'number' || typeof s.catchesToday !== 'number' || typeof s.day !== 'string') return undefined;
    return {
      version: 1,
      totalCatches: s.totalCatches,
      perTrap: s.perTrap ?? {},
      day: s.day,
      catchesToday: s.catchesToday,
      counted: s.counted ?? [],
      ...(isDaily(s.daily) ? { daily: s.daily } : {}),
      ...(s.utc ? { utc: s.utc } : {}),
    };
  } catch {
    return undefined;
  }
}

const complete = (s: ReturnType<typeof parseStore>): s is StatsStore => !!s && s.daily !== undefined;

function writeStore(store: StatsStore): void {
  const file = statsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(store));
  atomicRenameSync(tmp, file);
}

function withStatsLock<T>(action: () => T): T {
  fs.mkdirSync(lobstahHome(), { recursive: true });
  return withDirLock(`${statsPath()}.lock`, action, {
    staleMs: 120_000,
    waitMs: 10_000,
    busy: () => new Error('stats store locked'),
  });
}

function loadOrBackfill(now: number): StatsStore {
  let text: string | undefined;
  try {
    text = fs.readFileSync(statsPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const saved = text === undefined ? undefined : parseStore(text);
  if (complete(saved) && saved.utc?.trapWorkers !== undefined && saved.utc.byWorker !== undefined) return saved;
  if (saved) {
    const store = complete(saved) ? saved : backfillDaily({ ...saved, daily: {} }, now);
    if (!store.utc) {
      store.utc = backfillStats(now, new Set(store.counted)).utc!;
    }
    if (store.utc.trapWorkers === undefined || store.utc.byWorker === undefined) {
      const history = backfillStats(now, new Set(store.counted)).utc;
      if (history?.date === store.utc.date) {
        store.utc.trapWorkers ??= history.trapWorkers ?? {};
        store.utc.byWorker ??= history.byWorker ?? [];
      } else {
        store.utc.trapWorkers ??= {};
        store.utc.byWorker ??= [];
      }
    }
    writeStore(store);
    return store;
  }
  if (text !== undefined) fs.renameSync(statsPath(), `${statsPath()}.unreadable-${now}`);
  const store = backfillStats(now);
  writeStore(store);
  return store;
}

export function readStatsStore(now = Date.now()): StatsStore {
  try {
    const saved = parseStore(fs.readFileSync(statsPath(), 'utf8'));
    if (complete(saved) && saved.utc?.trapWorkers !== undefined && saved.utc.byWorker !== undefined) return saved;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return withStatsLock(() => loadOrBackfill(now));
}

export function recordCatch(id: string, lane: Lane, now = Date.now()): void {
  withStatsLock(() => {
    const store = loadOrBackfill(now);
    if (store.counted.includes(id)) return;
    const facts = readCatchFacts(laneDirs(lane).state, id);
    if (!facts.done) return;
    add(store, facts, now);
    store.counted.push(id);
    writeStore(store);
  });
}

export function recordWharfCatch(receipt: string, helm: boolean | null, at: string, now = Date.now()): void {
  withStatsLock(() => {
    const store = loadOrBackfill(now), key = `wharf:${receipt}`;
    if (store.counted.includes(key)) return;
    add(store, { done: true, at, location: 'wharf', helm }, now);
    store.counted.push(key);
    writeStore(store);
  });
}

export function foldCatches(refs: readonly CatchRef[], now = Date.now()): void {
  if (refs.length === 0) return;
  withStatsLock(() => {
    const store = loadOrBackfill(now);
    const counted = new Set(store.counted);
    for (const { id, lane } of refs) {
      if (counted.delete(id)) continue;
      const facts = readCatchFacts(laneDirs(lane).state, id);
      if (facts.done) add(store, facts, now);
    }
    store.counted = [...counted];
    writeStore(store);
  });
}

export function statsView(store: StatsStore, names: ReadonlyMap<string, string>, now = Date.now()): Stats {
  const perTrap = new Map<string, number>();
  for (const [address, n] of Object.entries(store.perTrap)) {
    const name = names.get(address) ?? address;
    perTrap.set(name, (perTrap.get(name) ?? 0) + n);
  }
  return {
    catchesToday: store.day === localDay(now) ? store.catchesToday : 0,
    totalCatches: store.totalCatches,
    perTrap: [...perTrap].map(([name, catches]) => ({ name, catches })).sort((a, b) => b.catches - a.catches || a.name.localeCompare(b.name)),
  };
}

export interface StatsDay {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface StatsPage {
  today: string;
  catchesToday: number;
  catchesThisWeek: number;
  totalCatches: number;
  weeks: StatsDay[][];
  months: Array<{ week: number; label: string }>;
  max: number;
  perTrap: TrapCatches[];
  undated: number;
  historyFrom: string | null;
}

export const HEATMAP_WEEKS = 53;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const weekday = (day: string): number => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getDay();
};

export function heatLevel(count: number, max: number): StatsDay['level'] {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((count / max) * 4))) as StatsDay['level'];
}

export function statsPage(store: StatsStore, names: ReadonlyMap<string, string>, now = Date.now()): StatsPage {
  const view = statsView(store, names, now);
  const today = localDay(now);
  const count = (day: string) => store.daily[day] ?? 0;
  const start = shiftDay(today, weekday(today) + (HEATMAP_WEEKS - 1) * 7);
  const dates: string[][] = [];
  for (let w = 0; w < HEATMAP_WEEKS; w++) {
    const week: string[] = [];
    for (let d = 0; d < 7; d++) {
      const date = shiftDay(start, -(w * 7 + d));
      if (date > today) break;
      week.push(date);
    }
    dates.push(week);
  }
  const max = Math.max(0, ...dates.flat().map(count));
  const weeks = dates.map((week) => week.map((date) => ({ date, count: count(date), level: heatLevel(count(date), max) })));
  const months: StatsPage['months'] = [];
  dates.forEach((week, w) => {
    const month = Number(week[0]!.slice(5, 7)) - 1;
    if (w === 0 || month !== Number(dates[w - 1]![0]!.slice(5, 7)) - 1) months.push({ week: w, label: MONTHS[month]! });
  });
  if (months.length > 1 && months[1]!.week - months[0]!.week < 3) months.shift();
  const recorded = Object.keys(store.daily).filter((d) => store.daily[d]! > 0 && d <= today);
  const dated = Object.values(store.daily).reduce((a, n) => a + n, 0);
  return {
    today,
    catchesToday: view.catchesToday,
    catchesThisWeek: weeks[weeks.length - 1]!.reduce((a, d) => a + d.count, 0),
    totalCatches: view.totalCatches,
    weeks,
    months,
    max,
    perTrap: view.perTrap,
    undated: Math.max(0, store.totalCatches - dated),
    historyFrom: recorded.length ? recorded.sort()[0]! : null,
  };
}
