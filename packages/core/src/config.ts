import * as fs from 'node:fs';
import { parseRepoCaches, type RepoCacheLimit } from './repo-cache-config.js';
import { parseConfiguredTraps, type ConfiguredTrapProfile } from './configured-traps.js';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'smol-toml';
import { parseBackendLocation } from './backend.js';
import type { Descriptor, DispatchLimits } from './types.js';
import { lobstahHome } from './paths.js';
import { parseDevicePool, type DevicePool } from './devices.js';
import { validReviewTool } from './pr-review.js';
import { parseReviews } from './reviews.js';
import { validCacheGlob, validDirectoryName } from './cache-paths.js';
import { validIgnoreDirtyPath } from './cleanup-paths.js';
import type { ReviewsConfig } from './reviews.js';

export interface HarnessPermissionDefaults {
  permissionMode?: string;
}

export type CodexHeadlessSandbox = 'workspace-write' | 'danger-full-access';

export interface CodexHarnessDefaults extends HarnessPermissionDefaults {
  cli_path?: string;
  headless_sandbox?: CodexHeadlessSandbox;
  headless_model?: string;
}

export interface HarnessDefaults extends HarnessPermissionDefaults {
  default?: string;
  model?: string;
  effort?: string;
  claude?: HarnessPermissionDefaults;
  codex?: CodexHarnessDefaults;
}

export const TRAP_PERMISSION_MODES = ['auto', 'bypass', 'bypassPermissions', 'default', 'acceptEdits', 'plan', 'dontAsk'] as const;

export function normalizePermissionMode(mode: string | undefined | null): string | undefined {
  if (!mode) return undefined;
  return mode === 'bypass' ? 'bypassPermissions' : mode;
}

function parsePermissionDefaults(raw: unknown, where: string): HarnessPermissionDefaults | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where} must be a table`);
  const h = raw as HarnessPermissionDefaults;
  if (h.permissionMode !== undefined && (typeof h.permissionMode !== 'string' || !(TRAP_PERMISSION_MODES as readonly string[]).includes(h.permissionMode))) {
    throw new Error(`${where}.permissionMode must be one of ${TRAP_PERMISSION_MODES.join(', ')}`);
  }
  return h;
}

function parseHarness(raw: unknown, where: string): HarnessDefaults | undefined {
  const defaults = parsePermissionDefaults(raw, where) as HarnessDefaults | undefined;
  if (defaults) for (const harness of ['claude', 'codex'] as const) {
    parsePermissionDefaults(defaults[harness], `${where.slice(0, -1)}.${harness}]`);
  }
  const codex = defaults?.codex;
  if (codex?.cli_path !== undefined && (typeof codex.cli_path !== 'string' || !codex.cli_path.trim())) {
    throw new Error(`${where.slice(0, -1)}.codex].cli_path must be a non-empty string`);
  }
  if (codex?.headless_sandbox !== undefined && codex.headless_sandbox !== 'workspace-write' && codex.headless_sandbox !== 'danger-full-access') {
    throw new Error(`${where.slice(0, -1)}.codex].headless_sandbox must be "workspace-write" or "danger-full-access"`);
  }
  if (codex?.headless_model !== undefined && (typeof codex.headless_model !== 'string' || !codex.headless_model.trim())) {
    throw new Error(`${where.slice(0, -1)}.codex].headless_model must be a non-empty string`);
  }
  return defaults;
}

export function configPermissionMode(cfg: Pick<Config, 'repos' | 'harness'>, repoKey: string | undefined, harness?: string): string | undefined {
  const repo = repoKey ? cfg.repos[repoKey]?.harness : undefined;
  const name = harness === 'claude' || harness === 'codex' ? harness : undefined;
  return normalizePermissionMode((name ? repo?.[name]?.permissionMode : undefined) ?? repo?.permissionMode ??
    (name ? cfg.harness[name]?.permissionMode : undefined) ?? cfg.harness.permissionMode);
}

export interface RepoConfig {
  path: string;
  traps?: number;
  reviewTool?: string;
  origin?: string;
  trunk: string;
  setup?: string[];
  cacheDirs?: string[];
  caches?: RepoCacheLimit[];
  env?: Record<string, string>;
  harness?: HarnessDefaults;
  pickup?: boolean;
  scratch?: string[];
  ignoreDirty?: string[];
  generated?: string[];
  rebuildDirs?: string[];
  pushEarly?: boolean;
  draftPr?: boolean;
  checkpointOnStop?: boolean;
  mergeMethod?: 'merge' | 'squash' | 'rebase';
  humanGateChecks?: string[];
  hooks?: RepoHooks;
  poolKeep?: string[];
}

export type PoolOverflow = 'headless' | 'queue';

export interface PoolConfig {
  repo: string;
  size: number;
  overflow: PoolOverflow;
}

const POOL_NAME = /^[A-Za-z0-9_-]+$/;

function parsePools(raw: unknown, repos: Record<string, RepoConfig>): Record<string, PoolConfig> {
  const out: Record<string, PoolConfig> = {};
  if (raw === undefined) return out;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`[pools] must be a table of pools in ${configPath()}`);
  for (const [name, p] of Object.entries(raw as Record<string, Record<string, unknown>>)) {
    const where = `[pools.${name}] in ${configPath()}`;
    if (!POOL_NAME.test(name)) throw new Error(`${where}: a pool name may use letters, digits, "-" and "_" only`);
    const repo = String(p?.repo ?? '');
    if (!repos[repo]) throw new Error(`${where}: repo "${repo}" is not a configured [repos.<key>]`);
    const size = p.size ?? 1;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) throw new Error(`${where}: size must be a positive integer`);
    const overflow = p.overflow ?? 'headless';
    if (overflow !== 'headless' && overflow !== 'queue') throw new Error(`${where}: overflow must be "headless" or "queue"`);
    out[name] = { repo, size, overflow };
  }
  return out;
}

export const BRIEF_KINDS = ['issue', 'conflict', 'checks', 'review', 'ciFix', 'rebase', 'prReview'] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];
export type BriefHooks = Partial<Record<BriefKind | 'all', string>>;

function parseBriefHooks(raw: unknown): BriefHooks | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: BriefHooks = {};
  for (const kind of [...BRIEF_KINDS, 'all'] as const) {
    const text = (raw as Record<string, unknown>)[kind];
    if (typeof text === 'string' && text.trim()) out[kind] = text.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

export interface RepoHooks {
  brief?: BriefHooks;
}

export interface HooksConfig {
  notify?: { command: string; verbs?: string[] };
  pickupNotify?: { command: string };
  brief: BriefHooks;
}

export function withBriefHooks(brief: string, cfg: Pick<Config, 'hooks' | 'repos'>, repoKey: string | undefined, kind: BriefKind): string {
  const repo = repoKey ? cfg.repos[repoKey]?.hooks?.brief : undefined;
  const hooks = [cfg.hooks.brief[kind], cfg.hooks.brief.all, repo?.[kind], repo?.all].filter((t): t is string => !!t);
  return hooks.length ? `${brief}\n\n${hooks.join('\n\n')}` : brief;
}

function refuseMoved(raw: Record<string, unknown>, reposRaw: Record<string, Record<string, unknown>>): void {
  const moved: Array<[boolean, string]> = [
    [raw.notifyCommand !== undefined, 'notifyCommand moved to [hooks.notify].command'],
    [raw.notifyVerbs !== undefined, 'notifyVerbs moved to [hooks.notify].verbs'],
    [(raw.pickup as Record<string, unknown> | undefined)?.notifyCommand !== undefined, '[pickup].notifyCommand moved to [hooks.pickupNotify].command'],
    [(raw.reviews as Record<string, unknown> | undefined)?.rules !== undefined, '[reviews].rules moved to [hooks.brief].prReview'],
  ];
  for (const [key, r] of Object.entries(reposRaw)) {
    moved.push(
      [r.briefHooks !== undefined, `[repos.${key}.briefHooks] moved to [repos.${key}.hooks.brief]`],
      [r.review !== undefined, `[repos.${key}].review moved to [repos.${key}].reviewTool`],
      [(r.reviews as Record<string, unknown> | undefined)?.rules !== undefined, `[repos.${key}.reviews].rules moved to [repos.${key}.hooks.brief].prReview`],
    );
  }
  const found = moved.filter(([hit]) => hit).map(([, why]) => why);
  if (found.length) throw new Error(`${found.join('; ')} (in ${configPath()})`);
}

function parseHooks(raw: unknown): HooksConfig {
  if (raw === undefined) return { brief: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`[hooks] must be a table in ${configPath()}`);
  const h = raw as Record<string, unknown>;
  const command = (table: unknown, where: string): string => {
    const t = table as Record<string, unknown>;
    if (!t || typeof t !== 'object' || typeof t.command !== 'string' || !t.command.trim()) throw new Error(`${where}.command must be a command line in ${configPath()}`);
    return t.command;
  };
  const out: HooksConfig = { brief: parseBriefHooks(h.brief) ?? {} };
  if (h.notify !== undefined) {
    const verbs = (h.notify as Record<string, unknown>).verbs;
    if (verbs !== undefined && (!Array.isArray(verbs) || !verbs.every((v) => typeof v === 'string'))) throw new Error(`[hooks.notify].verbs must be an array of verbs in ${configPath()}`);
    out.notify = { command: command(h.notify, '[hooks.notify]'), ...(verbs ? { verbs: verbs as string[] } : {}) };
  }
  if (h.pickupNotify !== undefined) out.pickupNotify = { command: command(h.pickupNotify, '[hooks.pickupNotify]') };
  return out;
}

export interface LimitsConfig {
  maxConcurrent: number;
  choreConcurrent: number;
  wedgeThresholdSecs: number;
  maxRestartAttempts: number;
  wallClockSecs: number;
  questionWaitSecs?: number;
  maxWallClockSecs?: number;
  slotMaxAgeSecs?: number;
  pushEarly: boolean;
  draftPr: boolean;
  checkpointOnStop: boolean;
  backgroundWaitSecs: number;
  exitGraceSecs: number;
  choreRetentionDays: number;
  runRetentionDays: number;
  recordRetentionDays: number;
  attachmentMaxBytes: number;
  retentionDays: number;
  minFreeGB: number;
  cacheMinFreeGB: number;
  reuseWorktree: boolean;
  releaseOnMerge: boolean;
}

export interface HeavyConfig {
  cpuBusyPercent: number;
  maxRunning: number;
  workers: number | 'auto';
  holdLimitMins: number;
  lineNoticeMins: number;
  repos: Record<string, HeavyRepoConfig>;
}

export interface HeavyRepoConfig {
  lightRefs: string[];
  lightPaths: string[];
  reminders: string[];
}

export interface SoakConfig {
  idleStowMins: number;
  swapOnLimit: boolean;
  codexStartSecs: number;
  acceptWharfStarts?: boolean;
  deferSecs: number;
  claimIdleNoticeSecs: number;
  codexClaimWakeSecs: number;
  codexClaimReleaseSecs: number;
  ttlSecs: number;
  beat: boolean;
  pausedTtlSecs: number;
  signOffGraceSecs: number;
  terminal?: 'terminal' | 'iterm' | 'tmux';
  tmuxPages: TmuxPages;
  tmuxPageSize: number;
  codexRemoteControl: boolean;
  codexPluginHooks: CodexPluginHooks;
}

export type TmuxPages = 'repo' | 'grounds' | 'fixed';
export const TMUX_PAGES: readonly TmuxPages[] = ['repo', 'grounds', 'fixed'];

export type HelmChat = 'full' | 'brief';

export interface HelmConfig {
  chat: HelmChat;
  timezone?: string;
  queuedNoticeSecs: number;
  choreQueuedNoticeSecs: number;
  stalledNoticeSecs: number;
  idleWorkingNoticeSecs: number;
  ttlSecs: number;
  reportSecs: number;
  park?: 'arm' | 'block';
  armGraceSecs: number;
  todoStaleDays: number;
  passIntervalSecs: number;
  briefTodoLimit: number;
  goalsNudgeSecs: number;
}

export interface WaitConfig {
  baseTimeoutSecs: number;
  baseRepeats: number;
  maxTimeoutSecs: number;
}

export interface WatchConfig {
  stallSecs: number;
  maxForksPerCycle: number;
  autoRepair: boolean;
  conflicts: boolean;
  checks: boolean;
  reviews: boolean;
  maxRepairsPerPr: number;
  maxRepairsWithoutProgress: number;
  repairSettleSecs: number;
  repairCooldownSecs: number;
  repairTrapWaitSecs: number;
}

export interface RepairsConfig {
  mergeWhenGreenSettleSecs: number;
}

export interface GlassConfig {
  port: number;
  mirror?: string;
}

export type PetOpen = 'tab' | 'app' | 'helm';
export interface PetConfig {
  open: PetOpen;
}

export interface GroundsConfig {
  repos: string[];
  wharf?: string;
}

export interface CodexConfig {
  trustHooksOnUpgrade?: boolean;
}

export const DEFAULT_RELEASED_REF_DAYS = 14;

export interface CullConfig {
  worktreeRoots: string[];
  releasedRefDays: number;
}

export interface Config {
  cull?: CullConfig;
  codex?: CodexConfig;
  traps?: Record<string, ConfiguredTrapProfile>;
  repos: Record<string, RepoConfig>;
  harness: HarnessDefaults;
  limits: LimitsConfig;
  soak: SoakConfig;
  heavy: HeavyConfig;
  helm: HelmConfig;
  wait: WaitConfig;
  glass: GlassConfig;
  pet: PetConfig;
  watch: WatchConfig;
  repairs: RepairsConfig;
  grounds: Record<string, GroundsConfig>;
  wharves?: Record<string, import('./backend-model.js').BackendLocation>;
  wharfRemoteAnswers?: Record<string, boolean>;
  pools: Record<string, PoolConfig>;
  devices: DevicePool;
  hooks: HooksConfig;
  remindSecs?: number;
  readySettleSecs: number;
  attentionKinds: AttentionKind[];
  reviews: ReviewsConfig;
  permissions: PermissionsConfig;
}

export interface PermissionsConfig {
  environment: string[];
  allow: string[];
  deny: string[];
  codex: CodexRulesConfig;
}

export interface CodexRulesConfig {
  forbidden: string[][];
  prompt: string[][];
  allow: string[][];
}

function parseCodexRules(raw: unknown): CodexRulesConfig {
  const out: CodexRulesConfig = { forbidden: [], prompt: [], allow: [] };
  if (raw === undefined) return out;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('[permissions.codex] must be a table');
  for (const [key, value] of Object.entries(raw)) {
    if (key !== 'forbidden' && key !== 'prompt' && key !== 'allow') throw new Error(`[permissions.codex].${key} is not a key: use forbidden, prompt, or allow`);
    const prefix = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((w) => typeof w === 'string' && w.trim() && !/\s/.test(w));
    if (!Array.isArray(value) || !value.every(prefix)) {
      throw new Error(`[permissions.codex].${key} must be a list of command prefixes, each a list of words, e.g. [["wrangler", "dev"]]`);
    }
    const seen = new Set<string>();
    out[key] = (value as string[][]).filter((p) => !seen.has(JSON.stringify(p)) && seen.add(JSON.stringify(p)));
  }
  return out;
}

const PERMISSION_RULE = /^[A-Za-z][\w-]*(\(.+\))?$/;

function parsePermissions(raw: unknown): PermissionsConfig {
  const out: PermissionsConfig = { environment: [], allow: [], deny: [], codex: parseCodexRules(undefined) };
  if (raw === undefined) return out;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('[permissions] must be a table');
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'codex') {
      out.codex = parseCodexRules(value);
      continue;
    }
    if (key !== 'environment' && key !== 'allow' && key !== 'deny') throw new Error(`[permissions].${key} is not a key: use environment, allow, deny, or [permissions.codex]`);
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim())) throw new Error(`[permissions].${key} must be a list of non-empty strings`);
    if (key !== 'environment') {
      const bad = (value as string[]).find((v) => !PERMISSION_RULE.test(v));
      if (bad !== undefined) throw new Error(`[permissions].${key}: "${bad}" is not a permission rule — write Tool or Tool(specifier), e.g. Bash(npm run test *)`);
    }
    out[key] = [...new Set(value as string[])];
  }
  return out;
}

export const ATTENTION_KINDS = ['question', 'decision', 'landed', 'pr:draft', 'pr:review', 'pr:checks', 'pr:conflict', 'pr:ready', 'report', 'stack-ready', 'review', 'review:rereview', 'published', 'dispatch-progress'] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];
export const DEFAULT_ATTENTION_KINDS: AttentionKind[] = ['question', 'decision', 'pr:ready', 'pr:review', 'pr:conflict', 'pr:checks'];

function parseAttentionKinds(raw: unknown): AttentionKind[] {
  if (raw === undefined) return [...DEFAULT_ATTENTION_KINDS];
  if (!Array.isArray(raw)) {
    throw new Error(`attentionKinds must be an array of kinds (${ATTENTION_KINDS.join(', ')}) in ${configPath()}`);
  }
  for (const k of raw) {
    if (!(ATTENTION_KINDS as readonly unknown[]).includes(k)) {
      throw new Error(`attentionKinds: unknown kind "${String(k)}" in ${configPath()} — valid kinds: ${ATTENTION_KINDS.join(', ')}`);
    }
  }
  return [...new Set(raw as AttentionKind[])];
}

export const CODEX_PLUGIN_HOOKS = ['skip', 'ask', 'trust'] as const;
export type CodexPluginHooks = (typeof CODEX_PLUGIN_HOOKS)[number];

function parseCodex(raw: unknown): CodexConfig {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`[codex] must be a table in ${configPath()}`);
  const { trustHooksOnUpgrade } = raw as { trustHooksOnUpgrade?: unknown };
  if (trustHooksOnUpgrade === undefined) return {};
  if (typeof trustHooksOnUpgrade !== 'boolean') throw new Error(`[codex].trustHooksOnUpgrade must be true or false in ${configPath()}`);
  return { trustHooksOnUpgrade };
}

function parseSoak(raw: unknown): SoakConfig {
  const soak: SoakConfig = { ...DEFAULT_SOAK, ...((raw as Partial<SoakConfig>) ?? {}) };
  if (!Number.isInteger(soak.idleStowMins) || soak.idleStowMins < 0) throw new Error('soak.idleStowMins must be a nonnegative whole number');
  if (!Number.isInteger(soak.codexStartSecs) || soak.codexStartSecs < 1) throw new Error('soak.codexStartSecs must be a positive whole number');
  for (const key of ['codexClaimWakeSecs', 'codexClaimReleaseSecs'] as const) {
    if (!Number.isInteger(soak[key]) || soak[key] < 1) throw new Error(`soak.${key} must be a positive whole number`);
  }
  if (typeof soak.acceptWharfStarts !== 'boolean') throw new Error('soak.acceptWharfStarts must be true or false');
  if (typeof soak.swapOnLimit !== 'boolean') throw new Error('soak.swapOnLimit must be true or false');
  if (typeof soak.codexRemoteControl !== 'boolean') throw new Error('soak.codexRemoteControl must be true or false');
  if (!CODEX_PLUGIN_HOOKS.includes(soak.codexPluginHooks)) {
    throw new Error(`soak.codexPluginHooks: unknown choice "${String(soak.codexPluginHooks)}" in ${configPath()} — use ${CODEX_PLUGIN_HOOKS.map((c) => `"${c}"`).join(', ')}`);
  }
  if (soak.terminal !== undefined && soak.terminal !== 'terminal' && soak.terminal !== 'iterm' && soak.terminal !== 'tmux') {
    throw new Error(`soak.terminal: unknown terminal "${String(soak.terminal)}" in ${configPath()} — use "terminal", "iterm" or "tmux"`);
  }
  if (!TMUX_PAGES.includes(soak.tmuxPages)) {
    throw new Error(`soak.tmuxPages: unknown paging "${String(soak.tmuxPages)}" in ${configPath()} — use ${TMUX_PAGES.map((p) => `"${p}"`).join(', ')}`);
  }
  if (!Number.isInteger(soak.tmuxPageSize) || soak.tmuxPageSize < 1) throw new Error('soak.tmuxPageSize must be a positive whole number');
  return soak;
}

export const DEFAULT_HEAVY: HeavyConfig = { cpuBusyPercent: 70, maxRunning: 8, workers: 'auto', holdLimitMins: 45, lineNoticeMins: 30, repos: {} };

function parseHeavy(raw: unknown): HeavyConfig {
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) throw new Error(`[heavy] must be a table in ${configPath()}`);
  const supplied = (raw ?? {}) as Partial<HeavyConfig>;
  const heavy: HeavyConfig = {
    cpuBusyPercent: supplied.cpuBusyPercent ?? DEFAULT_HEAVY.cpuBusyPercent,
    maxRunning: supplied.maxRunning ?? DEFAULT_HEAVY.maxRunning,
    workers: supplied.workers ?? DEFAULT_HEAVY.workers,
    holdLimitMins: supplied.holdLimitMins ?? DEFAULT_HEAVY.holdLimitMins,
    lineNoticeMins: supplied.lineNoticeMins ?? DEFAULT_HEAVY.lineNoticeMins,
    repos: supplied.repos ?? {},
  };
  if (heavy.workers !== 'auto' && (!Number.isInteger(heavy.workers) || heavy.workers < 1)) throw new Error(`[heavy].workers must be "auto" or a positive integer in ${configPath()}`);
  if (!Number.isInteger(heavy.maxRunning) || heavy.maxRunning < 1) throw new Error(`[heavy].maxRunning must be a positive integer in ${configPath()}`);
  if (!Number.isFinite(heavy.cpuBusyPercent) || heavy.cpuBusyPercent <= 0 || heavy.cpuBusyPercent > 100) throw new Error(`[heavy].cpuBusyPercent must be greater than 0 and at most 100 in ${configPath()}`);
  for (const key of ['holdLimitMins', 'lineNoticeMins'] as const) {
    if (typeof heavy[key] !== 'number' || !Number.isFinite(heavy[key]) || heavy[key] <= 0) throw new Error(`[heavy].${key} must be a positive number in ${configPath()}`);
  }
  const strings = (v: unknown, where: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new Error(`${where} must be a list of strings in ${configPath()}`);
    return v as string[];
  };
  const repos: Record<string, HeavyRepoConfig> = {};
  for (const [key, r] of Object.entries((heavy.repos ?? {}) as Record<string, Partial<HeavyRepoConfig>>)) {
    repos[key] = { lightRefs: strings(r?.lightRefs, `[heavy.repos.${key}].lightRefs`), lightPaths: strings(r?.lightPaths, `[heavy.repos.${key}].lightPaths`), reminders: strings(r?.reminders, `[heavy.repos.${key}].reminders`) };
  }
  heavy.repos = repos;
  return heavy;
}

function parseMergeMethod(value: unknown, key: string): 'merge' | 'squash' | 'rebase' {
  if (value === 'merge' || value === 'squash' || value === 'rebase') return value;
  throw new Error(`repos.${key}.mergeMethod must be "merge", "squash" or "rebase"`);
}

export const DEFAULT_SOAK: SoakConfig = {
  idleStowMins: 60,
  swapOnLimit: false,
  codexStartSecs: 600,
  acceptWharfStarts: false,
  deferSecs: 90,
  claimIdleNoticeSecs: 180,
  codexClaimWakeSecs: 120,
  codexClaimReleaseSecs: 600,
  ttlSecs: 1800,
  beat: true,
  pausedTtlSecs: 86400,
  signOffGraceSecs: 600,
  tmuxPages: 'repo',
  tmuxPageSize: 6,
  codexRemoteControl: false,
  codexPluginHooks: 'skip',
};

export const DEFAULT_HELM: HelmConfig = {
  chat: 'full',
  queuedNoticeSecs: 180,
  choreQueuedNoticeSecs: 1800,
  stalledNoticeSecs: 1200,
  idleWorkingNoticeSecs: 60,
  ttlSecs: 1800,
  reportSecs: 900,
  armGraceSecs: 5,
  todoStaleDays: 3,
  passIntervalSecs: 7200,
  briefTodoLimit: 5,
  goalsNudgeSecs: 7200,
};

export const DEFAULT_GLASS: GlassConfig = { port: 4949 };

function glassConfig(raw: unknown, wharves: Record<string, unknown>): GlassConfig {
  const glass: GlassConfig = { ...DEFAULT_GLASS, ...((raw as Partial<GlassConfig>) ?? {}) };
  if (glass.mirror !== undefined && (typeof glass.mirror !== 'string' || !Object.hasOwn(wharves, glass.mirror))) {
    throw new Error(`[glass] mirror must name a wharf in [wharves]; ${JSON.stringify(glass.mirror)} is not one`);
  }
  return glass;
}
export const DEFAULT_WAIT: WaitConfig = { baseTimeoutSecs: 900, baseRepeats: 3, maxTimeoutSecs: 14400 };

export const DEFAULT_WATCH: WatchConfig = { stallSecs: 300, maxForksPerCycle: 3, autoRepair: true, conflicts: true, checks: true, reviews: true, maxRepairsPerPr: 2, maxRepairsWithoutProgress: 2, repairSettleSecs: 600, repairCooldownSecs: 0, repairTrapWaitSecs: 600 };
export const DEFAULT_REPAIRS: RepairsConfig = { mergeWhenGreenSettleSecs: 120 };

export const DEFAULT_LIMITS: LimitsConfig = {
  maxConcurrent: 2,
  choreConcurrent: 1,
  wedgeThresholdSecs: 600,
  maxRestartAttempts: 2,
  wallClockSecs: 3600,
  questionWaitSecs: 86400,
  slotMaxAgeSecs: 2700,
  pushEarly: true,
  draftPr: true,
  checkpointOnStop: true,
  backgroundWaitSecs: 1800,
  exitGraceSecs: 30,
  choreRetentionDays: 7,
  runRetentionDays: 14,
  recordRetentionDays: 30,
  attachmentMaxBytes: 25 * 1024 * 1024,
  retentionDays: 0,
  minFreeGB: 0,
  cacheMinFreeGB: 50,
  reuseWorktree: true,
  releaseOnMerge: false,
};

export const DEFAULT_REBUILD_DIRS: readonly string[] = ['node_modules', '.next', '.turbo', 'dist', '.gradle', '*DerivedData'];

function safeDeletionGlobs(cacheDirs: unknown): cacheDirs is string[] {
  return Array.isArray(cacheDirs) && cacheDirs.every((glob) => typeof glob === 'string' && validCacheGlob(glob));
}

function withConfigPath<T>(parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)} in ${configPath()}`);
  }
}

export function configPath(): string {
  return path.join(lobstahHome(), 'config.toml');
}

function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

export function loadConfig(): Config {
  const file = configPath();
  const raw = fs.existsSync(file) ? (parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  const questionWaitSecs = (raw.limits as Partial<LimitsConfig> | undefined)?.questionWaitSecs;
  if (questionWaitSecs !== undefined && (typeof questionWaitSecs !== 'number' || !Number.isFinite(questionWaitSecs) || questionWaitSecs < 0)) throw new Error('[limits].questionWaitSecs must be a non-negative number');

  const cull = raw.cull as { worktreeRoots?: unknown; releasedRefDays?: unknown } | undefined;
  if (cull !== undefined && (!cull || typeof cull !== 'object' || Array.isArray(cull))) throw new Error('[cull] must be a table');
  if (cull?.worktreeRoots !== undefined && (!Array.isArray(cull.worktreeRoots) || cull.worktreeRoots.some((root) => typeof root !== 'string' || !root.trim() || (!path.isAbsolute(root) && !root.startsWith('~/'))))) {
    throw new Error('[cull].worktreeRoots must contain absolute paths or paths starting with ~/');
  }
  const releasedRefDays = cull?.releasedRefDays ?? DEFAULT_RELEASED_REF_DAYS;
  if (typeof releasedRefDays !== 'number' || !Number.isFinite(releasedRefDays) || releasedRefDays < 0)
    throw new Error('[cull].releasedRefDays must be a non-negative number');
  const cacheMinFreeGB = (raw.limits as Partial<LimitsConfig> | undefined)?.cacheMinFreeGB ?? DEFAULT_LIMITS.cacheMinFreeGB;
  if (typeof cacheMinFreeGB !== 'number' || !Number.isFinite(cacheMinFreeGB) || cacheMinFreeGB < 0)
    throw new Error('[limits].cacheMinFreeGB must be a non-negative number');
  const recordRetentionDays = (raw.limits as Partial<LimitsConfig> | undefined)?.recordRetentionDays ?? DEFAULT_LIMITS.recordRetentionDays;
  if (typeof recordRetentionDays !== 'number' || !Number.isFinite(recordRetentionDays) || recordRetentionDays < 0)
    throw new Error('[limits].recordRetentionDays must be a non-negative number');
  const slotMaxAgeSecs = (raw.limits as Partial<LimitsConfig> | undefined)?.slotMaxAgeSecs ?? DEFAULT_LIMITS.slotMaxAgeSecs;
  if (typeof slotMaxAgeSecs !== 'number' || !Number.isFinite(slotMaxAgeSecs) || slotMaxAgeSecs < 0)
    throw new Error('[limits].slotMaxAgeSecs must be a non-negative number');
  const petOpen = (raw.pet as Partial<PetConfig> | undefined)?.open ?? 'tab';
  if (!['tab', 'app', 'helm'].includes(petOpen)) throw new Error(`[pet].open must be "tab", "app", or "helm" in ${configPath()}`);
  const watch = { ...DEFAULT_WATCH, ...((raw.watch as Partial<WatchConfig>) ?? {}) };
  const repairs: RepairsConfig = { ...DEFAULT_REPAIRS, ...((raw.repairs as Partial<RepairsConfig>) ?? {}) };
  if (typeof repairs.mergeWhenGreenSettleSecs !== 'number' || !Number.isFinite(repairs.mergeWhenGreenSettleSecs) || repairs.mergeWhenGreenSettleSecs < 0)
    throw new Error(`[repairs].mergeWhenGreenSettleSecs must be a non-negative number in ${configPath()}`);
  if (typeof watch.reviews !== 'boolean') throw new Error(`[watch].reviews must be true or false in ${configPath()}`);
  const helm = { ...DEFAULT_HELM, ...((raw.helm as Partial<HelmConfig>) ?? {}) };
  if (helm.chat !== 'full' && helm.chat !== 'brief') throw new Error('[helm].chat must be "full" or "brief"');
  for (const key of ['briefTodoLimit', 'goalsNudgeSecs', 'passIntervalSecs'] as const) {
    if (typeof helm[key] !== 'number' || !Number.isSafeInteger(helm[key]) || helm[key] < 0)
      throw new Error(`[helm].${key} must be a non-negative whole number in ${configPath()}`);
  }
  const wait = { ...DEFAULT_WAIT, ...((raw.wait as Partial<WaitConfig>) ?? {}) };
  for (const key of ['baseTimeoutSecs', 'baseRepeats', 'maxTimeoutSecs'] as const) {
    if (typeof wait[key] !== 'number' || !Number.isSafeInteger(wait[key]) || wait[key] <= 0)
      throw new Error(`[wait].${key} must be a positive whole number in ${configPath()}`);
  }
  if (wait.maxTimeoutSecs < wait.baseTimeoutSecs) throw new Error(`[wait].maxTimeoutSecs must be at least baseTimeoutSecs in ${configPath()}`);
  if (helm.timezone !== undefined) {
    if (typeof helm.timezone !== 'string' || !helm.timezone.trim()) throw new Error('[helm].timezone must be an IANA timezone');
    try { new Intl.DateTimeFormat('en', { timeZone: helm.timezone }); }
    catch { throw new Error('[helm].timezone must be an IANA timezone'); }
  }
  for (const key of ['queuedNoticeSecs', 'choreQueuedNoticeSecs', 'stalledNoticeSecs', 'idleWorkingNoticeSecs', 'todoStaleDays'] as const) {
    if (typeof helm[key] !== 'number' || !Number.isFinite(helm[key]) || helm[key] < 0) {
      throw new Error(`[helm].${key} must be a non-negative number in ${configPath()}`);
    }
  }
  if (typeof watch.repairCooldownSecs !== 'number' || !Number.isFinite(watch.repairCooldownSecs) || watch.repairCooldownSecs < 0) {
    throw new Error(`[watch].repairCooldownSecs must be a non-negative number in ${configPath()}`);
  }
  if (typeof watch.stallSecs !== 'number' || !Number.isFinite(watch.stallSecs) || watch.stallSecs < 0) {
    throw new Error(`[watch].stallSecs must be a non-negative number in ${configPath()}`);
  }
  const readySettleSecs = raw.readySettleSecs ?? 600;
  if (typeof readySettleSecs !== 'number' || !Number.isFinite(readySettleSecs) || readySettleSecs < 0) {
    throw new Error(`readySettleSecs must be a non-negative number in ${configPath()}`);
  }
  const reposRaw = (raw.repos ?? {}) as Record<string, Record<string, unknown>>;
  refuseMoved(raw, reposRaw);
  const repos: Record<string, RepoConfig> = {};
  for (const [key, r] of Object.entries(reposRaw)) {
    if (r.cacheDirs !== undefined && !safeDeletionGlobs(r.cacheDirs))
      throw new Error(`[repos.${key}].cacheDirs must be relative globs inside the worktree, without .. or absolute paths`);
    if (r.ignoreDirty !== undefined && (!Array.isArray(r.ignoreDirty) || r.ignoreDirty.some((file) => typeof file !== 'string' || !validIgnoreDirtyPath(file))))
      throw new Error(`[repos.${key}].ignoreDirty must be a list of repo-relative files or directories, without globs, .. or Git metadata`);
    if (r.generated !== undefined && !safeDeletionGlobs(r.generated))
      throw new Error(`[repos.${key}].generated must be relative globs inside the worktree, without .. or absolute paths`);
    if (r.rebuildDirs !== undefined && (!Array.isArray(r.rebuildDirs) || r.rebuildDirs.some((name) => typeof name !== 'string' || !validDirectoryName(name))))
      throw new Error(`[repos.${key}].rebuildDirs must be a list of directory names, without / or Git metadata`);
    if (r.traps !== undefined && (typeof r.traps !== 'number' || !Number.isSafeInteger(r.traps) || r.traps < 0)) {
      throw new Error(`[repos.${key}].traps must be a non-negative whole number`);
    }
    if (r.reviewTool !== undefined && !validReviewTool(r.reviewTool)) throw new Error(`[repos.${key}].reviewTool must be github, graphite, linear, linear-app, or an HTTPS template with {owner}, {repo}, {number}`);
    repos[key] = {
      path: expandHome(String(r.path ?? '')),
      ...(r.traps !== undefined ? { traps: r.traps as number } : {}),
      ...(r.reviewTool !== undefined ? { reviewTool: r.reviewTool as string } : {}),
      origin: r.origin ? String(r.origin) : undefined,
      trunk: String(r.trunk ?? 'main'),
      setup: Array.isArray(r.setup) ? r.setup.map(String) : undefined,
      cacheDirs: r.cacheDirs as string[] | undefined,
      caches: parseRepoCaches(r.caches, key),
      env: (r.env as Record<string, string>) ?? undefined,
      harness: parseHarness(r.harness, `[repos.${key}.harness]`),
      pickup: r.pickup === undefined ? undefined : Boolean(r.pickup),
      scratch: Array.isArray(r.scratch) ? r.scratch.map(String) : undefined,
      ignoreDirty: r.ignoreDirty as string[] | undefined,
      generated: r.generated as string[] | undefined,
      rebuildDirs: r.rebuildDirs as string[] | undefined,
      pushEarly: r.pushEarly === undefined ? undefined : Boolean(r.pushEarly),
      draftPr: r.draftPr === undefined ? undefined : Boolean(r.draftPr),
      checkpointOnStop: r.checkpointOnStop === undefined ? undefined : Boolean(r.checkpointOnStop),
      ...(r.mergeMethod !== undefined ? { mergeMethod: parseMergeMethod(r.mergeMethod, key) } : {}),
      humanGateChecks: Array.isArray(r.humanGateChecks) ? r.humanGateChecks.map(String).filter(Boolean) : undefined,
      ...(parseBriefHooks((r.hooks as Record<string, unknown> | undefined)?.brief) ? { hooks: { brief: parseBriefHooks((r.hooks as Record<string, unknown>).brief) } } : {}),
      poolKeep: Array.isArray(r.poolKeep) ? r.poolKeep.map(String).filter(Boolean) : undefined,
    };
  }
  const groundsRaw = (raw.grounds ?? {}) as Record<string, Record<string, unknown>>;
  const wharves: Record<string, import('./backend-model.js').BackendLocation> = {};
  const wharfRemoteAnswers: Record<string, boolean> = {};
  for (const [name, value] of Object.entries((raw.wharves ?? {}) as Record<string, Record<string, unknown>>)) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error('invalid wharf name');
    const { remoteAnswers, ...location } = value;
    wharves[name] = parseBackendLocation({ ...location, kind: 'wharf' })!;
    if (remoteAnswers !== undefined && typeof remoteAnswers !== 'boolean') throw new Error(`wharves.${name}.remoteAnswers must be true or false`);
    wharfRemoteAnswers[name] = remoteAnswers !== false;
  }
  const grounds: Record<string, GroundsConfig> = {};
  for (const [key, g] of Object.entries(groundsRaw)) {
    if (g.wharf !== undefined && (typeof g.wharf !== 'string' || !wharves[g.wharf])) throw new Error(`grounds ${key}: unknown wharf`);
    grounds[key] = { repos: Array.isArray(g.repos) ? g.repos.map(String) : [], ...(g.wharf ? { wharf: String(g.wharf) } : {}) };
  }
  return {
    repos,
    harness: parseHarness(raw.harness, '[harness]') ?? {},
    limits: { ...DEFAULT_LIMITS, ...((raw.limits as Partial<LimitsConfig>) ?? {}) },
    cull: { worktreeRoots: (cull?.worktreeRoots as string[] | undefined) ?? [], releasedRefDays },
    soak: parseSoak(raw.soak),
    codex: parseCodex(raw.codex),
    heavy: parseHeavy(raw.heavy),
    helm,
    wait,
    glass: glassConfig(raw.glass, wharves),
    pet: { open: petOpen },
    watch,
    repairs,
    grounds,
    wharves,
    wharfRemoteAnswers,
    pools: parsePools(raw.pools, repos),
    devices: parseDevicePool(raw.devices),
    traps: parseConfiguredTraps(raw.traps, grounds),
    hooks: parseHooks(raw.hooks),
    remindSecs: raw.remindSecs !== undefined ? Number(raw.remindSecs) : undefined,
    readySettleSecs,
    attentionKinds: parseAttentionKinds(raw.attentionKinds ?? ((raw.reviews as { enabled?: boolean } | undefined)?.enabled ? [...DEFAULT_ATTENTION_KINDS, 'review', 'review:rereview', 'published'] : undefined)),
    reviews: withConfigPath(() => parseReviews(raw.reviews, reposRaw)),
    permissions: withConfigPath(() => parsePermissions(raw.permissions)),
  };
}

export interface ResolvedDispatch {
  harness: string;
  codexCliPath?: string;
  codexSandbox?: CodexHeadlessSandbox;
  model?: string;
  effort?: string;
  limits: DispatchLimits;
  env: Record<string, string>;
  flags: string[];
}

export function resolveDispatch(d: Descriptor, cfg: Config): ResolvedDispatch {
  if (d.target || !d.repo) throw new Error('configured trap work cannot launch headless');
  const repo = cfg.repos[d.repo];
  if (!repo) throw new Error(`unknown repo key "${d.repo}" — add it to ${configPath()}`);
  const rh = repo.harness ?? {};
  const gh = cfg.harness;
  const harness = d.harness ?? rh.default ?? gh.default ?? 'claude';
  return {
    harness,
    ...(harness === 'codex' ? {
      codexSandbox: rh.codex?.headless_sandbox ?? gh.codex?.headless_sandbox ?? 'workspace-write',
      codexCliPath: rh.codex?.cli_path ?? gh.codex?.cli_path,
    } : {}),
    model: d.model ?? (harness === 'codex' ? rh.codex?.headless_model ?? gh.codex?.headless_model : undefined) ?? rh.model ?? gh.model,
    effort: d.effort ?? rh.effort ?? gh.effort,
    limits: {
      wallClockSecs: cfg.limits.wallClockSecs,
      ...(d.limits ?? {}),
    },
    env: { ...(repo.env ?? {}), ...(d.env ?? {}) },
    flags: d.flags ?? [],
  };
}
