import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureLayout, loadConfig, observeReviewRequest, readReview, readReviewHealth, recordReviewSuccess, writeReview } from '@lobstah/core';
import { headlessReviewRows, reviewGateRows, reviewServiceEnvironment, runReviewProbe } from '../src/doctor-reviews.js';
import type { ReviewProbe } from '../src/doctor-reviews.js';
import { removeTempDir } from '../../../test/temp-dir.js';

vi.mock('../src/service.js', async importOriginal => ({ ...await importOriginal<typeof import('../src/service.js')>(), serviceFile: () => '/missing-service-file' }));

let home: string;
const repo = { key: 'web', forgeRepo: 'acme/web' };
const secret = 'review-secret';
const environment = (kind: 'daemon' | 'pick') => ({ PATH: '/service/bin', ...(kind === 'pick' ? { REVIEW_TOKEN: secret } : {}) });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-doctor-reviews-'));
  vi.stubEnv('LOBSTAH_HOME', home);
  ensureLayout();
  configure();
});
afterEach(() => {
  vi.unstubAllEnvs();
  removeTempDir(home);
});

function configure(extra = '', identity = 'reviewer'): void {
  fs.writeFileSync(path.join(home, 'config.toml'), `[reviews]
enabled = true
mode = "auto-review"
${identity ? `identity = "${identity}"` : ''}
tokenEnv = "REVIEW_TOKEN"
${extra}
[repos.web]
path = "${home.replace(/\\/g, '/')}"
origin = "https://github.com/acme/web.git"
trunk = "main"
`);
}

function probes(login = 'reviewer', scopes = 'repo'): ReviewProbe {
  return (command, args, env) => {
    if (command === 'git') return { ok: true, out: 'sha refs/heads/main' };
    if (args.includes('graphql')) return { ok: true, out: JSON.stringify({ data: { viewer: { login } } }) };
    if (args.includes('--include')) return { ok: true, out: `HTTP/2.0 200 OK\nx-oauth-scopes: ${scopes}\n\n{"private":true}` };
    return { ok: true, out: '[]' };
  };
}

it('audit 2: lists all effective verdict gates without granting the defaults', () => {
  const rows = reviewGateRows(loadConfig());
  expect(rows).toHaveLength(2);
  expect(rows.every(row => row.status === 'warn')).toBe(true);
  expect(rows[1]!.detail).toContain('approve=ask, request_changes=ask, comment=ask');
  expect(loadConfig().reviews.autoPostApprove).toBe('ask');
});

it('audit 2: reports captured ask permissions after current policy permits automatic posting', () => {
  configure('autoPostApprove = "auto-post"\nautoPostRequestChanges = "auto-post"\nautoPostComment = "auto-post"');
  const key = 'review:acme/web#7';
  observeReviewRequest({ pr: { owner: 'acme', repo: 'web', number: 7, repoKey: 'web', url: 'https://github.com/acme/web/pull/7', title: 't', author: 'author', headSha: 'sha' },
    round: { id: 'round', requestedAt: '2026-12-10T12:00:00Z' } });
  const item = readReview(key)!;
  Object.assign(item.rounds[0]!, { state: 'drafted', verdict: 'approve', autoPostApprove: 'ask' });
  writeReview(item);
  const rows = reviewGateRows(loadConfig());
  expect(rows[0]!.status).toBe('ok');
  expect(rows.find(row => row.check === `reviews captured ${key}`)).toMatchObject({ status: 'warn', detail: expect.stringContaining('current policy does not change captured permissions') });
  expect(readReview(key)!.rounds[0]!.autoPostApprove).toBe('ask');
});

it('audit 9: rejects a publishing token for a different reviewer', () => {
  const rows = headlessReviewRows(loadConfig(), {}, [repo], { run: probes('other'), environment });
  expect(rows.find(row => row.check === 'reviews publishing identity')).toMatchObject({ status: 'fail', detail: expect.stringContaining('publishing token belongs to other') });
  expect(JSON.stringify(rows)).not.toContain(secret);
});

it('audit 9: names the explicit identity required by automatic posting even when intake can infer it', () => {
  configure('', '');
  const rows = headlessReviewRows(loadConfig(), {}, [repo], { run: probes(), environment });
  expect(rows.find(row => row.check === 'reviews publishing identity')).toMatchObject({ status: 'fail', detail: expect.stringContaining('set reviews.identity to reviewer') });
});

it('audit 10: probes worker gh and Git separately without lending the poller token', () => {
  const checkout = loadConfig().repos.web!.path;
  const run = vi.fn<ReviewProbe>((command, args, env, cwd) => {
    if (env.GH_TOKEN === secret) return probes()(command, args, env, cwd);
    expect(env.PATH).toBe('/service/bin');
    expect(env.GH_TOKEN).toBeUndefined();
    expect(cwd).toBe(checkout);
    return { ok: false, out: '' };
  });
  const rows = headlessReviewRows(loadConfig(), {}, [repo], { run, environment });
  expect(rows.find(row => row.check === 'reviews publishing identity')!.status).toBe('ok');
  expect(rows.filter(row => row.check.startsWith('reviews worker')).map(row => row.status)).toEqual(['fail', 'fail']);
  expect(run).toHaveBeenCalledWith('git', ['ls-remote', '--exit-code', 'https://github.com/acme/web.git', 'refs/heads/main'], expect.objectContaining({ GIT_TERMINAL_PROMPT: '0' }), checkout);
});

it('audit 10: preserves repo worker credential overrides', () => {
  fs.appendFileSync(path.join(home, 'config.toml'), '\n[repos.web.env]\nGH_TOKEN = "worker-secret"\n');
  const calls: NodeJS.ProcessEnv[] = [];
  const run: ReviewProbe = (command, args, env, cwd) => { calls.push(env); return probes()(command, args, env, cwd); };
  headlessReviewRows(loadConfig(), {}, [repo], { run, environment });
  expect(calls.slice(-2).every(env => env.GH_TOKEN === 'worker-secret')).toBe(true);
});

it('audit 10: service environment does not inherit shell-only GitHub credentials', () => {
  vi.stubEnv('GH_TOKEN', 'shell-secret');
  const run = vi.fn<ReviewProbe>(() => ({ ok: false, out: '' }));
  const env = reviewServiceEnvironment('daemon', undefined, run);
  expect(env.GH_TOKEN).not.toBe('shell-secret');
});

it('audit 11: validates the actual review token rather than a working pickup credential', () => {
  const run: ReviewProbe = (command, args, env, cwd) => env.GH_TOKEN === secret ? { ok: false, out: secret } : probes()(command, args, env, cwd);
  const rows = headlessReviewRows(loadConfig(), { pickup: { github: { tokenEnv: 'PICKUP_TOKEN' } } }, [repo], { run, environment });
  expect(rows.find(row => row.check === 'reviews publishing identity')!.status).toBe('fail');
  expect(JSON.stringify(rows)).not.toContain(secret);
});

it('audit 11: a successful read does not prove write capability for fine-grained or App credentials', () => {
  const rows = headlessReviewRows(loadConfig(), {}, [repo], { run: probes('reviewer', ''), environment });
  expect(rows.find(row => row.check === 'reviews credential web')).toMatchObject({ status: 'warn', detail: expect.stringContaining('Pull requests: write') });
});

it('audit 11: shows successful search and post times independently of the heartbeat', () => {
  recordReviewSuccess('search', Date.parse('2026-12-10T10:00:00Z'));
  recordReviewSuccess('post', Date.parse('2026-12-10T11:00:00Z'));
  expect(readReviewHealth()).toEqual({ lastSearchAt: '2026-12-10T10:00:00.000Z', lastPostAt: '2026-12-10T11:00:00.000Z' });
  const rows = headlessReviewRows(loadConfig(), {}, [repo], { run: probes(), environment });
  expect(rows.find(row => row.check === 'reviews activity')!.detail).toContain('last successful search: 2026-12-10T10:00:00.000Z; last successful post: 2026-12-10T11:00:00.000Z');
});

it('audit 11: captures probe output without returning credential errors', () => {
  expect(runReviewProbe(process.execPath, ['-e', 'process.stderr.write("secret"); process.exit(1)'], {})).toEqual({ ok: false, out: '' });
});


it('audit 10: uses the service manager credential instead of the caller credential', () => {
  vi.stubEnv('REVIEW_TOKEN', 'shell-only');
  const run: ReviewProbe = (command, args) => command === 'launchctl'
    ? { ok: true, out: args[1] === 'REVIEW_TOKEN' ? 'service-token' : '' }
    : { ok: true, out: 'REVIEW_TOKEN=service-token\n' };
  expect(reviewServiceEnvironment('pick', 'REVIEW_TOKEN', run).REVIEW_TOKEN).toBe('service-token');
});


it('audit 11: checks the publishing GitHub host and rejects credentials without PR read access', () => {
  const run: ReviewProbe = (command, args, env, cwd) => {
    if (env.GH_TOKEN === secret) {
      expect(env.GH_HOST).toBe('github.com');
      if (args.some(arg => arg.includes('/pulls?'))) return { ok: false, out: '' };
    }
    return probes()(command, args, env, cwd);
  };
  const rows = headlessReviewRows(loadConfig(), {}, [repo], { run, environment: kind => ({ ...environment(kind), GH_HOST: 'other.example' }) });
  expect(rows.find(row => row.check === 'reviews credential web')).toMatchObject({ status: 'fail', detail: expect.stringContaining('cannot read PRs') });
});
