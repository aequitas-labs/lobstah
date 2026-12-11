import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claimNext, enqueue, ensureLayout, executorPath, latestRound, observeReviewRequest, readReview, reviewPickupFingerprint, roleMarker, writeReview } from '@lobstah/core';
import { publishReviewFleetHolds } from '../src/review-fleet-holds.js';
import type { FetchLike } from '../src/reviews-post.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const key = 'review:acme/web#7';
const now = Date.parse('2026-12-10T18:00:00Z');
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-review-fleet-holds-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, 'config.toml'), '[reviews]\nenabled = true\nmode = "auto-review"\n[repos.r]\npath = "/missing"\ntrunk = "main"\n');
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', repoKey: 'r', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'A review', author: 'author', headSha: 'a' },
    round: { id: 'round', requestedAt: new Date(0).toISOString(), requestedBy: 'author' } }, now);
});
afterEach(() => { removeTempDir(home); delete process.env.LOBSTAH_HOME; });

function healthyServices(): void {
  fs.writeFileSync(executorPath(), JSON.stringify({ heartbeat: new Date(now).toISOString() }));
  fs.writeFileSync(path.join(home, 'pick.json'), JSON.stringify({ heartbeat: new Date(now).toISOString(),
    reviews: { enabled: true, configFingerprint: reviewPickupFingerprint(), startedAt: new Date(now).toISOString(), lastIntakeAt: new Date(now).toISOString() } }));
}

describe('PR fleet hold visibility', () => {
  it('audit 23 publishes one named service hold, deduplicates it and clears it after recovery', async () => {
    let body: string | undefined;
    const writes: string[] = [];
    const f: FetchLike = async (url, init) => {
      if (url.endsWith('/graphql')) return Response.json({ data: { viewer: { login: 'reviewer' } } });
      if (init.method === 'GET') return Response.json(url.includes('/issues/comments/') ? { id: 17, body, user: { login: 'reviewer' } } : []);
      body = JSON.parse(init.body!).body;
      writes.push(body!);
      return Response.json({ id: 17, body, user: { login: 'reviewer' } });
    };
    await publishReviewFleetHolds('reviewer', () => 'secret', () => {}, { fetch: f, now });
    expect(writes).toHaveLength(1);
    expect(body).toContain('pick-unavailable');
    expect(body).toContain('daemon-unavailable');
    expect(body?.endsWith(roleMarker('reply', 'review-fleet=round'))).toBe(true);
    await publishReviewFleetHolds('reviewer', () => 'secret', () => {}, { fetch: f, now });
    expect(writes).toHaveLength(1);
    healthyServices();
    await publishReviewFleetHolds('reviewer', () => 'secret', () => {}, { fetch: f, now });
    expect(writes).toHaveLength(2);
    expect(body).toContain('The fleet hold has cleared.');
  });

  it('audit 19 recovers a lost hold receipt without creating another owner warning', async () => {
    healthyServices();
    const item = readReview(key)!;
    latestRound(item)!.wharf = { doc: 'other-owner', mine: false };
    writeReview(item);
    const methods: string[] = [];
    const f: FetchLike = async (url, init) => {
      methods.push(init.method);
      if (url.endsWith('/graphql')) return Response.json({ data: { viewer: { login: 'reviewer' } } });
      if (init.method === 'GET') return Response.json([{ id: 19, body: `Old hold\n\n${roleMarker('reply', 'review-fleet=round')}`, user: { login: 'reviewer' } }]);
      expect(init.body).toContain('wharf-owner-stale');
      return Response.json({ id: 19 });
    };
    await publishReviewFleetHolds('reviewer', () => 'secret', () => {}, { fetch: f, now });
    expect(methods).toEqual(['POST', 'GET', 'PATCH']);
  });

  it('audit 20 publishes queue pressure for the affected review', async () => {
    healthyServices();
    enqueue({ id: 'holder', repo: 'r', brief: 'unrelated' }, 'chore');
    claimNext('chore');
    enqueue({ id: 'job', repo: 'r', brief: 'review', queuedAt: new Date(0).toISOString() }, 'chore');
    const item = readReview(key)!;
    Object.assign(latestRound(item)!, { state: 'drafting', dispatch: 'job' });
    writeReview(item);
    const bodies: string[] = [];
    const f: FetchLike = async (url, init) => {
      if (url.endsWith('/graphql')) return Response.json({ data: { viewer: { login: 'reviewer' } } });
      if (init.method === 'GET') return Response.json([]);
      bodies.push(JSON.parse(init.body!).body);
      return Response.json({ id: 20 });
    };
    await publishReviewFleetHolds('reviewer', () => 'secret', () => {}, { fetch: f, now });
    expect(bodies[0]).toContain('chore-capacity-full');
    expect(bodies[0]).toContain('review-queue-aged');
  });

  it('audit 24 never publishes through a token for another identity', async () => {
    const calls: string[] = [];
    const f: FetchLike = async url => {
      calls.push(url);
      return Response.json({ data: { viewer: { login: 'other' } } });
    };
    const logs: string[] = [];
    await publishReviewFleetHolds('reviewer', () => 'secret', message => logs.push(message), { fetch: f, now });
    expect(calls).toEqual(['https://api.github.com/graphql']);
    expect(logs[0]).toContain('does not match');
  });
});
