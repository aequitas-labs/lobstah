import * as fs from 'node:fs';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  latestRound, listReviews, lobstahHome, readReviewHealth, reviewSettings,
  sameGithubLogin, splitGitHubResponse,
} from '@lobstah/core';
import type { Config, ReviewItem, ReviewRound, ReviewSettings } from '@lobstah/core';
import { resolveViewerLoginWithGh } from '@lobstah/pick';
import type { DoctorRow } from './doctor.js';
import { serviceFile, servicePathEnv } from './service.js';

export interface ReviewProbeResult {
  ok: boolean;
  out: string;
}
export type ReviewProbe = (command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string) => ReviewProbeResult;

export const runReviewProbe: ReviewProbe = (command, args, env, cwd) => {
  const result = spawnSync(command, args, {
    env, cwd, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ok: !result.error && result.status === 0, out: result.stdout ?? '' };
};

function xmlValue(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function reviewServiceEnvironment(kind: 'daemon' | 'pick', tokenEnv?: string, run: ReviewProbe = runReviewProbe): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: os.homedir(), USER: os.userInfo().username, LOGNAME: os.userInfo().username };
  if (process.platform === 'darwin') {
    for (const name of ['PATH', 'TMPDIR', 'SSH_AUTH_SOCK', 'GH_TOKEN', 'GITHUB_TOKEN', ...(tokenEnv ? [tokenEnv] : [])]) {
      const result = run('launchctl', ['getenv', name], env);
      if (result.ok && result.out.trim()) env[name] = result.out.trim();
    }
  } else {
    const result = run('systemctl', ['--user', 'show-environment'], { ...env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR });
    if (result.ok) for (const line of result.out.split('\n')) {
      const pair = /^([A-Za-z_][A-Za-z_0-9]*)=(.*)$/.exec(line);
      if (pair) env[pair[1]!] = pair[2]!;
    }
  }
  env.PATH = servicePathEnv(process.execPath);
  env.LOBSTAH_HOME = lobstahHome();
  const file = serviceFile(kind);
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    if (process.platform === 'darwin') {
      const values = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] ?? '';
      for (const pair of values.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)) env[xmlValue(pair[1]!)] = xmlValue(pair[2]!);
    } else {
      for (const pair of text.matchAll(/^Environment=([A-Za-z_][A-Za-z_0-9]*)=(.*)$/gm)) env[pair[1]!] = pair[2]!;
    }
  }
  return env;
}

const VERDICT_GATES = [
  ['approve', 'autoPostApprove'], ['request_changes', 'autoPostRequestChanges'], ['comment', 'autoPostComment'],
] as const;

function gates(settings: Pick<ReviewSettings, 'autoPostApprove' | 'autoPostRequestChanges' | 'autoPostComment'> | ReviewRound): string {
  return VERDICT_GATES.map(([verdict, setting]) => `${verdict}=${settings[setting] ?? 'ask'}`).join(', ');
}

export function reviewGateRows(cfg: Config, items: ReviewItem[] = listReviews()): DoctorRow[] {
  const keys: Array<string | undefined> = [undefined, ...Object.keys(cfg.repos)];
  const rows: DoctorRow[] = keys.map(key => {
    const settings = reviewSettings(cfg.reviews, key);
    const automatic = settings.mode.startsWith('auto-');
    const ready = automatic && VERDICT_GATES.every(([, setting]) => settings[setting] === 'auto-post');
    return { check: `reviews policy ${key ?? 'default'}`, status: ready ? 'ok' : 'warn',
      detail: `${settings.mode}; ${gates(settings)}${ready ? '' : ` — set the intended mode and verdict permissions in ${key ? `[repos.${key}.reviews]` : '[reviews]'} for unattended posting`}` };
  });
  for (const item of items) {
    const round = latestRound(item);
    if (!round || !['requested', 'drafting', 'drafted', 'failed', 'stale'].includes(round.state)) continue;
    if (round.state === 'requested' && !round.dispatchedAt) continue;
    const selected = VERDICT_GATES.filter(([verdict]) => !round.verdict || round.verdict === verdict);
    const held = selected.some(([, setting]) => round[setting] !== 'auto-post');
    if (held) rows.push({ check: `reviews captured ${item.key}`, status: 'warn',
      detail: `round ${round.id}: ${gates(round)} — current policy does not change captured permissions; publish this round explicitly with lobstah reviews post ${item.key}, or request a new round after setting the intended policy` });
  }
  return rows;
}

interface TokenSection { tokenCommand?: unknown; tokenFile?: unknown; tokenEnv?: unknown }

function doctorReviewToken(section: TokenSection, env: NodeJS.ProcessEnv, run: ReviewProbe): string {
  let token: string;
  if (section.tokenCommand) {
    const result = run(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', [process.platform === 'win32' ? '/c' : '-c', String(section.tokenCommand)], env);
    if (!result.ok) throw new Error('token command failed');
    token = result.out.trim();
  } else if (section.tokenFile) {
    const file = String(section.tokenFile).replace(/^~(?=\/)/, env.HOME ?? os.homedir());
    token = fs.readFileSync(file, 'utf8').trim();
  } else if (section.tokenEnv) token = env[String(section.tokenEnv)]?.trim() ?? '';
  else {
    const result = run('gh', ['auth', 'token'], env);
    if (!result.ok) throw new Error('gh credential unavailable');
    token = result.out.trim();
  }
  if (!token || /[\r\n]/.test(token)) throw new Error('token must be a single nonempty line');
  return token;
}

export interface ReviewDoctorRepo { key: string; forgeRepo: string }
export interface ReviewPreflightOptions {
  run?: ReviewProbe;
  environment?: (kind: 'daemon' | 'pick', tokenEnv?: string) => NodeJS.ProcessEnv;
  items?: ReviewItem[];
  now?: number;
}

export function headlessReviewRows(cfg: Config, raw: Record<string, unknown>, repos: ReviewDoctorRepo[], opts: ReviewPreflightOptions = {}): DoctorRow[] {
  if (!cfg.reviews.enabled) return [];
  const run = opts.run ?? runReviewProbe;
  const environment = opts.environment ?? reviewServiceEnvironment;
  const rows = reviewGateRows(cfg, opts.items);
  const pickup = (raw.pickup as { github?: TokenSection & { identity?: string } } | undefined)?.github;
  const ownToken = cfg.reviews.tokenCommand || cfg.reviews.tokenFile || cfg.reviews.tokenEnv;
  const section: TokenSection = ownToken ? cfg.reviews : pickup ? { tokenEnv: 'GITHUB_TOKEN', ...pickup } : {};
  const source = ownToken ? '[reviews]' : pickup ? '[pickup.github]' : 'service gh login';
  const tokenEnv = typeof section.tokenEnv === 'string' ? section.tokenEnv : undefined;
  const pollerEnv = environment('pick', tokenEnv);
  let token: string | undefined;
  try {
    token = doctorReviewToken(section, pollerEnv, run);
    const author = resolveViewerLoginWithGh(token, 'reviews', accessToken => {
      const result = run('gh', ['api', 'graphql', '-f', 'query=query { viewer { login } }'], { ...pollerEnv, GH_TOKEN: accessToken, GH_HOST: 'github.com' });
      return { status: result.ok ? 0 : 1, stdout: result.out };
    });
    const configured = cfg.reviews.identity;
    const resolved = configured ?? pickup?.identity ?? author;
    rows.push({ check: 'reviews publishing identity', status: configured && sameGithubLogin(author, resolved) ? 'ok' : 'fail',
      detail: !configured ? `resolved ${resolved}; automatic posting requires reviews.identity — set reviews.identity to ${author}`
        : sameGithubLogin(author, configured) ? `${author}; credential from ${source}`
        : `configured ${configured}; publishing token belongs to ${author} — set reviews.identity to the intended posting account and use its credential in ${source}` });
  } catch {
    rows.push({ check: 'reviews publishing identity', status: 'fail', detail: `cannot authenticate the review credential under the pick service environment — repair ${source} tokenCommand, tokenFile, tokenEnv or gh login, then restart pick` });
    token = undefined;
  }
  if (!repos.length) rows.push({ check: 'reviews access', status: 'warn', detail: 'no configured GitHub checkout to check — add the review repositories with lobstah repos add' });
  for (const repo of repos) {
    if (token) {
      const result = run('gh', ['api', '--include', '--method', 'GET', `repos/${repo.forgeRepo}`], { ...pollerEnv, GH_TOKEN: token, GH_HOST: 'github.com' });
      const pulls = run('gh', ['api', '--method', 'GET', `repos/${repo.forgeRepo}/pulls?state=all&per_page=1`], { ...pollerEnv, GH_TOKEN: token, GH_HOST: 'github.com' });
      let readable = false;
      let writable = false;
      try {
        const response = splitGitHubResponse(result.out);
        const metadata = JSON.parse(response.body) as { private?: boolean; archived?: boolean };
        const scopes = response.headers['x-oauth-scopes']?.split(/,\s*/) ?? [];
        readable = result.ok && pulls.ok && !metadata.archived;
        writable = readable && (scopes.includes('repo') || metadata.private === false && scopes.includes('public_repo'));
      } catch {}
      rows.push({ check: `reviews credential ${repo.key}`, status: !readable ? 'fail' : writable ? 'ok' : 'warn',
        detail: !readable ? `${repo.forgeRepo}: review credential cannot read PRs in an active repository — refresh ${source} credentials and grant repository access`
          : writable ? `${repo.forgeRepo}: review credential has a review write scope`
          : `${repo.forgeRepo}: read access works; review write permission is unverified — grant Pull requests: write to the review credential in ${source}; fine-grained and App tokens do not expose their granted scopes here` });
    }
    const config = cfg.repos[repo.key]!;
    const workerEnv = { ...environment('daemon'), ...config.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never' };
    const github = run('gh', ['api', '--method', 'GET', `repos/${repo.forgeRepo}/pulls?state=all&per_page=1`], workerEnv, config.path);
    rows.push({ check: `reviews worker github ${repo.key}`, status: github.ok ? 'ok' : 'fail',
      detail: github.ok ? `${repo.forgeRepo}: worker gh can read PRs under the daemon service environment`
        : `${repo.forgeRepo}: worker gh cannot read PRs — configure daemon gh credentials or repos.${repo.key}.env.GH_TOKEN; the poller's review token is not passed to workers` });
    const remote = config.origin ?? 'origin';
    const git = run('git', ['ls-remote', '--exit-code', remote, `refs/heads/${config.trunk}`], workerEnv, config.path);
    rows.push({ check: `reviews worker git ${repo.key}`, status: git.ok ? 'ok' : 'fail',
      detail: git.ok ? `${repo.forgeRepo}: worker Git can read ${config.trunk} under the daemon service environment`
        : `${repo.forgeRepo}: worker Git cannot read ${config.trunk} — configure Git credentials or SSH access for the daemon service and verify repos.${repo.key}.origin and trunk` });
  }
  const health = readReviewHealth();
  const pollSecs = Number((raw.pickup as { pollSecs?: number } | undefined)?.pollSecs ?? 45);
  const freshSearch = !!health.lastSearchAt && (opts.now ?? Date.now()) - Date.parse(health.lastSearchAt) < Math.max(90_000, pollSecs * 3_000);
  rows.push({ check: 'reviews activity', status: freshSearch ? 'ok' : 'warn',
    detail: `last successful search: ${health.lastSearchAt ?? 'never recorded'}; last successful post: ${health.lastPostAt ?? 'never recorded'}${freshSearch ? '' : ' — no recent successful search; restart pick after repairing review credentials and check its logs'}` });
  return rows;
}
