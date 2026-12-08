import { describe, expect, it } from 'vitest';
import { removedHeavySlotsRow } from '../src/doctor.js';

const file = '/tmp/lobstah/config.toml';

describe('removed heavy settings', () => {
  it('asks once to delete global and per-repo slot settings', () => {
    const row = removedHeavySlotsRow({ heavy: { slots: 3, repos: { web: { slots: 1 }, api: { slots: 'auto' } } } }, file);
    expect(row).toEqual({
      check: 'heavy config', status: 'warn',
      detail: `Delete [heavy].slots, [heavy.repos.web].slots, [heavy.repos.api].slots from ${file}.`,
    });
    expect(row!.detail.split('\n')).toHaveLength(1);
  });

  it('detects a per-repo setting without a global slot setting', () => {
    expect(removedHeavySlotsRow({ heavy: { repos: { web: { slots: 0 } } } }, file)?.detail)
      .toBe(`Delete [heavy.repos.web].slots from ${file}.`);
  });

  it('leaves CPU, running-cap and worker settings alone', () => {
    expect(removedHeavySlotsRow({ heavy: { cpuBusyPercent: 70, maxRunning: 8, workers: 4 } }, file)).toBeUndefined();
    expect(removedHeavySlotsRow({}, file)).toBeUndefined();
    expect(removedHeavySlotsRow({ heavy: false }, file)).toBeUndefined();
  });
});
