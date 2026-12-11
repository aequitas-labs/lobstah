import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout } from '@lobstah/core';
import { runDoctor } from '../src/doctor.js';
import { headlessReviewRows } from '../src/doctor-reviews.js';
import { probeGlass } from '../src/glass-lifecycle.js';
import { removeTempDir } from '../../../test/temp-dir.js';

vi.mock('../src/doctor-reviews.js', () => ({ headlessReviewRows: vi.fn() }));
vi.mock('../src/glass-lifecycle.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/glass-lifecycle.js')>(), probeGlass: vi.fn() }));
vi.mock('../src/service.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/service.js')>(), serviceFile: () => '/missing-service-file' }));
vi.mock('@lobstah/pick', async importOriginal => ({
  ...await importOriginal<typeof import('@lobstah/pick')>(),
  loadPickupConfig: () => ({ github: [], reviews: { identity: 'reviewer' } }),
  pickupPlan: () => [],
}));
vi.mock('../src/reviews-setup.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/reviews-setup.js')>(), pickRunning: () => true }));

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-doctor-headless-'));
  vi.stubEnv('LOBSTAH_HOME', home);
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\n');
  vi.mocked(probeGlass).mockResolvedValue(undefined);
  vi.mocked(headlessReviewRows).mockReturnValue([{ check: 'reviews publishing identity', status: 'fail', detail: 'repair review credentials' }]);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  removeTempDir(home);
});

it('audit 11: a fresh heartbeat cannot make the reviews summary OK when preflight fails', async () => {
  const rows = await runDoctor();
  expect(headlessReviewRows).toHaveBeenCalledOnce();
  expect(rows.find(row => row.check === 'reviews')).toMatchObject({ status: 'fail', detail: expect.stringContaining('headless preflight needs attention') });
});

it('audit 2: keeps an unattended permission warning in the reviews summary', async () => {
  vi.mocked(headlessReviewRows).mockReturnValue([{ check: 'reviews policy web', status: 'warn', detail: 'approve=ask' }]);
  expect((await runDoctor()).find(row => row.check === 'reviews')!.status).toBe('warn');
});

it('runs the headless preflight only when reviews are enabled and glass is absent', async () => {
  vi.mocked(probeGlass).mockResolvedValue({ version: '0.8.26' } as Awaited<ReturnType<typeof probeGlass>>);
  await runDoctor();
  expect(headlessReviewRows).not.toHaveBeenCalled();
  vi.mocked(probeGlass).mockResolvedValue(undefined);
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = false\n');
  await runDoctor();
  expect(headlessReviewRows).not.toHaveBeenCalled();
});


it('audit 10: reports an unreadable service environment with a fix instead of aborting doctor', async () => {
  vi.mocked(headlessReviewRows).mockImplementationOnce(() => { throw new Error('private service details'); });
  const rows = await runDoctor();
  expect(rows.find(row => row.check === 'reviews')!.status).toBe('fail');
  expect(rows.find(row => row.check === 'reviews preflight')!.detail).toContain('check pick and daemon service definitions');
  expect(JSON.stringify(rows)).not.toContain('private service details');
});
