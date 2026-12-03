import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lobstahHome } from './paths.js';
import { withDirLock } from './dir-lock.js';
import { REPO_PLACEHOLDER_OPEN, alwaysScope, checkoutRoots, locateInRepo, normaliseCommand } from './grant-scope.js';
import type { CheckoutRoot } from './grant-scope.js';

export type GrantHarness = 'claude' | 'codex' | 'any';
export type GrantMode = 'once' | 'always' | 'session' | 'intent';

export interface IntentPattern {
  kind: 'command' | 'tool' | 'path';
  pattern: string;
}

export interface GrantIntent {
  text: string;
  patterns: IntentPattern[];
}

export const ONCE_TTL_MS = 60 * 60 * 1000;

export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch'] as const;

export interface Grant {
  id: string;
  at: string;
  by: string;
  harness: GrantHarness;
  mode: GrantMode;
  command?: string;
  match?: 'exact' | 'prefix';
  path?: string;
  repo?: string;
  trap?: string;
  dispatch?: string;
  expiresAt?: string;
  session?: string;
  tools?: string;
  hosts?: string[];
  reason?: string;
  intent?: GrantIntent;
  audit?: Array<{ tool: string; at: string; hosts?: string[] }>;
  callIds?: string[];
  uses: number;
  lastUsedAt?: string;
  revokedAt?: string;
  revokedBy?: string;
}

export interface GrantInput {
  intent?: GrantIntent;
  repo?: string;
  session?: string;
  tools?: string;
  hosts?: string[];
  reason?: string;
  command?: string;
  match?: 'exact' | 'prefix';
  path?: string;
  mode: GrantMode;
  harness?: GrantHarness;
  by: string;
  trap?: string;
  dispatch?: string;
  expiresAt?: string;
}

export interface GrantRequest {
  harness: 'claude' | 'codex';
  tool: string;
  session?: string;
  input?: Record<string, unknown>;
  cwd?: string;
  command?: string;
  path?: string;
  trap?: string;
  repo?: string;
}

type LedgerEvent =
  | ({ type: 'grant' } & Omit<Grant, 'uses' | 'lastUsedAt' | 'revokedAt' | 'revokedBy'>)
  | { type: 'use'; id: string; at: string; session?: string; tool?: string; hosts?: string[]; callId?: string }
  | { type: 'revoke'; id: string; at: string; by: string };

export class GrantError extends Error {}

export function grantsDir(): string {
  return path.join(lobstahHome(), 'grants');
}

function ledgerPath(): string {
  return path.join(grantsDir(), 'ledger.jsonl');
}

function headPath(): string {
  return path.join(grantsDir(), 'head');
}

const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');

export interface Ledger {
  grants: Grant[];
  intact: boolean;
  problem?: string;
  head: string;
}

export function readLedger(): Ledger {
  let text = '';
  try {
    text = fs.readFileSync(ledgerPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { grants: [], intact: true, head: '' };
    throw err;
  }
  const byId = new Map<string, Grant>();
  let head = '';
  const lines = text.split('\n').filter((l) => l.length > 0);
  for (const [n, line] of lines.entries()) {
    let ev: LedgerEvent & { prev?: unknown };
    try {
      ev = JSON.parse(line) as LedgerEvent & { prev?: unknown };
    } catch {
      return { grants: [...byId.values()], intact: false, problem: `line ${n + 1} is not JSON`, head };
    }
    if (ev.prev !== head)
      return { grants: [...byId.values()], intact: false, problem: `line ${n + 1} does not follow the line before it`, head };
    head = sha(line);
    if (ev.type === 'grant') {
      const { type: _type, prev: _prev, ...grant } = ev as LedgerEvent & { type: 'grant'; prev?: unknown };
      byId.set(grant.id, { ...grant, uses: 0 });
    } else if (ev.type === 'use') {
      const g = byId.get(ev.id);
      if (g) {
        Object.assign(g, { uses: g.uses + 1, lastUsedAt: ev.at });
        if (ev.tool)
          g.audit = [...(g.audit ?? []), { tool: ev.tool, at: ev.at, ...(ev.hosts?.length ? { hosts: ev.hosts } : {}) }].slice(-20);
        if (ev.callId) g.callIds = [...(g.callIds ?? []), ev.callId].slice(-50);
      }
    } else if (ev.type === 'revoke') {
      const g = byId.get(ev.id);
      if (g && !g.revokedAt) Object.assign(g, { revokedAt: ev.at, revokedBy: ev.by });
    }
  }
  let recorded = '';
  try {
    recorded = fs.readFileSync(headPath(), 'utf8').trim();
  } catch {
  }
  if (recorded !== head) return { grants: [...byId.values()], intact: false, problem: 'the last line is not the one last written', head };
  return { grants: [...byId.values()], intact: true, head };
}

function withLock<T>(fn: () => T): T {
  fs.mkdirSync(grantsDir(), { recursive: true, mode: 0o700 });
  const ledgerLockWaitMs = 5000;
  return withDirLock(path.join(grantsDir(), 'ledger.lock'), fn, {
    staleMs: ledgerLockWaitMs,
    waitMs: ledgerLockWaitMs,
    pauseMs: 20,
    busy: () => new GrantError('the grants ledger is locked; try again'),
  });
}

function append(head: string, ev: LedgerEvent): void {
  const line = JSON.stringify({ ...ev, prev: head });
  fs.appendFileSync(ledgerPath(), `${line}\n`, { mode: 0o600 });
  const tmp = `${headPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${sha(line)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, headPath());
}

export function grantActive(g: Grant, now = Date.now()): boolean {
  if (g.revokedAt) return false;
  if (g.mode === 'once' && g.uses > 0) return false;
  if (g.expiresAt && Date.parse(g.expiresAt) <= now) return false;
  return true;
}

const SHELL_JOINERS = /[;&|`\n\r<>]|\$\(/;

export function commandGrantScope(raw: string): { command: string; match: 'exact' | 'prefix' } {
  const command = raw.trim();
  const exact = { command, match: 'exact' as const };
  if (SHELL_JOINERS.test(command)) return exact;
  const words = command.split(/\s+/);
  if (
    words[0] === 'lobstah' &&
    (['grant', 'permissions'].includes(words[1] ?? '') || (words[1] === 'trap' && ['grant', 'bypass'].includes(words[2] ?? '')))
  )
    return exact;
  let count = 2;
  if (words[0] === 'npx' || words[0] === 'pnpx') {
    if (!['wrangler', 'vitest', 'playwright', 'tsc'].includes(words[1] ?? '')) return exact;
    count = words[1] === 'tsc' ? 2 : 3;
  } else if (!['ume', 'git', 'pnpm', 'npm', 'yarn', 'bun', 'wrangler', 'gh', 'lobstah'].includes(words[0]!)) return exact;
  if ((words[0] === 'pnpm' || words[0] === 'npm' || words[0] === 'bun') && ['run', 'exec', 'dlx'].includes(words[1] ?? '')) count = 3;
  if ((words[0] === 'git' && ['remote', 'worktree', 'submodule', 'stash'].includes(words[1] ?? '')) || words[0] === 'gh') count = 3;
  if (words[0] === 'ume' && ['intents', 'work', 'theme', 'sdk', 'hooks', 'local', 'skill', 'agent'].includes(words[1] ?? '')) count = 3;
  if (
    ['exec', 'dlx'].includes(words[1] ?? '') &&
    ['node', 'python', 'python3', 'sh', 'bash', 'zsh', 'ruby', 'perl', 'deno', 'tsx', 'ts-node'].includes(words[2] ?? '')
  )
    return exact;
  if (words.length < count || words.slice(0, count).some((w) => !/^[A-Za-z0-9_.-]+$/.test(w) || w.startsWith('-'))) return exact;
  if (words.includes('--dry-run')) {
    const dryRunStaysInPrefix = words[count] === '--dry-run';
    if (!dryRunStaysInPrefix) return exact;
    count++;
  }
  const prefix = words.slice(0, count).join(' ');
  const literalPrefixCoversCall = command === prefix || command.startsWith(`${prefix} `);
  if (!literalPrefixCoversCall) return exact;
  return { command: prefix, match: 'prefix' };
}

function laterFlagMayNegateDryRun(granted: string, rest: string): boolean {
  return /(?:^|\s)--dry-run(?:\s|$)/.test(granted) && /--(?:no-?)?dry[-_]?run\b/i.test(rest);
}

function normalisePath(p: string): string {
  const resolved = path.resolve(p);
  return p.endsWith('/') || p.endsWith(path.sep) ? `${resolved}${path.sep}` : resolved;
}

function pathCovers(want: string, have: string, sep: string): boolean {
  return want.endsWith(sep) ? have.startsWith(want) : have === want;
}

export function grantCovers(g: Grant, req: GrantRequest, roots: readonly CheckoutRoot[] = checkoutRoots()): boolean {
  if (g.mode === 'session') return sessionGrantCovers(g, req);
  if (g.mode === 'intent') return intentGrantCovers(g, req, roots);
  if (g.mode === 'once' && g.session !== undefined) return sessionCommandGrantCovers(g, req);
  if (req.session) return false;
  if (req.session && g.session && req.session !== g.session) return false;
  if (g.harness !== 'any' && g.harness !== req.harness) return false;
  if (g.trap && g.trap !== req.trap) return false;
  if (g.tools !== undefined && g.command === undefined && g.path === undefined) return g.mode === 'always' && standingToolCovers(g, req);
  const widen = g.mode === 'always';
  if (g.command !== undefined) {
    let cmd = req.command?.trim();
    if (!cmd) return grantedToolCallCovers(g.command, req, widen ? roots : []);
    let want = g.command.trim();
    if (widen) {
      const spellsOutGrantNotation = cmd.includes(REPO_PLACEHOLDER_OPEN);
      if (spellsOutGrantNotation) return false;
      cmd = normaliseCommand(cmd, roots);
      want = normaliseCommand(want, roots);
    }
    if (cmd === want) return true;
    if (g.match !== 'prefix' || !cmd.startsWith(`${want} `)) return false;
    const rest = cmd.slice(want.length);
    if (laterFlagMayNegateDryRun(want, rest)) return false;
    return !SHELL_JOINERS.test(rest);
  }
  if (g.path !== undefined) {
    if (!(WRITE_TOOLS as readonly string[]).includes(req.tool) || !req.path) return false;
    if (widen) {
      const dir = g.path.endsWith('/') || g.path.endsWith(path.sep);
      const legacyAbsoluteGrant = path.isAbsolute(g.path);
      const scope =
        g.repo !== undefined
          ? { repo: g.repo, rel: g.path.replace(/\/$/, '') }
          : legacyAbsoluteGrant
            ? locateInRepo(g.path, roots)
            : undefined;
      if (scope && scope.rel !== '') {
        const at = locateInRepo(req.path, roots);
        if (!at || at.repo !== scope.repo) return false;
        return pathCovers(scope.rel + (dir ? '/' : ''), at.rel, '/');
      }
      if (g.repo !== undefined) return false;
    }
    return pathCovers(normalisePath(g.path), normalisePath(req.path), path.sep);
  }
  return false;
}

interface GrantedToolCall {
  tool: string;
  input: unknown;
}

interface ConnectorToolName {
  server: string;
  tool: string;
}

const GRANTED_TOOL_CALL = /^(mcp__[A-Za-z0-9_.-]+)\(([\s\S]*)\)$/;

function parseGrantedToolCall(command: string): GrantedToolCall | undefined {
  const match = GRANTED_TOOL_CALL.exec(command.trim());
  if (!match) return undefined;
  try {
    return { tool: match[1]!, input: JSON.parse(match[2]!) };
  } catch {
    return undefined;
  }
}

function connectorToolName(tool: string): ConnectorToolName | undefined {
  const [prefix, server, ...toolWords] = tool.split('__');
  if (prefix !== 'mcp' || !server || toolWords.length === 0) return undefined;
  return { server, tool: toolWords.join('_') };
}

function sameConnectorTool(granted: string, called: string): boolean {
  const grantedName = connectorToolName(granted);
  const calledName = connectorToolName(called);
  return !!grantedName && !!calledName && grantedName.server === calledName.server && grantedName.tool === calledName.tool;
}

function grantedToolCallCovers(grantedCommand: string, req: GrantRequest, roots: readonly CheckoutRoot[]): boolean {
  const granted = parseGrantedToolCall(grantedCommand);
  if (!granted || req.input === undefined || !sameConnectorTool(granted.tool, req.tool)) return false;
  const calledInput: unknown = roots.length ? JSON.parse(normaliseCommand(JSON.stringify(req.input), roots)) : req.input;
  return isDeepStrictEqual(granted.input, calledInput);
}

const RUNS_ANYTHING = new Set([
  'sh', 'bash', 'zsh', 'fish', 'dash', 'node', 'python', 'python3', 'ruby', 'perl', 'php', 'deno', 'tsx', 'ts-node',
  'eval', 'exec', 'source', 'sudo', 'su', 'env', 'xargs', 'nohup', 'command', 'time', 'timeout', 'osascript', 'powershell', 'pwsh', 'cmd',
]);
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'pnpm', 'npm', 'yarn', 'bun', 'bunx']);
const PACKAGE_RUNNER_VERBS = new Set(['exec', 'dlx', 'run', 'x']);
const PROTECTED_PATH = /(?:^|\/)(?:\.git|\.husky|\.claude|\.codex|\.lobstah)(?:\/|$)/i;
const INTENT_TEXT_MAX = 300;
const INTENT_PATTERNS_MAX = 12;

export function parseIntentPattern(raw: string): IntentPattern {
  const text = raw.trim();
  if (text.startsWith('tool:')) return { kind: 'tool', pattern: text.slice('tool:'.length).trim() };
  if (text.startsWith('path:')) return { kind: 'path', pattern: text.slice('path:'.length).trim() };
  return { kind: 'command', pattern: text };
}

export function intentPatternText(pattern: IntentPattern): string {
  return pattern.kind === 'command' ? pattern.pattern : `${pattern.kind}:${pattern.pattern}`;
}

function validateCommandPattern(pattern: string): void {
  if (SHELL_JOINERS.test(pattern)) throw new GrantError(`pattern \`${pattern}\` has shell syntax (;, &, |, a redirect or a subshell), which a pattern never covers`);
  const words = pattern.split(/\s+/);
  if (words.length < 2) throw new GrantError(`pattern \`${pattern}\` is one word, which allows everything it can do: name the subcommand too`);
  const literal = words.filter((word) => !word.includes('*'));
  if (words[0]!.includes('*') || literal.length < 2) throw new GrantError(`pattern \`${pattern}\` must start with a literal word and name at least two`);
  const runner = words[0]!.split('/').at(-1)!;
  if (literal.some((word) => RUNS_ANYTHING.has(word.split('/').at(-1)!))) {
    throw new GrantError(`pattern \`${pattern}\` names a command that runs anything`);
  }
  const afterRunner = PACKAGE_RUNNERS.has(runner) ? words.slice(1).find((word) => !PACKAGE_RUNNER_VERBS.has(word) && !word.startsWith('-')) : undefined;
  if (afterRunner !== undefined && afterRunner.includes('*')) throw new GrantError(`pattern \`${pattern}\` lets a glob choose what the package runner runs`);
  if (runner === 'lobstah' && ['grant', 'grants', 'revoke', 'permissions', 'trap'].includes(words[1]!)) {
    throw new GrantError(`pattern \`${pattern}\` would let a trap change its own permissions`);
  }
  if (pattern.includes('*') && /--dry-run/.test(pattern)) throw new GrantError(`pattern \`${pattern}\` is a glob on a dry run: it could also cover the real run`);
}

function validatePathPattern(pattern: string): void {
  const relative = pattern.replace(/\\/g, '/');
  if (!relative || path.isAbsolute(pattern) || /^[A-Za-z]:/.test(relative) || relative.startsWith('~') || relative.split('/').includes('..')) {
    throw new GrantError(`path pattern \`${pattern}\` must be relative to the repo, inside it`);
  }
  if (!/[A-Za-z0-9]/.test(relative)) throw new GrantError(`path pattern \`${pattern}\` covers the whole repo: name a directory`);
  if (PROTECTED_PATH.test(relative)) throw new GrantError(`path pattern \`${pattern}\` covers files that run code or hold configuration`);
}

function validateToolPattern(pattern: string): void {
  if (!TOOL_GLOB.test(pattern) || !/^[A-Za-z0-9_.-]{3}/.test(pattern)) throw new GrantError(`tool pattern \`${pattern}\` must start with a name`);
  if (SHELL_TOOL_GLOB.test(pattern) || [...SHELL_TOOLS, ...WRITE_TOOLS].some((tool) => toolGlobMatches(pattern, tool))) {
    throw new GrantError(`tool pattern \`${pattern}\` names a shell or file tool: give a command or path pattern instead`);
  }
}

export function validateIntent(intent: GrantIntent): GrantIntent {
  const text = intent.text.replace(/\s+/g, ' ').trim();
  if (!text) throw new GrantError('an intent needs a sentence saying what it covers');
  if (text.length > INTENT_TEXT_MAX) throw new GrantError(`an intent is at most ${INTENT_TEXT_MAX} characters`);
  if (intent.patterns.length === 0) throw new GrantError('an intent needs at least one pattern: the patterns are what it allows');
  if (intent.patterns.length > INTENT_PATTERNS_MAX) throw new GrantError(`an intent has at most ${INTENT_PATTERNS_MAX} patterns`);
  const patterns = intent.patterns.map((item) => ({ kind: item.kind, pattern: item.pattern.trim() }));
  for (const { kind, pattern } of patterns) {
    if (kind === 'command') validateCommandPattern(pattern);
    else if (kind === 'path') validatePathPattern(pattern);
    else validateToolPattern(pattern);
  }
  return { text, patterns };
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pathGlobMatches(glob: string, text: string): boolean {
  return new RegExp(`^${glob.split('*').map(escapeRegExp).join('[\\s\\S]*')}$`).test(text);
}

function commandGlobMatches(glob: string, command: string): boolean {
  const parts = glob.split('*');
  const last = parts.pop()!;
  let body = parts.map((part) => `${escapeRegExp(part)}\\S*`).join('');
  if (last === '') {
    const before = parts.join('*');
    const openQuote = ['"', "'"].find((quote) => (before.split(quote).length - 1) % 2 === 1);
    const stem = parts.slice(0, -1).map((part) => `${escapeRegExp(part)}\\S*`).join('') + escapeRegExp(parts.at(-1)!);
    body = stem + (openQuote ? `[^${openQuote}]*${openQuote}` : '[\\s\\S]*');
  } else {
    body += `${escapeRegExp(last)}(?: [\\s\\S]*)?`;
  }
  return new RegExp(`^${body}$`).test(command);
}

function intentPatternCovers(item: IntentPattern, req: GrantRequest, roots: readonly CheckoutRoot[]): boolean {
  if (item.kind === 'command') {
    const command = req.command?.trim();
    if (!command || SHELL_JOINERS.test(command)) return false;
    if (item.pattern.includes('*')) return commandGlobMatches(item.pattern, command);
    if (command === item.pattern) return true;
    if (!command.startsWith(`${item.pattern} `)) return false;
    return !laterFlagMayNegateDryRun(item.pattern, command.slice(item.pattern.length));
  }
  if (item.kind === 'path') {
    if (!req.path || !(WRITE_TOOLS as readonly string[]).includes(req.tool)) return false;
    const located = locateInRepo(req.path, roots);
    if (!located || (req.repo !== undefined && located.repo !== req.repo) || PROTECTED_PATH.test(located.rel)) return false;
    return item.pattern.endsWith('/') ? located.rel.startsWith(item.pattern) : pathGlobMatches(item.pattern, located.rel);
  }
  return req.command === undefined && req.path === undefined && toolGlobMatches(item.pattern, req.tool);
}

export function intentGrantCovers(g: Grant, req: GrantRequest, roots: readonly CheckoutRoot[] = checkoutRoots()): boolean {
  if (!g.intent || (g.harness !== 'any' && g.harness !== req.harness)) return false;
  const inScope = g.trap !== undefined ? req.trap === g.trap : g.repo !== undefined && req.repo === g.repo;
  if (!inScope || sessionGuarded(req)) return false;
  return g.intent.patterns.some((item) => intentPatternCovers(item, req, roots));
}

export function listGrants(opts: { all?: boolean; now?: number } = {}): { grants: Grant[]; intact: boolean; problem?: string } {
  const ledger = readLedger();
  const grants = ledger.grants.filter((g) => opts.all || grantActive(g, opts.now)).sort((a, b) => b.at.localeCompare(a.at));
  return { grants, intact: ledger.intact, ...(ledger.problem ? { problem: ledger.problem } : {}) };
}

export function addGrant(input: GrantInput, now = new Date(), roots: readonly CheckoutRoot[] = checkoutRoots()): Grant {
  const command = input.command?.trim();
  const target = input.path?.trim();
  if (input.mode === 'intent') {
    if (!input.intent) throw new GrantError('an intent grant needs an intent');
    if (!input.trap && !input.repo) throw new GrantError('an intent grant is scoped to a trap or a repo');
    if (input.expiresAt !== undefined && Number.isNaN(Date.parse(input.expiresAt))) throw new GrantError(`invalid expiry ${input.expiresAt}`);
    const grant: Grant = {
      id: `g-${crypto.randomBytes(4).toString('hex')}`,
      at: now.toISOString(),
      by: input.by,
      harness: input.harness ?? 'any',
      mode: 'intent',
      intent: validateIntent(input.intent),
      ...(input.trap ? { trap: input.trap } : { repo: input.repo! }),
      ...(input.dispatch ? { dispatch: input.dispatch } : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      uses: 0,
    };
    return withLock(() => {
      const ledger = readLedger();
      if (!ledger.intact) throw new GrantError(`the grants ledger is damaged (${ledger.problem}); nothing was written`);
      const { uses: _uses, ...rest } = grant;
      append(ledger.head, { type: 'grant', ...rest });
      return grant;
    });
  }
  if (input.mode === 'session') {
    const { expiresAt, hosts } = validateSessionGrant(input, now);
    const tool = input.tools!;
    const grant: Grant = {
      id: `g-${crypto.randomBytes(4).toString('hex')}`,
      at: now.toISOString(),
      by: input.by,
      harness: input.harness ?? 'any',
      mode: 'session',
      session: input.session,
      tools: tool,
      ...(command ? { command, match: 'prefix' } : {}),
      ...(hosts.length ? { hosts: [...new Set(hosts)] } : {}),
      ...(input.reason ? { reason: input.reason.slice(0, 1000) } : {}),
      ...(input.trap ? { trap: input.trap } : {}),
      expiresAt,
      uses: 0,
    };
    return withLock(() => {
      const ledger = readLedger();
      if (!ledger.intact) throw new GrantError('the grants ledger is damaged');
      const { uses: _u, ...rest } = grant;
      append(ledger.head, { type: 'grant', ...rest });
      return grant;
    });
  }
  if (input.mode === 'always' && input.tools !== undefined && !command && !target) {
    if (!TOOL_GLOB.test(input.tools) || !/[A-Za-z0-9]/.test(input.tools)) throw new GrantError('an exact tool name or tool glob is required');
    if (SHELL_TOOL_GLOB.test(input.tools) || [...SHELL_TOOLS, ...WRITE_TOOLS].some((t) => toolGlobMatches(input.tools!, t)))
      throw new GrantError('a shell or file tool is granted by its command or path, not by its name');
    const hosts = exactHosts(input.hosts ?? []);
    const grant: Grant = {
      id: `g-${crypto.randomBytes(4).toString('hex')}`,
      at: now.toISOString(),
      by: input.by,
      harness: input.harness ?? 'any',
      mode: 'always',
      tools: input.tools,
      ...(hosts.length ? { hosts: [...new Set(hosts)] } : {}),
      ...(input.reason ? { reason: input.reason.slice(0, 1000) } : {}),
      ...(input.dispatch ? { dispatch: input.dispatch } : {}),
      uses: 0,
    };
    return withLock(() => {
      const ledger = readLedger();
      if (!ledger.intact) throw new GrantError(`the grants ledger is damaged (${ledger.problem}); nothing was written`);
      const { uses: _uses, ...rest } = grant;
      append(ledger.head, { type: 'grant', ...rest });
      return grant;
    });
  }
  if (!command === !target) throw new GrantError('a grant names one command or one path');
  if (input.session !== undefined) {
    if (input.mode !== 'once' || !command || (input.match ?? 'exact') !== 'exact')
      throw new GrantError('a once-grant for a session names one exact command');
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(input.session)) throw new GrantError('a session command grant needs exactly one session id');
  }
  if (command && input.match === 'prefix' && SHELL_JOINERS.test(command)) {
    throw new GrantError('a prefix grant cannot contain shell syntax (;, &, |, a redirect or a subshell); grant the exact command instead');
  }
  if (input.expiresAt !== undefined && Number.isNaN(Date.parse(input.expiresAt))) throw new GrantError(`invalid expiry ${input.expiresAt}`);
  const expiresAt = input.expiresAt ?? (input.mode === 'once' ? new Date(now.getTime() + ONCE_TTL_MS).toISOString() : undefined);
  const exactPath = target ? path.resolve(target) + (target.endsWith('/') ? '/' : '') : undefined;
  let what: Pick<Grant, 'command' | 'match' | 'path' | 'repo'>;
  if (command) {
    what = { command: input.mode === 'always' ? normaliseCommand(command, roots) : command, match: input.match ?? 'exact' };
  } else if (input.mode === 'always') {
    const scoped = alwaysScope({ path: target! }, roots) as { path: string; repo?: string };
    what = { path: scoped.path, ...(scoped.repo ? { repo: scoped.repo } : {}) };
  } else {
    what = { path: exactPath! };
  }
  const grant: Grant = {
    id: `g-${crypto.randomBytes(4).toString('hex')}`,
    at: now.toISOString(),
    by: input.by,
    harness: input.harness ?? 'any',
    mode: input.mode,
    ...what,
    ...(input.session !== undefined ? { session: input.session } : {}),
    ...(input.trap ? { trap: input.trap } : {}),
    ...(input.dispatch ? { dispatch: input.dispatch } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    uses: 0,
  };
  return withLock(() => {
    const ledger = readLedger();
    if (!ledger.intact) throw new GrantError(`the grants ledger is damaged (${ledger.problem}); nothing was written`);
    const { uses: _uses, ...rest } = grant;
    append(ledger.head, { type: 'grant', ...rest });
    return grant;
  });
}

export function revokeGrant(id: string, by: string, now = new Date()): Grant {
  return withLock(() => {
    const ledger = readLedger();
    if (!ledger.intact) throw new GrantError(`the grants ledger is damaged (${ledger.problem}); nothing was written`);
    const g = ledger.grants.find((x) => x.id === id);
    if (!g) throw new GrantError(`no grant ${id}`);
    if (g.revokedAt) throw new GrantError(`grant ${id} was already revoked at ${g.revokedAt}`);
    append(ledger.head, { type: 'revoke', id, at: now.toISOString(), by });
    return { ...g, revokedAt: now.toISOString(), revokedBy: by };
  });
}

export function useGrant(req: GrantRequest, opts: { session?: string; now?: Date; callId?: string; only?: GrantMode } = {}): Grant | undefined {
  const now = opts.now ?? new Date();
  if (!fs.existsSync(ledgerPath())) return undefined;
  const roots = checkoutRoots();
  return withLock(() => {
    const ledger = readLedger();
    if (!ledger.intact) return undefined;
    const alwaysGrantsFirstSoOnceGrantsAreNotSpent = (a: Grant, b: Grant) => (a.mode === b.mode ? 0 : a.mode === 'always' ? -1 : 1);
    const covering = ledger.grants
      .filter((g) => (!opts.only || g.mode === opts.only) && grantActive(g, now.getTime()) && grantCovers(g, req, roots))
      .sort(alwaysGrantsFirstSoOnceGrantsAreNotSpent);
    const g = covering[0];
    if (!g) return undefined;
    if (opts.callId && g.callIds?.includes(opts.callId)) return g;
    append(ledger.head, {
      type: 'use',
      id: g.id,
      at: now.toISOString(),
      ...(opts.session ? { session: opts.session } : {}),
      ...(g.mode === 'session' || g.mode === 'intent' || g.tools !== undefined
        ? { tool: req.tool, hosts: toolHosts(req.input ?? {}).hosts, ...(opts.callId ? { callId: opts.callId } : {}) }
        : {}),
    });
    return { ...g, uses: g.uses + 1, lastUsedAt: now.toISOString() };
  });
}

export function toolHosts(input: Record<string, unknown>): { hosts: string[]; invalid: boolean } {
  const hosts = new Set<string>();
  let invalid = false;
  let count = 0;
  const walk = (value: unknown, key = '', depth = 0): void => {
    if (++count > 10000 || depth > 20) {
      invalid = true;
      return;
    }
    if (typeof value === 'string') {
      if (/^(?:https?|file|ftp):\/\//i.test(value) || /^(?:url|uri)$/i.test(key)) {
        try {
          const u = new URL(value);
          if (!['http:', 'https:'].includes(u.protocol)) invalid = true;
          else hosts.add(u.hostname.toLowerCase().replace(/\.$/, ''));
        } catch {
          invalid = true;
        }
      }
    } else if (Array.isArray(value)) value.forEach((x) => walk(x, key, depth + 1));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => walk(v, k, depth + 1));
  };
  walk(input);
  return { hosts: [...hosts], invalid };
}

export function sessionGuarded(req: GrantRequest): boolean {
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(req.input ?? {});
  if (req.command) strings.push(req.command);
  if (req.path) strings.push(req.path);
  const text = strings.join('\n').replace(/\\/g, '/');
  if (/\blobstah\b[^\n;|&]*\bgrants?\b/i.test(text)) return true;
  const protectedText =
    /(?:^|[/\s'"~])\.(?:claude|codex)\/(?:settings(?:\.local)?\.json|config\.toml|hooks(?:\.json|\/)|rules\/)|\.lobstah\/(?:grants(?:\/|$)|config\.toml)/i;
  if (protectedText.test(text) || text.includes(grantsDir()) || text.includes(path.join(lobstahHome(), 'config.toml'))) return true;
  if (req.cwd && path.resolve(req.cwd) === path.resolve(lobstahHome()) && /\bconfig\.toml\b/.test(text)) return true;
  if (/mcp__lobstah__.*(?:grant|config)/i.test(req.tool)) return true;
  {
    const oneFormAcrossPlatforms = (p: string) => {
      const slashes = p.replace(/\\/g, '/');
      return process.platform === 'win32' ? slashes.toLowerCase() : slashes;
    };
    const maxSymlinkHops = 64;
    const real = (p: string, links = 0): string | undefined => {
      if (links > maxSymlinkHops) return undefined;
      let head = path.resolve(p);
      const tail: string[] = [];
      while (!fs.existsSync(head) && path.dirname(head) !== head) {
        try {
          const danglingLinkIsStillAWriteTarget = fs.lstatSync(head).isSymbolicLink();
          if (danglingLinkIsStillAWriteTarget) return real(path.resolve(path.dirname(head), fs.readlinkSync(head), ...tail), links + 1);
        } catch {
        }
        tail.unshift(path.basename(head));
        head = path.dirname(head);
      }
      try {
        return oneFormAcrossPlatforms(path.join(fs.realpathSync.native(head), ...tail));
      } catch {
        return oneFormAcrossPlatforms(path.resolve(p));
      }
    };
    const settingsRoots = [
      process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME ?? '', '.claude'),
      process.env.CODEX_HOME ?? path.join(process.env.HOME ?? '', '.codex'),
    ]
      .filter(Boolean)
      .map((p) => real(p));
    const settingsNames = ['settings.json', 'settings.local.json', 'config.toml', 'hooks.json', 'hooks', 'rules'];
    const store = real(grantsDir());
    const home = real(lobstahHome());
    if (!store || !home || settingsRoots.some((root) => !root)) return true;
    for (const raw of [
      ...strings.filter((v) => !v.includes('\n')),
      ...strings.flatMap((v) => v.split(/\s+/).map((t) => t.replace(/^["']|["']$/g, ''))),
    ]) {
      if (!raw.trim()) continue;
      const file = real(path.resolve(req.cwd ?? process.cwd(), raw.replace(/^~(?=\/)/, process.env.HOME ?? '')));
      if (!file) return true;
      if (
        settingsRoots.some(
          (root) => file === root || settingsNames.some((name) => file === `${root}/${name}` || file.startsWith(`${root}/${name}/`)),
        )
      )
        return true;
      if (
        file === home ||
        file === store ||
        file.startsWith(store + '/') ||
        file === `${home}/config.toml` ||
        /[/]\.(?:claude|codex)[/](?:settings(?:\.local)?\.json|config\.toml|hooks(?:\.json|[/])|rules[/])/i.test(file)
      )
        return true;
    }
  }
  return false;
}

export function sessionGrantCovers(g: Grant, req: GrantRequest): boolean {
  if (!req.session || req.session !== g.session || !g.expiresAt || !grantActive(g)) return false;
  if (g.harness !== 'any' && g.harness !== req.harness) return false;
  if (!g.tools || sessionGuarded(req)) return false;
  if (!toolGlobMatches(g.tools, req.tool)) return false;
  if (SHELL_TOOLS.includes(req.tool.split('.').at(-1)!)) {
    if (g.tools !== 'Bash' || !g.command || !req.command) return false;
    return grantCovers({ ...g, mode: 'once', session: undefined, trap: undefined }, { ...req, session: undefined }, []);
  }
  return hostsCover(g, req);
}

export function sessionCommandGrantCovers(g: Grant, req: GrantRequest): boolean {
  if (g.command === undefined || !req.session || req.session !== g.session || !req.command) return false;
  if (g.harness !== 'any' && g.harness !== req.harness) return false;
  if (!SHELL_TOOLS.includes(req.tool.split('.').at(-1)!) || sessionGuarded(req)) return false;
  return req.command.trim() === g.command.trim();
}

const SHELL_TOOLS = ['Bash', 'shell', 'exec_command'];
const TOOL_GLOB = /^[A-Za-z0-9_.*-]{1,200}$/;
const SHELL_TOOL_GLOB = /(?:^|[.*_])(Bash|shell|exec_command)(?:$|[.*_])/;

function toolGlobMatches(glob: string, tool: string): boolean {
  const pattern = glob
    .split('*')
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}$`).test(tool);
}

function hostsCover(g: Grant, req: GrantRequest): boolean {
  const urls = toolHosts(req.input ?? {});
  return !(
    g.hosts?.length &&
    (urls.invalid || urls.hosts.some((h) => !g.hosts!.includes(h)) || (/navigate|WebFetch/i.test(req.tool) && !urls.hosts.length))
  );
}

function standingToolCovers(g: Grant, req: GrantRequest): boolean {
  if (!g.tools || sessionGuarded(req) || !toolGlobMatches(g.tools, req.tool)) return false;
  const tool = req.tool.split('.').at(-1)!;
  if (SHELL_TOOLS.includes(tool) || (WRITE_TOOLS as readonly string[]).includes(tool)) return false;
  return hostsCover(g, req);
}

function exactHosts(raw: readonly string[]): string[] {
  const hosts = raw.map((h) => h.trim().toLowerCase().replace(/\.$/, ''));
  if (hosts.some((h) => !h || h.includes('*') || new URL(`https://${h}`).hostname !== h || /[/:@?#]/.test(h)))
    throw new GrantError('hosts must be exact hostnames without URL paths or wildcards');
  return hosts;
}

export function validateSessionGrant(input: GrantInput, now = new Date()): { expiresAt: string; hosts: string[] } {
  const command = input.command?.trim();
  const target = input.path?.trim();
  if (!input.session || !/^[A-Za-z0-9_-]{1,200}$/.test(input.session)) throw new GrantError('a session grant needs exactly one session id');
  if (!input.tools || !TOOL_GLOB.test(input.tools) || !/[A-Za-z0-9]/.test(input.tools))
    throw new GrantError('an exact tool name or tool glob is required');
  if (target) throw new GrantError('a session grant cannot name a file');
  const tool = input.tools;
  if ((tool === 'Bash' || SHELL_TOOL_GLOB.test(tool)) && (!command || input.match !== 'prefix'))
    throw new GrantError('Bash session grants require a command prefix');
  if (command && (tool !== 'Bash' || input.match !== 'prefix' || SHELL_JOINERS.test(command)))
    throw new GrantError('a session Bash prefix cannot contain shell syntax');
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + 15 * 60_000).toISOString();
  const ttl = Date.parse(expiresAt) - now.getTime();
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 4 * 3600_000) throw new GrantError('session grants expire after at most 4h');
  return { expiresAt, hosts: exactHosts(input.hosts ?? []) };
}
