import { expect, it } from 'vitest';
import { FREE_TIER_DAY, RowMeter, callLabel } from '../src/row-meter.js';
import type { DayRows } from '../src/row-meter.js';

const DAY = Date.parse('2026-12-03T12:00:00.000Z');
const NEXT_DAY = Date.parse('2026-12-04T00:00:01.000Z');

function meter(saved?: DayRows) {
  const lines: Array<Record<string, unknown>> = [];
  const store = { saved, load: () => store.saved, save: (day: DayRows) => { store.saved = structuredClone(day); } };
  const rows = new RowMeter(store, (line) => lines.push(line), DAY);
  const sql = { exec: (read: number, written: number) => ({ rowsRead: read, rowsWritten: written }) } as unknown as SqlStorage & { exec: (read: number, written: number) => unknown };
  rows.watch(sql);
  return { rows, lines, store, run: (read: number, written = 0) => sql.exec(read, written) };
}

it('names calls by route, not by the ids in them', () => {
  expect(callLabel('POST', 'dispatches/0f3c1a2b-7d1e-4c5a-9b8e-2a6d4c1e9f00/report')).toBe('POST dispatches/*/report');
  expect(callLabel('GET', 'cards/answers')).toBe('GET cards/answers');
  expect(callLabel('POST', 'cards/answers/answer-12')).toBe('POST cards/answers/*');
});

it('tallies rows per call and logs the day once it ends', () => {
  const { rows, lines, store, run } = meter();
  rows.begin('GET cards/answers', DAY);
  run(30); run(7, 1);
  rows.begin('POST workers/renew', DAY);
  run(20, 4);
  rows.begin('GET cards/answers', DAY + 1000);
  run(3);
  expect(rows.today(DAY + 2000)).toMatchObject({ day: '2026-12-03', read: 60, written: 5, calls: {
    'GET cards/answers': { calls: 2, read: 40, written: 1 }, 'POST workers/renew': { calls: 1, read: 20, written: 4 },
  } });
  expect(lines).toEqual([]);
  rows.begin('alarm', NEXT_DAY);
  expect(lines).toEqual([{ rows: 'day', day: '2026-12-03', read: 60, written: 5, busiest: [
    { call: 'GET cards/answers', calls: 2, read: 40, written: 1 }, { call: 'POST workers/renew', calls: 1, read: 20, written: 4 },
  ] }]);
  expect(store.saved).toMatchObject({ day: '2026-12-04', read: 0, written: 0, calls: {} });
});

it('picks up the saved day after a restart and warns once at half the free allowance', () => {
  const { rows, lines, run } = meter({ day: '2026-12-03', read: FREE_TIER_DAY.read / 2 - 10, written: 0, calls: {} });
  rows.begin('GET dispatches', DAY);
  run(10);
  rows.begin('GET dispatches', DAY);
  run(10);
  rows.begin('GET dispatches', DAY);
  expect(lines).toEqual([{ rows: 'half of the free daily allowance', day: '2026-12-03', read: FREE_TIER_DAY.read / 2, written: 0,
    busiest: [{ call: 'GET dispatches', calls: 1, read: 10, written: 0 }] }]);
});
