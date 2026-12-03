import { cancelledTrapTool, isTrapWaitCommand } from './trap-cancellation.js';
import type { GrantIntent, IntentPattern } from '@lobstah/core';
import {
  firstHeavyReminder,
  GrantError,
  hasOpenCatch,
  heavyCommandPattern,
  heavyReminderText,
  listTraps,
  lockIsLive,
  readWorktreeLock,
  storedDescriptor,
  trapDisplayName,
  withTrapRepo,
  listHelms,
  sessionGuarded,
  toolHosts,
  validateSessionGrant,
  INTENT_ALWAYS_OPTION,
  INTENT_HOUR_OPTION,
  addGrant,
  alwaysScope,
  commandGrantScope,
  askDecision,
  checkoutRoots,
  grantCovers,
  intentPatternText,
  listGrants,
  loadConfig,
  parseUntil,
  revokeGrant,
  readSessionClaim,
  rosterByAddress,
  setRosterProfile,
  sendPermissionAnswer,
  standingDecisions,
  trapBySession,
  toonKV,
  toonTable,
  useGrant,
  answeredInGlass,
  settlePermissionCards,
} from '@lobstah/core';
import type {
  AnswerSource,
  CheckoutRoot,
  DecisionAnswer,
  DecisionMeta,
  Grant,
  GrantHarness,
  GrantMode,
  GrantRequest,
  Lane,
  PermissionAsk,
  TrapRegistration,
} from '@lobstah/core';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isTrapReportCommand } from './permission-context.js';

const AGENT_ENV = [
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'CODEX_MANAGED_BY_NPM_SESSION',
];

export function personOnly(
  action: string,
  env: NodeJS.ProcessEnv = process.env,
  tty = !!process.stdin.isTTY && !!process.stdout.isTTY,
): void {
  refuseAgentSession(action, env);
  if (!tty) throw new GrantError(`${action} needs a terminal: a person grants, at a terminal or in the glass.`);
}

function refuseAgentSession(action: string, env: NodeJS.ProcessEnv = process.env): void {
  const agent = agentSession(env);
  if (agent)
    throw new GrantError(
      `${action} is for a person, not an agent session (${agent} is set). Grant in the glass, or run it in your own terminal.`,
    );
}

export function agentSession(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return AGENT_ENV.find((k) => env[k] !== undefined);
}

export function readAnswer(read: (buf: Buffer) => number = (buf) => fs.readSync(0, buf, 0, buf.length, null)): string {
  const buf = Buffer.alloc(1);
  let answer = '';
  for (;;) {
    try {
      if (read(buf) === 0) {
        if (!answer.trim() && !process.stdin.isTTY) throw new GrantError('no terminal to confirm; re-run with --yes');
        return answer;
      }
      const char = buf.toString('utf8');
      if (char === '\n') return answer;
      answer += char;
    } catch (err) {
      if (err instanceof GrantError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') throw new GrantError(`could not read your answer: ${(err as Error).message}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export function confirm(question: string, read?: (buf: Buffer) => number): boolean {
  process.stdout.write(`${question} [y/N] `);
  return /^\s*y(es)?\s*$/i.test(readAnswer(read));
}

const localPerson = (): string => `local:${os.userInfo().username}`;

function harnessOf(v: string | undefined): GrantHarness {
  if (v === undefined) return 'any';
  if (v !== 'claude' && v !== 'codex' && v !== 'any') throw new GrantError('--harness takes claude, codex or any');
  return v;
}

function what(g: Pick<Grant, 'command' | 'match' | 'path' | 'repo' | 'tools' | 'session' | 'intent'>): string {
  if (g.intent) return g.intent.text;
  if (g.tools) return `${g.tools}${g.command ? ` (${g.command} …)` : ''} ${g.session ? `for session ${g.session}` : 'in every trap'}`;
  if (g.path !== undefined) return g.repo !== undefined ? `write ${g.path} in any ${g.repo} checkout` : `write ${g.path}`;
  return g.match === 'prefix' ? `${g.command} …` : g.command!;
}

function shortPath(rel: string): string {
  const parts = rel.replace(/\/$/, '').split('/');
  const short = parts.length > 3 ? `${parts[0]}/…/${parts[parts.length - 1]}` : parts.join('/');
  return rel.endsWith('/') ? `${short}/` : short;
}

export function alwaysScopeText(
  ask: Pick<PermissionAsk, 'command' | 'path'>,
  roots: readonly CheckoutRoot[] = checkoutRoots(),
): { short: string; long: string } {
  if (ask.command !== undefined) {
    const { command, repos } = alwaysScope({ command: ask.command }, roots) as { command: string; repos: string[] };
    if (repos.length === 0) return { short: 'this exact command, from any trap', long: 'this exact command, from any trap' };
    const where = repos.join(' or ');
    return {
      short: `this command in any ${where} worktree`,
      long: `\`${command.replace(/\s+/g, ' ')}\`, with any ${where} worktree or checkout in place of \`{repo:…}\`,`,
    };
  }
  const scoped = alwaysScope({ path: ask.path! }, roots) as { path: string; repo?: string };
  if (scoped.repo === undefined) return { short: 'this exact path', long: `exactly \`${scoped.path}\`` };
  return {
    short: `${shortPath(scoped.path)} in any ${scoped.repo} worktree`,
    long: `\`${scoped.path}\` in any ${scoped.repo} worktree or checkout`,
  };
}

function permissionScopeText(ask: PermissionAsk): { short: string; long: string } {
  if (ask.command !== undefined) {
    const scope = commandGrantScope(ask.command);
    if (scope.match === 'prefix') {
      const who = ask.harness === 'any' ? 'traps' : `${ask.harness === 'codex' ? 'Codex' : 'Claude Code'} traps`;
      const text = `\`${scope.command} …\` (any arguments) for ${who}`;
      return { short: text, long: text };
    }
  }
  return alwaysScopeText(ask);
}

export function grantCommand(opts: {
  command?: string;
  path?: string;
  prefix: boolean;
  once: boolean;
  harness?: string;
  expires?: string;
  trap?: string;
  yes?: boolean;
}): void {
  refuseAgentSession('lobstah grant');
  const mode: GrantMode = opts.once ? 'once' : 'always';
  const harness = harnessOf(opts.harness);
  const expiresAt = opts.expires !== undefined ? parseUntil(opts.expires) : undefined;
  const shown =
    opts.path !== undefined
      ? `writes to ${opts.path}`
      : `\`${opts.command}\`${opts.prefix ? ' and the same command with more arguments' : ''}`;
  const scope = mode === 'always' ? alwaysScopeText(opts.path !== undefined ? { path: opts.path } : { command: opts.command }).short : '';
  const warn = mode === 'always' ? `every trap may run it without asking (${scope}), until you revoke it` : 'one trap may run it once';
  if (!opts.yes && !confirm(`Allow ${shown} (${harness === 'any' ? 'Claude Code and Codex' : harness}); ${warn}?`)) {
    console.log('not granted');
    return;
  }
  const g = addGrant({
    ...(opts.path !== undefined ? { path: opts.path } : { command: opts.command, match: opts.prefix ? 'prefix' : 'exact' }),
    mode,
    harness,
    by: localPerson(),
    ...(opts.trap ? { trap: opts.trap } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  });
  console.log(
    toonKV({
      granted: g.id,
      what: what(g),
      mode: g.mode,
      harness: g.harness,
      ...(g.trap ? { trap: g.trap } : {}),
      ...(g.expiresAt ? { expires: g.expiresAt } : {}),
      by: g.by,
    }),
  );
}

export function grantsCommand(opts: { all: boolean; json: boolean }): void {
  const { grants, intact, problem } = listGrants({ all: opts.all });
  if (opts.json) {
    console.log(JSON.stringify({ intact, ...(problem ? { problem } : {}), grants }, null, 2));
    return;
  }
  if (!intact) console.log(toonKV({ warning: `the grants ledger is damaged (${problem}): no grant is honoured until it is repaired` }));
  console.log(
    toonTable(
      'grants',
      grants.map((g) => ({
        id: g.id,
        what: what(g),
        mode: g.mode,
        harness: g.harness,
        trap: g.trap ?? '',
        session: g.session ?? '',
        hosts: g.hosts?.join(', ') ?? '',
        audit: g.audit?.map((a) => `${a.at} ${a.tool}${a.hosts?.length ? ` ${a.hosts.join(',')}` : ''}`).join(' | ') ?? '',
        by: g.by,
        at: g.at,
        uses: g.uses,
        lastUsed: g.lastUsedAt ?? '',
        patterns: g.intent?.patterns.map(intentPatternText).join(' | ') ?? '',
        scope: g.trap ?? (g.mode === 'intent' ? `repo ${g.repo}` : ''),
        expires: g.expiresAt ?? '',
        ...(opts.all ? { revoked: g.revokedAt ?? '' } : {}),
      })),
      [
        'id',
        'scope',
        'what',
        'patterns',
        'mode',
        'harness',
        'session',
        'hosts',
        'by',
        'at',
        'uses',
        'lastUsed',
        'expires',
        'audit',
        ...(opts.all ? ['revoked'] : []),
      ],
    ),
  );
}

export function revokeCommand(id: string): void {
  const g = revokeGrant(id, AGENT_ENV.some((k) => process.env[k] !== undefined) ? 'agent' : localPerson());
  console.log(toonKV({ revoked: g.id, what: what(g), at: g.revokedAt! }));
}

interface CallInput {
  harness: 'claude' | 'codex';
  tool: string;
  input: Record<string, unknown>;
  session?: string;
  callId?: string;
  turn?: string;
}

export function patchPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) paths.push((m[1] ?? m[2]!).trim());
  return paths;
}

export function callRequests(call: CallInput, trap: string | undefined, cwd: string): GrantRequest[] {
  const tool = call.tool.split('.').at(-1);
  const base = { harness: call.harness, tool: tool!, ...(trap ? { trap } : {}) };
  const raw = call.input.command ?? call.input.cmd;
  if (tool === 'Bash' || tool === 'shell' || tool === 'exec_command') {
    const command = Array.isArray(raw) ? raw.map(String).join(' ') : typeof raw === 'string' ? raw : undefined;
    return command ? [{ ...base, command }] : [];
  }
  if (tool === 'apply_patch') {
    const patch = typeof raw === 'string' ? raw : typeof call.input.patch === 'string' ? (call.input.patch as string) : '';
    return patchPaths(patch).map((p) => ({ ...base, path: path.isAbsolute(p) ? p : `${cwd}/${p}` }));
  }
  const file = call.input.file_path ?? call.input.notebook_path;
  if (typeof file === 'string') return [{ ...base, path: path.isAbsolute(file) ? file : `${cwd}/${file}` }];
  return [];
}

export function checkCall(call: CallInput, cwd: string, sessionOnly = false): string[] | undefined {
  const trap = call.session ? trapBySession(call.session) : undefined;
  if (call.session) {
    const raw = call.input.command ?? call.input.cmd;
    const command = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map(String).join(' ') : undefined;
    const knownHarness = trap?.harness ?? listHelms().find((h) => h.sessionId === call.session)?.harness;
    const req: GrantRequest = {
      harness: knownHarness === 'claude' || knownHarness === 'codex' ? knownHarness : call.harness,
      tool: call.tool,
      session: call.session,
      input: call.input,
      cwd,
      ...(command ? { command } : {}),
    };
    const paths = callRequests(call, trap?.name, cwd);
    const grant = paths.some((p) => sessionGuarded({ ...req, ...p }))
      ? undefined
      : useGrant(req, { session: call.session, callId: call.callId });
    if (grant?.mode === 'session' || (grant?.mode === 'once' && grant.session === call.session)) return [grant.id];
  }
  if (!trap) return undefined;
  const signedOnHarness = trap.harness === 'codex' ? 'codex' : trap.harness === 'claude' ? 'claude' : call.harness;
  const requests = callRequests({ ...call, harness: signedOnHarness }, trap.name ?? trap.trapId, cwd);
  const intentIds = intentGrantIds(requests, { harness: signedOnHarness, tool: call.tool, input: call.input, cwd, trap: trap.name ?? trap.trapId, ...(trap.repo ? { repo: trap.repo } : {}) }, call);
  if (intentIds) return intentIds;
  if (sessionOnly) return undefined;
  const namesNoCommandOrFile = requests.length === 0;
  if (namesNoCommandOrFile) {
    const g = useGrant(
      { harness: signedOnHarness, tool: call.tool, input: call.input, cwd, trap: trap.name ?? trap.trapId },
      { ...(call.session ? { session: call.session } : {}), ...(call.callId ? { callId: call.callId } : {}) },
    );
    const grantsThisExactToolCall = g?.command !== undefined;
    const grantsThisToolFamily = g?.mode === 'always' && g.tools !== undefined;
    return g && (grantsThisExactToolCall || grantsThisToolFamily) ? [g.id] : undefined;
  }
  const { grants, intact } = listGrants();
  const roots = checkoutRoots();
  const everyRequestCoveredBeforeSpending = intact && requests.every((req) => grants.some((g) => grantCovers(g, req, roots)));
  if (!everyRequestCoveredBeforeSpending) return undefined;
  const ids: string[] = [];
  for (const req of requests) {
    const g = useGrant(req, { session: call.session });
    if (!g) return undefined;
    ids.push(g.id);
  }
  return ids;
}

function intentGrantIds(requests: GrantRequest[], base: GrantRequest, call: CallInput): string[] | undefined {
  const scoped = (requests.length ? requests : [{}]).map((request) => ({ ...base, ...request }));
  const { grants, intact } = listGrants();
  const intents = grants.filter((grant) => grant.mode === 'intent');
  if (!intact || intents.length === 0) return undefined;
  const roots = checkoutRoots();
  if (!scoped.every((request) => intents.some((grant) => grantCovers(grant, request, roots)))) return undefined;
  const ids: string[] = [];
  for (const request of scoped) {
    const idAcrossBothCodexHooks = call.turn ? `${call.turn}:${request.command ?? request.path ?? request.tool}` : call.callId;
    const used = useGrant(request, { only: 'intent', ...(call.session ? { session: call.session } : {}), ...(idAcrossBothCodexHooks ? { callId: idAcrossBothCodexHooks } : {}) });
    if (!used) return undefined;
    ids.push(used.id);
  }
  return [...new Set(ids)];
}

function readStdinJson(): Record<string, unknown> | undefined {
  try {
    const text = fs.readFileSync(0, 'utf8');
    const input = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    if (input) settlePermissionCards(input);
    return input;
  } catch {
    return undefined;
  }
}

export function grantCheckHook(): void {
  try {
    const q = readStdinJson();
    if (!q || typeof q.tool !== 'string' || typeof q.input !== 'object' || q.input === null) return void console.log('{}');
    const ids = checkCall(
      {
        harness: 'claude',
        tool: q.tool,
        input: q.input as Record<string, unknown>,
        ...(typeof q.callId === 'string' ? { callId: q.callId } : {}),
        ...(typeof q.session === 'string' ? { session: q.session } : {}),
      },
      typeof q.cwd === 'string' ? q.cwd : process.cwd(),
    );
    console.log(JSON.stringify(ids ? { grants: ids } : {}));
  } catch {
    console.log('{}');
  }
}

function defersCodexConnectorApproval(call: CallInput, harness: string | undefined, cwd: string): boolean {
  return harness === 'codex' && call.tool.startsWith('mcp__') && callRequests(call, undefined, cwd).length === 0;
}

function heavyReminder(call: CallInput, cwd: string): void {
  try {
    const command = call.tool === 'Bash' ? call.input.command : undefined;
    if (typeof command !== 'string') return;
    const who = heavyDispatchOf(call.session, cwd);
    if (!who) return;
    const pattern = heavyCommandPattern(command, loadConfig().heavy.repos[who.repo ?? '']?.reminders);
    if (!pattern || !firstHeavyReminder(who.dispatch, pattern)) return;
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: heavyReminderText(command) } }));
  } catch {
  }
}

function heavyDispatchOf(session: string | undefined, cwd: string): { dispatch: string; repo?: string } | undefined {
  const trap = session ? trapBySession(session) : undefined;
  if (trap?.claimed && hasOpenCatch(trap)) return { dispatch: trap.claimed, ...(trap.repo ? { repo: trap.repo } : {}) };
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) {
      const lock = readWorktreeLock(at);
      if (!lock || lock.kind === 'warm' || !lockIsLive(lock)) return undefined;
      return { dispatch: lock.id, ...(storedDescriptor(lock.id, lock.lane)?.repo ? { repo: storedDescriptor(lock.id, lock.lane)!.repo } : {}) };
    }
    if (path.dirname(at) === at) return undefined;
  }
}

export function permissionRequestHook(preToolUse = false, preHarness: 'claude' | 'codex' = 'claude'): void {
  try {
    const h = readStdinJson();
    if (!h || typeof h.tool_name !== 'string' || typeof h.tool_input !== 'object' || h.tool_input === null) return;
    const call: CallInput = {
      harness: preToolUse ? (typeof h.turn_id === 'string' ? 'codex' : preHarness) : 'codex',
      tool: h.tool_name,
      ...(typeof h.tool_use_id === 'string' ? { callId: h.tool_use_id } : {}),
      ...(typeof h.turn_id === 'string' ? { turn: h.turn_id } : {}),
      input: h.tool_input as Record<string, unknown>,
      ...(typeof h.session_id === 'string' ? { session: h.session_id } : {}),
    };
    const cwd = typeof h.cwd === 'string' ? h.cwd : process.cwd();
    const trap = call.session ? trapBySession(call.session) : undefined;
    const command = call.input.command ?? call.input.cmd;
    const report = !!trap && ['Bash', 'shell', 'exec_command'].includes(call.tool.split('.').at(-1)!)
      && typeof command === 'string' && isTrapReportCommand(command);
    const waiting = !!trap && ['Bash', 'shell', 'exec_command'].includes(call.tool.split('.').at(-1)!) && typeof command === 'string' && isTrapWaitCommand(command);
    const cancelled = report || waiting ? undefined : cancelledTrapTool(call.session);
    if (cancelled) {
      console.log(JSON.stringify({ hookSpecificOutput: preToolUse
        ? { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: cancelled }
        : { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: cancelled } } }));
      return;
    }
    const autoMode = call.harness === 'claude' && h.permission_mode === 'auto';
    const ids = report ? undefined : checkCall(call, cwd, preToolUse && !autoMode);
    if (report || ids) {
      console.log(
        JSON.stringify({
          hookSpecificOutput: preToolUse
            ? { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: report ? 'Trap reports reach the helm without a permission card.' : `lobstah grant ${ids!.join(', ')}` }
            : { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
        }),
      );
      return;
    }
    if (trap?.configured) return;
    if (preToolUse) {
      heavyReminder(call, cwd);
      return;
    }
    const registeredHarness = trap?.harness
      ?? listHelms().find((helm) => helm.sessionId === call.session)?.harness
      ?? (typeof h.turn_id === 'string' ? 'codex' : undefined);
    if (defersCodexConnectorApproval(call, registeredHarness, cwd)) return;
    if (!trap?.claimed) {
      if (
        call.session &&
        listHelms().some((h) => h.sessionId === call.session) &&
        !standingDecisions().some(
          (d) => d.permission?.sessionGrant?.session === call.session && d.permission?.sessionGrant?.tools === toolFamily(call.tool),
        )
      ) {
        requestSessionGrant({
          session: call.session,
          tools: toolFamily(call.tool),
          reason: 'The helm needs permission for this tool family',
          ...(call.tool === 'Bash' && typeof call.input.command === 'string'
            ? { command: commandGrantScope(call.input.command).command }
            : {}),
          hosts: toolHosts(call.input).hosts,
        });
      }
      return;
    }
    askTrapPermission(call, trap, trap.claimed, cwd);
  } catch {
  }
}

function askTrapPermission(call: CallInput, trap: TrapRegistration, dispatch: string, cwd: string): void {
  const lane = (['work', 'chore'] as const).find((lane) => readSessionClaim(dispatch, lane)?.by === `wt:${trap.trapId}`);
  if (!lane) return;
  const harness = trap.harness === 'claude' ? 'claude' : 'codex';
  if (!callRequests(call, trap.name, cwd).length && call.session) {
    const tools = toolFamily(call.tool);
    if (
      !standingDecisions().some(
        (d) => d.permission?.sessionGrant?.session === call.session && d.permission?.sessionGrant?.tools === tools
          && (!call.callId || d.permission.call?.id === call.callId),
      )
    )
      requestSessionGrant({
        session: call.session,
        tools,
        hosts: toolHosts(call.input).hosts,
        reason: 'This tool call needs permission',
        call: { ...(call.callId ? { id: call.callId } : {}), ...(call.turn ? { turn: call.turn } : {}) },
      });
    return;
  }
  for (const request of callRequests({ ...call, harness }, trap.name ?? trap.trapId, cwd)) {
    if (listGrants().grants.some((g) => grantCovers(g, request))) continue;
    const duplicate = standingDecisions().some(
      (d) =>
        d.dispatch === dispatch &&
        d.permission?.harness === harness &&
        (!call.callId || d.permission.call?.id === call.callId) &&
        d.permission.command === request.command &&
        d.permission.path === request.path,
    );
    if (!duplicate)
      askPermission({
        dispatch,
        lane,
        repo: trap.repo,
        ...(typeof call.input.description === 'string' ? { description: call.input.description } : {}),
        ask: {
          ...(request.command !== undefined ? { command: request.command } : { path: request.path! }),
          harness,
          session: call.session,
          tool: call.tool,
          trap: trap.name ?? trap.trapId,
          call: { ...(call.callId ? { id: call.callId } : {}), ...(call.turn ? { turn: call.turn } : {}) },
        },
      });
  }
}

export function permissionDeniedHook(): void {
  try {
    const h = readStdinJson();
    if (!h || typeof h.session_id !== 'string' || typeof h.tool_name !== 'string') return;
    const input = typeof h.tool_input === 'object' && h.tool_input !== null ? (h.tool_input as Record<string, unknown>) : {};
    const cwd = typeof h.cwd === 'string' ? h.cwd : process.cwd();
    const trap = trapBySession(h.session_id);
    if (trap) {
      return;
    }
    const command = input.command;
    if (!SHELL_TOOL_NAMES.includes(h.tool_name) || typeof command !== 'string' || !command.trim()) return;
    if (!listHelms().some((helm) => helm.sessionId === h.session_id)) return;
    askHelmCommand({
      session: h.session_id,
      command,
      ...(typeof h.reason === 'string' && h.reason.trim() ? { reason: h.reason.trim() } : {}),
      ...(typeof input.description === 'string' && input.description.trim() ? { description: input.description.trim() } : {}),
      cwd,
    });
  } catch {
  }
}

const SHELL_TOOL_NAMES = ['Bash'];

export const HELM_COMMAND_OPTION = 'Allow once';

export interface HelmCommandAsk {
  session: string;
  command: string;
  reason?: string;
  description?: string;
  cwd?: string;
}

export function askHelmCommand(ask: HelmCommandAsk): DecisionMeta | undefined {
  const helm = listHelms().find((h) => h.sessionId === ask.session);
  if (!helm) return undefined;
  const command = ask.command.trim();
  if (sessionGuarded({ harness: 'claude', tool: 'Bash', session: ask.session, command, ...(ask.cwd ? { cwd: ask.cwd } : {}) })) return undefined;
  const open = standingDecisions().some((d) => d.permission?.helm && d.permission.session === ask.session && d.permission.command === command);
  if (open) return undefined;
  const titleStart = 'The helm wants to run: `';
  const compact = command.replace(/\s+/g, ' ');
  const budget = 199 - titleStart.length;
  const detail = [
    `Claude Code's auto mode refused this helm command${ask.reason ? ` (${ask.reason})` : ''}:`,
    '',
    '```',
    command,
    '```',
    '',
    ...(ask.description ? [`**Helm's description:** ${ask.description}`, ''] : []),
    ...(ask.cwd ? [`**In:** \`${ask.cwd}\``, ''] : []),
    `- **${HELM_COMMAND_OPTION}**: this helm session may run exactly this command once, within the hour.`,
    '- **No**: the helm is told not to.',
  ].join('\n');
  return askDecision({
    title: `${titleStart}${compact.length > budget - 1 ? `${compact.slice(0, budget - 2)}…` : compact}\``,
    detailText: detail,
    options: [HELM_COMMAND_OPTION, 'No'],
    askedBy: 'helm',
    grounds: helm.grounds,
    permission: { harness: 'claude', session: ask.session, tool: 'Bash', command, helm: true },
    maxBytes: loadConfig().limits.attachmentMaxBytes,
  }).meta;
}

function intentCardText(intent: GrantIntent): string[] {
  return [
    '**This kind of action:**',
    '',
    `> ${intent.text}`,
    '',
    '**Runs without asking:**',
    '',
    ...intent.patterns.map((item: IntentPattern) => `- \`${intentPatternText(item)}\``),
    '',
    "Only these patterns are allowed. Anything else goes to the harness's reviewer, as it would without a grant.",
    '',
  ];
}

export function askPermission(opts: { dispatch: string; lane: Lane; repo?: string; ask: PermissionAsk; note?: string; description?: string }): DecisionMeta {
  const session = opts.ask.session ?? listTraps().find((t) => t.name === opts.ask.trap || t.trapId === opts.ask.trap)?.sessionId;
  if (session) opts.ask = { ...opts.ask, session, tool: opts.ask.tool ?? (opts.ask.command ? 'Bash' : 'Write') };
  const target = opts.ask.command !== undefined ? opts.ask.command : opts.ask.path!;
  const kind = opts.ask.command !== undefined ? 'run' : 'write to';
  const scope = permissionScopeText(opts.ask);
  const intent = !!opts.ask.intent;
  let family = !!session && !intent;
  if (family && opts.ask.command) {
    try {
      validateSessionGrant({
        mode: 'session',
        session,
        tools: 'Bash',
        command: commandGrantScope(opts.ask.command).command,
        match: 'prefix',
        by: 'request',
      });
    } catch {
      family = false;
    }
  }
  const commandTitle = `${opts.ask.trap ?? 'The trap'} wants to run: \``;
  const compactTarget = target.replace(/\s+/g, ' ').trim();
  const commandBudget = Math.max(1, 199 - commandTitle.length);
  const title = opts.ask.command !== undefined
    ? `${commandTitle}${compactTarget.length > commandBudget ? `${compactTarget.slice(0, commandBudget - 1)}…` : compactTarget}\``
    : `Allow ${kind}: ${compactTarget}`;
  const detail = [
    `${opts.ask.trap ? withTrapRepo(opts.repo, opts.ask.trap) : 'The trap'} asks to ${kind} exactly this${opts.ask.harness === 'any' ? '' : ` (${opts.ask.harness === 'claude' ? 'Claude Code' : 'Codex'})`}:`,
    '',
    '```',
    target,
    '```',
    '',
    ...(opts.description ? [`**Trap's description:** ${opts.description}`, ''] : []),
    ...(opts.note ? [opts.note, ''] : []),
    ...(opts.ask.intent ? intentCardText(opts.ask.intent) : []),
    `- **Allow once**: this trap may ${kind} it once, within the hour.`,
    ...(opts.ask.intent
      ? [
          `- **${INTENT_HOUR_OPTION}**: these patterns, for this trap only, for an hour.`,
          `- **${INTENT_ALWAYS_OPTION}**: these patterns, for every trap in ${opts.repo ?? 'this repo'}, until you revoke it on the Grants tab.`,
        ]
      : []),
    ...(intent ? [] : [`- **Allow always**: ${scope.long}; without asking, until you revoke it (\`lobstah revoke <id>\`; \`lobstah grants\` lists them).`]),
    ...(family
      ? [
          `- **${TOOL_FAMILY_OPTION}**: tool \`${toolFamily(opts.ask.tool ?? (opts.ask.command ? 'Bash' : 'Write'))}\` for session \`${session}\` only, with the shown command prefix when applicable; expires automatically.`,
        ]
      : []),
    '- **No**: the trap is told not to.',
  ].join('\n');
  return askDecision({
    title: title.length > 200 ? `${title.slice(0, 199)}…` : title,
    detailText: detail,
    options: intent
      ? ['Allow once', INTENT_HOUR_OPTION, INTENT_ALWAYS_OPTION, 'No']
      : ['Allow once', 'Allow always', ...(family ? [TOOL_FAMILY_OPTION] : []), 'No'],
    ...(intent ? {} : { optionNotes: { 'Allow always': scope.short } }),
    dispatch: opts.dispatch,
    lane: opts.lane,
    ...(opts.repo ? { repo: opts.repo } : {}),
    askedBy: 'worker',
    permission: { ...opts.ask, source: opts.ask.source ?? (opts.ask.call ? 'hook' : 'proposal') },
    maxBytes: loadConfig().limits.attachmentMaxBytes,
  }).meta;
}

export function permissionAnswerAllowed(decision: DecisionMeta, option: string | undefined, by: AnswerSource): void {
  if (!decision.permission || answeredInGlass(by)) return;
  if (option !== undefined && option !== 'No') {
    throw new GrantError(
      'a permission is granted in the glass, or by a person with `lobstah grant` at a terminal; `man answer` can only say No',
    );
  }
}

export function applyPermissionAnswer(decision: DecisionMeta, answer: DecisionAnswer): Grant | undefined {
  const ask = decision.permission;
  if (!ask) return undefined;
  const person = answer.by === 'glass' || answer.by === 'wharf';
  const grantedBy = answer.by === 'wharf' && answer.receipt ? `wharf:${answer.receipt}` : 'glass';
  const where = answer.by === 'wharf' ? 'through the wharf' : 'in the glass';
  if (answer.by === 'wharf' && answer.receipt) {
    const earlier = listGrants({ all: true }).grants.find((g) => g.by === grantedBy);
    if (earlier) return earlier;
  }
  const grantFromAnswer = (g: Omit<Parameters<typeof addGrant>[0], 'by'>) => addGrant({ ...g, by: grantedBy });
  if (ask.helm) {
    if (!answeredInGlass(answer.by) || answer.option !== HELM_COMMAND_OPTION || !ask.session || ask.command === undefined) return undefined;
    return grantFromAnswer({ mode: 'once', session: ask.session, command: ask.command, match: 'exact', harness: ask.harness });
  }
  if (answeredInGlass(answer.by) && ask.sessionGrant && !ask.sessionGrant.command && answer.option === STANDING_TOOL_OPTION) {
    const r = ask.sessionGrant;
    return grantFromAnswer({ mode: 'always', tools: r.tools, hosts: r.hosts, reason: r.reason });
  }
  if (person && ask.sessionGrant && answer.option?.startsWith('Allow for')) {
    const r = ask.sessionGrant;
    const duration = answer.option === 'Allow for 1h' ? 3600_000 : r.durationMs;
    return grantFromAnswer({
      mode: 'session',
      session: r.session,
      tools: r.tools,
      hosts: r.hosts,
      reason: r.reason,
      ...(r.command ? { command: r.command, match: 'prefix' } : {}),
      expiresAt: new Date(Date.now() + duration).toISOString(),
    });
  }
  if (person && answer.option === TOOL_FAMILY_OPTION && ask.session) {
    const grant = grantFromAnswer({
      mode: 'session',
      session: ask.session,
      tools: toolFamily(ask.tool ?? (ask.command ? 'Bash' : 'Write')),
      ...(ask.command ? { command: commandGrantScope(ask.command).command, match: 'prefix' } : {}),
      harness: ask.harness,
      reason: 'Allowed this tool family on the permission card',
    });
    if (decision.dispatch)
      sendPermissionAnswer(
        decision.dispatch,
        decision.lane ?? 'work',
        `Chris allowed this tool family for 15 minutes: grant ${grant.id}. Retry the call; lobstah grants shows its scope and expiry.`,
        decision.key,
      );
    return grant;
  }
  if (answeredInGlass(answer.by) && ask.intent && (answer.option === INTENT_HOUR_OPTION || answer.option === INTENT_ALWAYS_OPTION)) {
    const thisTrapForAnHour = answer.option === INTENT_HOUR_OPTION;
    const scope = thisTrapForAnHour ? (ask.trap ? { trap: ask.trap } : { repo: decision.repo }) : decision.repo ? { repo: decision.repo } : { trap: ask.trap };
    const grant = addGrant({
      mode: 'intent',
      intent: ask.intent,
      harness: 'any',
      by: 'glass',
      ...scope,
      ...(decision.dispatch ? { dispatch: decision.dispatch } : {}),
      ...(thisTrapForAnHour ? { expiresAt: new Date(Date.now() + INTENT_HOUR_MS).toISOString() } : {}),
    });
    if (decision.dispatch) {
      sendPermissionAnswer(
        decision.dispatch,
        decision.lane ?? 'work',
        `Chris allowed this kind of action ${thisTrapForAnHour ? 'for this trap, for an hour' : `for every trap in ${grant.repo ?? 'this repo'}, until revoked`}: grant ${grant.id}. ` +
          `Commands matching ${grant.intent!.patterns.map((item) => `\`${intentPatternText(item)}\``).join(', ')} now run without asking. ` +
          "Anything else goes to your harness's reviewer as usual.",
        decision.key,
      );
    }
    return grant;
  }
  if (!decision.dispatch) return undefined;
  const lane: Lane = decision.lane ?? 'work';
  const target = ask.command !== undefined ? `\`${ask.command}\`` : `writes to ${ask.path}`;
  if (!person || (answer.option !== 'Allow once' && answer.option !== 'Allow always')) {
    if (answer.option === 'No')
      sendPermissionAnswer(
        decision.dispatch,
        lane,
        `Chris answered No to ${target}. Do not run it. Carry on without it, or report what you need instead.`,
        decision.key,
      );
    return undefined;
  }
  const once = answer.option === 'Allow once';
  const g = grantFromAnswer({
    ...(ask.command !== undefined
      ? once
        ? { command: ask.command, match: 'exact' as const }
        : commandGrantScope(ask.command)
      : { path: ask.path! }),
    mode: once ? 'once' : 'always',
    harness: ask.harness,
    dispatch: decision.dispatch,
    ...(once && ask.trap ? { trap: ask.trap } : {}),
  });
  sendPermissionAnswer(
    decision.dispatch,
    lane,
    `Chris allowed ${target} ${once ? 'once' : `always (${what(g)})`} ${where}: grant ${g.id}. ` +
      '`lobstah grants` shows it. ' +
      (ask.command !== undefined
        ? `Run the command again exactly as shown, with nothing added before or after it: ${ask.command}`
        : `Make the write to ${ask.path} again.`),
    decision.key,
  );
  return g;
}

export function rosterConfigPatch(
  pairs: string[],
  env: NodeJS.ProcessEnv = process.env,
  tty?: boolean,
): { config: Record<string, string | null>; bypass: boolean } {
  const config: Record<string, string | null> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new GrantError(`--config takes key=value (key= clears the key): ${pair}`);
    config[pair.slice(0, eq)] = pair.slice(eq + 1) || null;
  }
  if (config.permissionMode === 'bypass') config.permissionMode = 'bypassPermissions';
  const bypass =
    config.permissionMode === 'bypassPermissions' || (config.bypass !== undefined && config.bypass !== null && config.bypass !== 'false');
  if (bypass) personOnly('man roster set --config permissionMode=bypass', env, tty);
  return { config, bypass };
}

export const BYPASS_WARNING =
  'A bypass trap acts as your account with no permission checks: it runs any command and writes any file without asking. Meant for isolated machines.';

export function bypassCommand(address: string, on: boolean, yes = false): void {
  if (on) refuseAgentSession('lobstah trap bypass');
  const entry = rosterByAddress(address);
  if (!entry) throw new GrantError(`no roster record for ${address}: a trap joins the roster when it signs on`);
  if (on) {
    console.log(`warning: ${BYPASS_WARNING}`);
    if (!yes && !confirm(`Start ${entry.name} with no permission checks from its next start?`)) {
      console.log('unchanged');
      return;
    }
  }
  setRosterProfile(entry.trapId, { config: { bypass: on ? 'true' : null } });
  console.log(
    toonKV({
      trap: entry.name,
      bypass: on,
      next: on
        ? `lobstah man throw ${entry.name} starts it with no permission checks; a session running now keeps its mode`
        : 'its next start runs with the normal permission checks',
    }),
  );
}

export const TOOL_FAMILY_OPTION = 'Allow this tool family for 15 min';
const INTENT_HOUR_MS = 3_600_000;
export const toolFamily = (tool: string): string =>
  tool.startsWith('mcp__') && tool.lastIndexOf('__') > 4 ? `${tool.slice(0, tool.lastIndexOf('__'))}__*` : tool;

export function sessionDuration(raw = '15m'): number {
  const m = /^(\d+)(m|h)$/.exec(raw);
  const ms = m ? Number(m[1]) * (m[2] === 'h' ? 3600_000 : 60_000) : 0;
  if (ms <= 0 || ms > 4 * 3600_000) throw new GrantError('--for must be 1m to 4h');
  return ms;
}

function sessionTarget(opts: { session?: string; trap?: string; grounds?: string }): string {
  if ([opts.session, opts.trap, opts.grounds].filter(Boolean).length !== 1)
    throw new GrantError('choose exactly one --session, --trap, or --grounds');
  const roster = opts.trap ? rosterByAddress(opts.trap) : undefined;
  const session =
    opts.session ??
    (opts.trap
      ? listTraps().find((t) => t.name === opts.trap || t.trapId === roster?.trapId)?.sessionId
      : listHelms().find((h) => h.grounds === opts.grounds)?.sessionId);
  if (!session || !/^[A-Za-z0-9_-]{1,200}$/.test(session)) throw new GrantError('no live session for that target');
  return session;
}

type SessionOptions = {
  session?: string;
  trap?: string;
  grounds?: string;
  tools: string;
  hosts?: string[];
  duration?: string;
  reason: string;
  command?: string;
  call?: PermissionAsk['call'];
};

export const STANDING_TOOL_OPTION = 'Allow always';

export function requestSessionGrant(opts: SessionOptions): DecisionMeta {
  const session = sessionTarget(opts);
  const durationMs = sessionDuration(opts.duration);
  validateSessionGrant({
    mode: 'session',
    session,
    tools: opts.tools,
    hosts: opts.hosts,
    ...(opts.command ? { command: opts.command, match: 'prefix' } : {}),
    by: 'request',
    expiresAt: new Date(Date.now() + durationMs).toISOString(),
  });
  if (!opts.tools || !/^[A-Za-z0-9_.*-]{1,200}$/.test(opts.tools) || !/[A-Za-z0-9]/.test(opts.tools))
    throw new GrantError('an exact tool name or tool glob is required');
  if (opts.tools === 'Bash' && !opts.command) throw new GrantError('Bash session grants require a command prefix');
  if (opts.command && /[;&|<>`$\n\r]/.test(opts.command)) throw new GrantError('a session Bash prefix cannot contain shell syntax');
  if (!opts.reason.trim()) throw new GrantError('--reason is required');
  const duration = opts.duration ?? '15m';
  const trap = listTraps().find((t) => t.sessionId === session);
  const lane = trap?.claimed ? (['work', 'chore'] as const).find(lane => readSessionClaim(trap.claimed!, lane)?.by === `wt:${trap.trapId}`) : undefined;
  const standing = !opts.command && trap !== undefined;
  return askDecision({
    title: `Allow ${opts.tools} for ${duration}?`.slice(0, 200),
    ...(trap?.repo ? { repo: trap.repo } : {}),
    ...(trap?.claimed && lane ? { dispatch: trap.claimed, lane } : {}),
    detailText: `${trap ? `Trap: ${trapDisplayName(trap)}\n\n` : ''}Session: \`${session}\`\n\nTools: \`${opts.tools}\`\n\n${opts.command ? `Bash prefix: \`${opts.command}\`\n\n` : ''}Hosts: \`${(opts.hosts ?? []).join(', ') || 'not pinned'}\`\n\n${opts.reason}\n\nExpires automatically. Revoke at any time in the glass. Clicks and screenshots have no URL and ride this window.${standing ? `\n\n- **${STANDING_TOOL_OPTION}**: \`${opts.tools}\` in every trap and every later session, without asking, until you revoke it (\`lobstah revoke <id>\`; \`lobstah grants\` lists it).` : ''}`,
    options: [...new Set([`Allow for ${duration}`, 'Allow for 1h', ...(standing ? [STANDING_TOOL_OPTION] : []), 'Deny'])],
    askedBy: 'worker',
    permission: {
      harness: 'any',
      source: opts.call ? 'hook' : 'proposal',
      session,
      tool: opts.tools,
      ...(opts.call ? { call: opts.call } : {}),
      sessionGrant: {
        session,
        tools: opts.tools,
        hosts: opts.hosts,
        durationMs,
        reason: opts.reason,
        ...(opts.command ? { command: opts.command } : {}),
      },
    },
    maxBytes: loadConfig().limits.attachmentMaxBytes,
  }).meta;
}

export function sessionGrantCommand(opts: SessionOptions & { yes?: boolean }): void {
  personOnly('lobstah grant --session');
  const session = sessionTarget(opts);
  const durationMs = sessionDuration(opts.duration);
  if (!opts.yes && !confirm(`Allow ${opts.tools} for session ${session}, for ${opts.duration ?? '15m'}?`)) return;
  const grant = addGrant({
    mode: 'session',
    session,
    tools: opts.tools,
    hosts: opts.hosts,
    reason: opts.reason,
    ...(opts.command ? { command: opts.command, match: 'prefix' } : {}),
    by: localPerson(),
    expiresAt: new Date(Date.now() + durationMs).toISOString(),
  });
  console.log(toonKV({ granted: grant.id, session, tools: grant.tools, expires: grant.expiresAt }));
}
