import { cancelledTrapTool } from './trap-cancellation.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beatTrap, loadConfig, lobstahHome, readTrap, recordToolProjects, shellCommandText, trapBySession, trapIdAbove } from '@lobstah/core';
import type { BeatResult } from '@lobstah/core';
import { probeTrapPr } from './beat-pr.js';
import type { ProbeRun } from './beat-pr.js';
import { readHookStdin } from './soak-site.js';

export interface PostToolHookInput {
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: unknown;
}

function logError(err: unknown): void {
  try {
    const dir = path.join(lobstahHome(), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const msg = err instanceof Error ? err.message : String(err);
    fs.appendFileSync(path.join(dir, 'beat.log'), `${new Date().toISOString()} ${msg.replace(/\s+/g, ' ').slice(0, 300)}\n`);
  } catch {
  }
}

function probePr(input: PostToolHookInput | undefined, opts: { now?: number; run?: ProbeRun }): void {
  try {
    const cwd = input?.cwd ?? process.cwd();
    const trapId = trapIdAbove(cwd) ?? (input?.session_id ? trapBySession(input.session_id)?.trapId : undefined);
    const reg = trapId !== undefined ? readTrap(trapId) : undefined;
    if (!reg || (input?.session_id && input.session_id !== reg.sessionId)) return;
    probeTrapPr(reg, opts);
  } catch (err) {
    logError(err);
  }
}

function recordTrapToolProjects(input: PostToolHookInput | undefined, now: number | undefined): void {
  try {
    const command = shellCommandText(input?.tool_input);
    if (!command || !input?.session_id || !trapBySession(input.session_id)) return;
    recordToolProjects(input.session_id, command, now);
  } catch (err) {
    logError(err);
  }
}

export function runBeat(
  input: PostToolHookInput | undefined = readHookStdin() as PostToolHookInput | undefined,
  opts: { now?: number; run?: ProbeRun } = {},
): BeatResult | undefined {
  try {
    const cancelled = cancelledTrapTool(input?.session_id);
    if (cancelled) {
      console.log(JSON.stringify({ continue: false, stopReason: cancelled, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: cancelled } }));
      return undefined;
    }
    recordTrapToolProjects(input, opts.now);
    if (!loadConfig().soak.beat) return undefined;
    const result = beatTrap({
      cwd: input?.cwd ?? process.cwd(),
      sessionId: input?.session_id,
      toolName: input?.tool_name,
      toolInput: input?.tool_input,
      now: opts.now,
    });
    probePr(input, opts);
    return result;
  } catch (err) {
    logError(err);
    return undefined;
  }
}
