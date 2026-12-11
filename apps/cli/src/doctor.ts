import { inspectRepoCaches } from './repo-caches.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'smol-toml';
import {
  classifyGhError,
  memoryPressure,
  systemProbeFailures,
  reviewFleetServiceCauses,
  reviewFleetCauses,
  reviewFleetCauseText,
  listReviews,
  configPath,
  executorPath,
  firstMeaningfulLine,
  formatGB,
  GB,
  loadConfig,
  listTraps,
  trapLabel,
  lobstahHome,
  lobstahVersion,
  onPath,
  packagePresent,
  readHold,
  statfsFreeBytes,
  slotUsage,
  worktreesDir,
  readKeptWorktrees,
  reviewSettings,
  reviewMechanicsDiagnostics,
  reviewHookDiagnostics,
  reviewStorageProblems,
  mirrorFreshness,
  readMirrorStatus,
  wharfCredential,
} from '@lobstah/core';
import type { Config, FreeBytesReader, RepoConfig } from '@lobstah/core';
import { githubRepoFromOrigin, loadPickupConfig, pickupPlan, resolveViewerLoginWithGh } from '@lobstah/pick';
import type { GhViewerQuery } from '@lobstah/pick';
import { codexTrapHooksRow } from './codex-startup.js';
import { pickRunning, pickStuckOperation } from './reviews-setup.js';
import { reviewIntakeDoctorRow } from './review-intake-doctor.js';

export function pickCycleHealth(now: number = Date.now()): string {
  const stuck = pickStuckOperation(now);
  if (stuck) return `stuck in ${stuck}; restart it with lobstah pick restart`;
  return pickRunning(now) ? 'running' : 'not running — lobstah setup reviews';
}
import { keptWorktreeSummary, planPressureCull } from './cull.js';
import { mirrorScope } from './wharf-mirror.js';
import { parkedSummary } from './parked-view.js';
import { installedClaudePlugin, installedCodexPlugin, isDevBuild, pluginDrift, versionGap } from './plugin-version.js';
import { lobstahCodexMarketplace } from './codex-plugin-install.js';
import { readAutomaticUpgradeState, type AutomaticUpgradeState } from './automatic-upgrade.js';
import { glassPort, glassUrl, probeGlass } from './glass-lifecycle.js';
import type { GlassInfo } from './glass-lifecycle.js';
import { serviceFile } from './service.js';
import { liveRepairer, repairChores, waitingRepairs } from './pr-repair.js';
import { petRow } from './pet.js';
import { headlessReviewRows } from './doctor-reviews.js';
import { listCodexHooks } from './codex-hook-list.js';
import { claudeHooks, codexHooks, hookRow, listenerRow } from './hook-readiness.js';
import { turnWaitsRow } from './turn-doctor.js';
import { permissionsRow } from './permissions.js';
import { codexPermissionsRow } from './codex-permissions.js';

export interface DoctorRow {
  check: string;
  status: 'ok' | 'warn' | 'fail' | 'skip';
  detail: string;
}

export function automaticUpgradeRow(state: AutomaticUpgradeState = readAutomaticUpgradeState()): DoctorRow | undefined {
  return state.failure ? { check: 'automatic upgrade', status: 'warn', detail: `${state.failure} Run \`lobstah upgrade\` to retry now.` } : undefined;
}

export function systemProbeRows(): DoctorRow[] {
  return systemProbeFailures().map(failure => ({
    check: failure.probe === 'heavy-memory' ? 'memory probe' : failure.probe === 'worktree-processes' ? 'worktree cleanup probe' : 'cache cleanup probe',
    status: 'warn',
    detail: `Probe failed: ${failure.reason}`,
  }));
}

export function removedHeavySlotsRow(config: Record<string, unknown>, file: string): DoctorRow | undefined {
  const heavy = config.heavy;
  if (!heavy || typeof heavy !== 'object' || Array.isArray(heavy)) return undefined;
  const removed = Object.hasOwn(heavy, 'slots') ? ['[heavy].slots'] : [];
  const repos = (heavy as Record<string, unknown>).repos;
  if (repos && typeof repos === 'object' && !Array.isArray(repos)) {
    for (const [name, repo] of Object.entries(repos)) {
      if (repo && typeof repo === 'object' && Object.hasOwn(repo, 'slots')) removed.push(`[heavy.repos.${name}].slots`);
    }
  }
  return removed.length ? { check: 'heavy config', status: 'warn', detail: `Delete ${removed.join(', ')} from ${file}.` } : undefined;
}

const HEARTBEAT_STALE_MS = 90_000;

function git(repoPath: string, ...args: string[]): { ok: boolean; out: string } {
  const res = spawnSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' });
  return { ok: res.status === 0, out: (res.stdout ?? '').trim() || (res.stderr ?? '').trim() };
}

export function pluginRows(cliVersion: string, opts: { env?: NodeJS.ProcessEnv; home?: string } = {}): DoctorRow[] {
  const rows: DoctorRow[] = [];
  const devCli = isDevBuild(cliVersion);
  for (const [harness, find] of [
    ['claude', installedClaudePlugin],
    ['codex', installedCodexPlugin],
  ] as const) {
    const check = `plugin ${harness}`;
    const p = find(opts);
    if (harness === 'codex') {
      const marketplace = lobstahCodexMarketplace(opts);
      if (marketplace?.source_type === 'git') rows.push(
        /^(?:plugin-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(marketplace.ref ?? '')
          ? { check: 'Codex marketplace', status: 'ok', detail: `pinned to ${marketplace.ref}` }
          : { check: 'Codex marketplace', status: 'warn', detail: `not pinned to a release (${marketplace.ref ?? 'default branch'}). Run \`lobstah upgrade --codex-plugin\`.` },
      );
    }
    if (!p) {
      rows.push({ check, status: 'skip', detail: 'not installed' });
      continue;
    }
    if (devCli) {
      rows.push({
        check,
        status: 'skip',
        detail: `v${p.version} installed; this CLI is a dev build (v${cliVersion}) — nothing to compare`,
      });
      continue;
    }
    const drift = pluginDrift(p.version, cliVersion);
    const gap = versionGap(p.version, cliVersion);
    rows.push(
      drift === 'match'
        ? { check, status: 'ok', detail: `v${p.version} matches CLI v${cliVersion} (${p.root})` }
        : {
            check,
            status: 'warn',
            detail: `plugin v${p.version} is ${gap ? `a ${gap} version ` : ''}${drift === 'ahead' ? 'ahead of' : drift} CLI v${cliVersion} — run \`lobstah upgrade\` (${p.root})`,
          },
    );
  }
  return rows;
}

export type GhApi = (apiPath: string, token?: string) => { ok: true; out: string } | { ok: false; err: string };

export const ghApi: GhApi = (apiPath, token) => {
  const res = spawnSync('gh', ['api', '--method', 'GET', apiPath], { encoding: 'utf8', timeout: 30_000,
    ...(token ? { env: { ...process.env, GH_TOKEN: token } } : {}),
  });
  const redact = (text: string): string => token ? text.split(token).join('[redacted]') : text;
  if (res.error) return { ok: false, err: redact(`gh: ${res.error.message}`) };
  if (res.status !== 0) return { ok: false, err: redact(firstMeaningfulLine(res.stderr, res.stdout) ?? `gh exited ${res.status}`) };
  return { ok: true, out: res.stdout };
};

export type ViewerLogin = () => string;

export function githubRows(
  repos: Array<{ key: string; forgeRepo: string; trunk: string }>,
  api: GhApi = ghApi,
  hasGh = onPath('gh'),
  authRemedy?: string,
  viewerLogin: ViewerLogin = () => resolveViewerLoginWithGh(undefined, 'local gh'),
): DoctorRow[] {
  if (repos.length === 0) return [{ check: 'github', status: 'skip', detail: 'no configured repo has a GitHub origin' }];
  if (!hasGh) return [{ check: 'github', status: 'warn', detail: 'gh not on PATH — PR watches and pickup cannot reach GitHub' }];
  const rows: DoctorRow[] = [];
  try {
    const login = viewerLogin();
    rows.push({ check: 'github', status: 'ok', detail: `gh runs as ${/\[bot\]$/i.test(login) ? 'GitHub App' : 'user'} ${login}` });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    const cls = classifyGhError(why);
    const remedy = cls.kind === 'auth' ? authRemedy ?? cls.remedy : cls.remedy;
    rows.push({ check: 'github', status: 'fail', detail: `gh identity unknown: ${why}${remedy ? ` — ${remedy}` : ''}` });
    return rows;
  }
  for (const r of repos) {
    const probes: Array<[keyof typeof PROBE_PERMISSION, string]> = [
      ['pull requests', `repos/${r.forgeRepo}/pulls?state=all&per_page=1`],
      ['contents', `repos/${r.forgeRepo}/commits?per_page=1`],
      ['checks', `repos/${r.forgeRepo}/commits/${encodeURIComponent(r.trunk)}/check-runs?per_page=1`],
    ];
    const results = probes.map(([what, p]) => ({ what, res: api(p) }));
    const denied = results.filter((x) => !x.res.ok);
    const detail = results.map((x) => `${x.what} ${x.res.ok ? 'readable' : 'NOT readable'}`).join(', ');
    if (denied.length === 0) {
      rows.push({ check: `github ${r.key}`, status: 'ok', detail: `${r.forgeRepo}: ${detail}` });
      continue;
    }
    const first = denied[0]!;
    const err = first.res.ok ? '' : first.res.err;
    const cls = classifyGhError(err);
    const forbidden = cls.kind === 'checks-permission' || cls.kind === 'permission' || /HTTP 403/.test(err);
    const remedy = forbidden ? `grant the GitHub App \`${PROBE_PERMISSION[first.what]}: read\`; see docs/github.md` : cls.kind === 'auth' ? authRemedy ?? cls.remedy : cls.remedy;
    rows.push({
      check: `github ${r.key}`,
      status: 'warn',
      detail: `${r.forgeRepo}: ${detail} — ${first.what}: ${err}${remedy ? ` — ${remedy}` : ''}`,
    });
  }
  return rows;
}

export function doctorGithubToken(command: string): string {
  const result = spawnSync(command, { shell: true, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error || result.status !== 0) throw new Error('GitHub token command failed. Check pickup.github.tokenCommand.');
  const token = result.stdout.trim();
  if (!token || /[\r\n]/.test(token)) throw new Error('GitHub token command must return one token. Check pickup.github.tokenCommand.');
  return token;
}

export function configuredGithubRows(
  repos: Array<{ key: string; forgeRepo: string; trunk: string }>,
  tokenCommand?: string,
  api: GhApi = ghApi,
  readToken: (command: string) => string = doctorGithubToken,
  hasGh = onPath('gh'),
  viewerQuery?: GhViewerQuery,
): DoctorRow[] {
  if (!tokenCommand || !hasGh || repos.length === 0) return githubRows(repos, api, hasGh, undefined, () => resolveViewerLoginWithGh(undefined, 'local gh', viewerQuery));
  let token: string;
  try { token = readToken(tokenCommand); }
  catch {
    return [{ check: 'github', status: 'fail', detail: 'GitHub token command failed. Check pickup.github.tokenCommand.' }];
  }
  if (!token.trim() || /[\r\n]/.test(token.trim())) {
    return [{ check: 'github', status: 'fail', detail: 'GitHub token command must return one token. Check pickup.github.tokenCommand.' }];
  }
  token = token.trim();
  const rows = githubRows(repos, (apiPath) => {
    const result = api(apiPath, token);
    return result.ok ? result : { ok: false, err: result.err.split(token).join('[redacted]') };
  }, hasGh, 'check pickup.github.tokenCommand and refresh its GitHub credentials', () => resolveViewerLoginWithGh(token, 'pickup.github.tokenCommand', viewerQuery));
  const login = api('user');
  rows.push({ check: 'gh login', status: 'skip',
    detail: `local gh login ${login.ok ? 'available' : 'unavailable'}; GitHub probes use pickup.github.tokenCommand` });
  return rows;
}

const PROBE_PERMISSION = { 'pull requests': 'Pull requests', contents: 'Contents', checks: 'Checks' } as const;

export function githubRepos(repos: Record<string, RepoConfig>): Array<{ key: string; forgeRepo: string; trunk: string }> {
  const out: Array<{ key: string; forgeRepo: string; trunk: string }> = [];
  for (const [key, r] of Object.entries(repos)) {
    const origin = r.origin ?? (fs.existsSync(r.path) ? git(r.path, 'remote', 'get-url', 'origin').out : '');
    const forgeRepo = origin ? githubRepoFromOrigin(origin) : undefined;
    if (forgeRepo) out.push({ key, forgeRepo, trunk: r.trunk });
  }
  return out;
}

export function diskRow(cfg: Config, freeBytes: FreeBytesReader = statfsFreeBytes, now = Date.now()): DoctorRow {
  const dir = worktreesDir();
  let free: number | undefined;
  try {
    free = freeBytes(fs.existsSync(dir) ? dir : lobstahHome());
  } catch {
    free = undefined;
  }
  const { minFreeGB, retentionDays } = cfg.limits;
  const cullable = fs.existsSync(dir) ? planPressureCull(now) : [];
  const oldest = cullable.reduce((max, i) => Math.max(max, i.ageDays), 0);
  const parts = [
    free === undefined ? 'free space unreadable' : `${formatGB(free)} free on ${dir}`,
    `minFreeGB ${minFreeGB > 0 ? minFreeGB : 'off'}`,
    `retentionDays ${retentionDays > 0 ? retentionDays : 'off'}`,
    cullable.length > 0 ? `${cullable.length} cullable worktree(s), oldest ${oldest}d` : 'no cullable worktrees',
  ];
  parts.push(...keptWorktreeSummary(new Set(cullable.map((item) => item.id))));
  parts.push(`releaseOnMerge ${cfg.limits.releaseOnMerge ? 'on' : 'off'}`);
  const kept = readKeptWorktrees();
  if (kept.length > 0) {
    parts.push(
      `kept: ${kept.length} worktree(s) of merged PRs: ${kept.map((k) => `${k.id.slice(0, 8)} ${k.reason}`).join(', ')}`,
    );
  }
  const hold = readHold();
  if (hold) parts.push(`dispatches held since ${hold.since}`);
  const short = free !== undefined && minFreeGB > 0 && free < minFreeGB * GB;
  return { check: 'disk', status: free === undefined || short || hold || kept.length > 0 ? 'warn' : 'ok', detail: parts.join('; ') };
}

export function mirrorRow(cfg: Config, now = Date.now()): DoctorRow | undefined {
  const wharf = cfg.glass.mirror;
  if (!wharf) return undefined;
  const check = 'wharf mirror';
  let token = '';
  try { token = wharfCredential(mirrorScope(cfg, wharf)); }
  catch (err) { return { check, status: 'warn', detail: err instanceof Error ? err.message : String(err) }; }
  if (!token) return { check, status: 'warn', detail: `no boat credential for ${wharf} — run lobstah wharf login --wharf ${wharf} --mirror` };
  const status = readMirrorStatus();
  const mine = status?.wharf === wharf ? status : undefined;
  const fresh = mirrorFreshness(mine, now);
  const put = mine?.lastPutAt ? `; last snapshot put ${mine.lastPutAt}` : '';
  if (fresh === 'fresh') return { check, status: 'ok', detail: `${wharf}: connected${put}${mine!.calls ? `; ${mine!.calls} calls carried out` : ''}` };
  const why = mine?.error ? `; last error: ${mine.error}` : '';
  if (fresh === 'never') return { check, status: 'warn', detail: `${wharf}: the mirror has not run yet — is the daemon running? (lobstah daemon restart)${why}` };
  return { check, status: 'warn', detail: mine!.connected
    ? `${wharf}: the mirror last ran ${mine!.at}, longer ago than it reads — is the daemon running?${why}`
    : `${wharf}: not connected to the wharf (as of ${mine!.at})${why}` };
}

export function glassRow(port: number, info: GlassInfo | undefined, installed: boolean): DoctorRow {
  const stale = info && info.version !== lobstahVersion() ? `; CLI is v${lobstahVersion()}: run lobstah glass restart` : '';
  const headlessReviewDecisions = info ? '' : '; answer held review decisions with lobstah reviews decisions, then lobstah reviews answer';
  return {
    check: 'glass',
    status: info && !stale ? 'ok' : 'warn',
    detail: `${installed ? 'service installed' : 'service not installed'}; ${info ? `${glassUrl(port)} answering (v${info.version})${stale}` : `${glassUrl(port)} not answering (CLI v${lobstahVersion()})`}${headlessReviewDecisions}`,
  };
}

export async function runDoctor(now = Date.now()): Promise<DoctorRow[]> {
  const rows: DoctorRow[] = [];
  const push = (check: string, status: DoctorRow['status'], detail: string) => rows.push({ check, status, detail });

  const automaticUpgrade = automaticUpgradeRow();
  if (automaticUpgrade) rows.push(automaticUpgrade);

  const major = Number(process.versions.node.split('.')[0]);
  push('node', major >= 20 ? 'ok' : 'fail', `v${process.versions.node}${major >= 20 ? '' : ' — lobstah needs >=20'}`);
  push('git', onPath('git') ? 'ok' : 'fail', onPath('git') ? 'on PATH' : 'not on PATH');

  const claude = onPath('claude');
  push('harness claude', claude ? 'ok' : 'warn', claude ? 'on PATH' : 'claude not on PATH — claude dispatches will fail');
  const codexPath = onPath('codex');
  const codexSdk = packagePresent('@openai/codex-sdk');
  push(
    'harness codex',
    codexPath || codexSdk ? 'ok' : 'warn',
    codexPath ? 'on PATH' : codexSdk ? 'vendored SDK (attach uses it too)' : 'neither codex nor the SDK — codex dispatches will fail',
  );

  let glassAvailable = false;
  try {
    const port = glassPort();
    const info = await probeGlass(port);
    const installed = process.platform === 'win32' ? false : fs.existsSync(serviceFile('glass'));
    glassAvailable = !!info;
    rows.push(glassRow(port, info, installed));
  } catch (err) {
    push('glass', 'warn', err instanceof Error ? err.message : String(err));
  }

  const pet = petRow({ now });
  push(pet.check, pet.status, pet.detail);

  const cfgFile = configPath();
  if (!fs.existsSync(cfgFile)) {
    push('config', 'fail', `${cfgFile} missing — run \`lobstah init\``);
    return rows;
  }
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = parse(fs.readFileSync(cfgFile, 'utf8')) as Record<string, unknown>;
    push('config', 'ok', cfgFile);
  } catch (err) {
    push('config', 'fail', `${cfgFile}: ${err instanceof Error ? err.message : String(err)}`);
    return rows;
  }

  const cfg = loadConfig();
  const removedHeavySlots = removedHeavySlotsRow(parsed, cfgFile);
  if (removedHeavySlots) rows.push(removedHeavySlots);
  const mirror = mirrorRow(cfg, now);
  if (mirror) push(mirror.check, mirror.status, mirror.detail);
  const repoKeys = Object.keys(cfg.repos);
  if (repoKeys.length === 0) push('repos', 'warn', 'none configured — add one with `lobstah repos add <path>`');
  for (const [key, repo] of Object.entries(cfg.repos)) {
    const label = `repo ${key}`;
    if (!fs.existsSync(repo.path)) {
      push(label, 'fail', `path ${repo.path} does not exist`);
      continue;
    }
    if (!git(repo.path, 'rev-parse', '--is-inside-work-tree').ok) {
      push(label, 'fail', `${repo.path} is not a git repository`);
      continue;
    }
    const trunk = git(repo.path, 'rev-parse', '--verify', '--quiet', `origin/${repo.trunk}`);
    push(
      label,
      trunk.ok ? 'ok' : 'warn',
      trunk.ok ? `${repo.path} (trunk origin/${repo.trunk})` : `origin/${repo.trunk} not found — check trunk or \`git fetch\``,
    );
  }

  const pickup = parsed.pickup as { github?: { tokenCommand?: unknown } } | undefined;
  const tokenCommand = typeof pickup?.github?.tokenCommand === 'string' ? pickup.github.tokenCommand : undefined;
  let doctorToken: string | undefined;
  const tokenSource = tokenCommand ? () => doctorToken ??= doctorGithubToken(tokenCommand) : undefined;
  for (const row of configuredGithubRows(githubRepos(cfg.repos), tokenCommand, ghApi, tokenSource)) push(row.check, row.status, row.detail);

  if (parsed.pickup || cfg.reviews.enabled) {
    try {
      const pk = loadPickupConfig(tokenSource);
      push('pickup', pk.github.some((g) => g.issues || g.prFeedback) ? 'warn' : 'ok', pickupPlan(pk).join('; '));
      if (cfg.reviews.enabled) push('reviews', pickRunning(now) ? 'ok' : 'warn', `${pk.reviews?.identity ?? 'unknown identity'}; mode ${cfg.reviews.mode}; ${Object.keys(cfg.repos).map(key => { const r = reviewSettings(cfg.reviews, key); return `${key}: ${r.mode} (${r.publish ? 'publish COMMENT' : 'draft'})`; }).join('; ')}${Object.keys(cfg.repos).length ? '; ' : ''}pick ${pickCycleHealth(now)}`);
    } catch (err) {
      push('pickup', 'fail', err instanceof Error ? err.message : String(err));
      if (cfg.reviews.enabled) push('reviews', 'fail', err instanceof Error ? err.message : String(err));
    }
  }
  if (cfg.reviews.enabled && !glassAvailable) {
    let preflight: DoctorRow[];
    try { preflight = headlessReviewRows(cfg, parsed, githubRepos(cfg.repos), { now }); }
    catch { preflight = [{ check: 'reviews preflight', status: 'fail', detail: 'cannot read the review service environment — check pick and daemon service definitions and credential access, then restart the services' }]; }
    rows.push(...preflight);
    const reviews = rows.find(row => row.check === 'reviews');
    if (reviews && preflight.some(row => row.status === 'fail' || row.status === 'warn')) {
      if (reviews.status !== 'fail') reviews.status = preflight.some(row => row.status === 'fail') ? 'fail' : 'warn';
      reviews.detail += '; headless preflight needs attention — see reviews checks below';
    }
  }
  if (cfg.reviews.enabled) {
    const intake = reviewIntakeDoctorRow(cfg, now);
    push('review requests', intake.status, intake.detail);
  }
  if (!cfg.reviews.enabled) push('reviews', 'skip', 'not set up — lobstah setup reviews');

  for (const cause of reviewFleetServiceCauses(cfg, now)) push(`reviews ${cause.code}`, 'warn', cause.detail);
  for (const item of listReviews()) {
    const causes = reviewFleetCauses(item, cfg, now);
    if (causes.length) push(`review ${item.key}`, 'warn', reviewFleetCauseText(causes));
  }
  for (const problem of reviewStorageProblems()) push('review storage', 'fail', `${problem.file}: ${problem.cause}. ${problem.recovery}${problem.quarantine ? ` Quarantine copy: ${problem.quarantine}` : ''}`);
  for (const item of listReviews()) for (const diagnostic of reviewMechanicsDiagnostics(item))
    push(`review ${item.key}`, 'warn', `${diagnostic.cause}: ${diagnostic.detail} ${diagnostic.recovery}${diagnostic.owner ? ` Owner: ${diagnostic.owner}.` : ''}${diagnostic.link ? ` Link: ${diagnostic.link}.` : ''}${diagnostic.until ? ` Until: ${diagnostic.until}.` : ''}`);
  if (cfg.reviews.enabled) for (const diagnostic of reviewHookDiagnostics()) push('review hooks', 'warn', `${diagnostic.detail} ${diagnostic.recovery}`);

  const hb = executorPath();
  const workSlots = slotUsage('work');
  const choreSlots = slotUsage('chore');
  const trapNames = listTraps().map(trapLabel);
  const parked = parkedSummary();
  const slots = `headless: ${workSlots.headless} of ${cfg.limits.maxConcurrent} work, ${choreSlots.headless} of ${cfg.limits.choreConcurrent} chore; traps: ${workSlots.traps + choreSlots.traps}${trapNames.length ? ` (${trapNames.join(', ')})` : ''}${parked ? `; ${parked}` : ''}`;
  if (!fs.existsSync(hb)) {
    push('daemon', 'warn', `no heartbeat — daemon not running (\`lobstah daemon install\`); ${slots}`);
  } else {
    try {
      const payload = JSON.parse(fs.readFileSync(hb, 'utf8')) as { heartbeat?: string; version?: string };
      const age = now - new Date(payload.heartbeat ?? 0).getTime();
      push(
        'daemon',
        age < HEARTBEAT_STALE_MS ? 'ok' : 'warn',
        age < HEARTBEAT_STALE_MS
          ? `heartbeat ${Math.round(age / 1000)}s ago (v${payload.version ?? '?'}); ${slots}`
          : `heartbeat stale (${Math.round(age / 1000)}s) — daemon down or wedged; ${slots}`,
      );
    } catch {
      push('daemon', 'warn', `heartbeat unreadable; ${slots}`);
    }
  }

  const repairer = liveRepairer(now);
  push(
    'PR repairer',
    cfg.watch.autoRepair ? (repairer ? 'ok' : 'warn') : 'skip',
    cfg.watch.autoRepair
      ? repairer
        ? `${repairer.process} pid ${repairer.pid}; heartbeat ${Math.round((now - Date.parse(repairer.at)) / 1000)}s ago`
        : 'no repairer is running'
      : 'auto-repair is off',
  );

  const waiting = cfg.watch.autoRepair ? waitingRepairs() : [];
  if (waiting.length > 0) {
    push(
      'PR repairs waiting',
      'ok',
      waiting.map((pr) => `${pr.key} ${pr.repair!.kind}: ${pr.repair!.heldBy ?? 'held'} — ${pr.repair!.reason ?? ''}`).join('; '),
    );
  }
  const chores = cfg.watch.autoRepair ? repairChores() : [];
  if (chores.length > 0) {
    push('PR repair chores', 'ok', chores.map((r) =>
      `${r.pr} ${r.lane} ${r.state} ${r.worker}${r.waitingForTrap ? ` waiting for trap until ${r.until}` : ''}`).join('; '));
  }

  for (const cache of inspectRepoCaches(cfg, now)) {
    if (cache.error) push('cache', 'warn', `${cache.repo}: ${cache.error}`);
    else if (cache.bytes > cache.limit.maxGB * GB || cache.expiredFiles > 0) {
      push('cache', 'warn', `${cache.repo} ${path.join(cache.worktree, cache.limit.path)}: ${formatGB(cache.bytes)} / ${cache.limit.maxGB} GB, ${cache.expiredFiles} file(s) older than ${cache.limit.maxDays}d${cache.skipped ? '; cleanup skipped while processes are running or cannot be inspected' : ''}`);
    }
  }
  memoryPressure();
  rows.push(...systemProbeRows());
  const disk = diskRow(cfg);
  push(disk.check, disk.status, disk.detail);

  try {
    const soaking = path.join(lobstahHome(), 'soaking');
    const stale = fs
      .readdirSync(soaking)
      .filter((f) => f.endsWith('.json'))
      .filter((f) => {
        try {
          return typeof (JSON.parse(fs.readFileSync(path.join(soaking, f), 'utf8')) as { trapId?: unknown }).trapId !== 'string';
        } catch {
          return true;
        }
      });
    if (stale.length > 0) {
      push(
        'soaking registry',
        'warn',
        `${stale.length} pre-0.5 registration(s) without a trap id — inert; delete them and re-soak from each worktree`,
      );
    }
  } catch {
  }

  push('lobstah', 'ok', `v${lobstahVersion()} at ${process.argv[1] ?? '?'}`);
  for (const row of pluginRows(lobstahVersion())) push(row.check, row.status, row.detail);
  const listed = await listCodexHooks(process.cwd());
  for (const h of [claudeHooks(), codexHooks({ listed })]) {
    const row = hookRow(h, now);
    push(row.check, row.status, row.detail);
  }
  try {
    const cfg = loadConfig();
    const trapHooks = codexTrapHooksRow(cfg.repos, { listed, pluginHooks: cfg.soak.codexPluginHooks });
    push(trapHooks.check, trapHooks.status, trapHooks.detail);
  } catch {
  }
  const listeners = listenerRow(now);
  push(listeners.check, listeners.status, listeners.detail);
  const turnWaits = turnWaitsRow();
  push(turnWaits.check, turnWaits.status, turnWaits.detail);
  try {
    const ext = loadConfig().permissions;
    for (const row of [permissionsRow(ext), codexPermissionsRow(ext)]) push(row.check, row.status, row.detail);
  } catch {
  }
  return rows;
}
