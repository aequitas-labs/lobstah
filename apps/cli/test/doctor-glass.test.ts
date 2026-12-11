import { describe, expect, it } from 'vitest';
import { lobstahVersion } from '@lobstah/core';
import { glassRow } from '../src/doctor.js';

describe('doctor glass row', () => {
  it('names the review decision commands on a host without the glass', () => {
    const row = glassRow(4949, undefined, false);
    expect(row.status).toBe('warn');
    expect(row.detail).toContain('service not installed');
    expect(row.detail).toContain('answer held review decisions with lobstah reviews decisions, then lobstah reviews answer');
  });

  it('leaves them out when the glass answers', () => {
    const row = glassRow(4949, { service: 'lobstah-glass', version: lobstahVersion(), pid: 1 }, true);
    expect(row).toEqual({ check: 'glass', status: 'ok', detail: `service installed; http://127.0.0.1:4949 answering (v${lobstahVersion()})` });
  });
});
