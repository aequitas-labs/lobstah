import * as path from 'node:path';
import {
  loadConfig,
  postNotice,
  recordClaimWake,
  releaseUnacknowledgedClaim,
  unacknowledgedCodexClaims,
  unreportedTrapBait,
  type TrapRegistration,
} from '@lobstah/core';
import { startCodexTurn } from './codex-server.js';
import { TMUX_SOCKET, tmuxPaneTail, tmuxRunner, type TmuxRunner } from './tmux-terminal.js';

export function codexClaimWakeMessage(dispatchId: string): string {
  return (
    `lobstah: dispatch ${dispatchId} was claimed for you, but its brief reached a listener after your turn ended, so you never saw it. ` +
    'Run `lobstah soak --wait --timeout 0` now, in the foreground, to receive it. ' +
    'On Codex, always run `lobstah soak --wait` in the foreground: a background command that finishes after your turn ends never starts a new turn.'
  );
}

const CODEX_BUSY = /esc to interrupt/i;
const CODEX_PASTE_SETTLE_MS = 250;
export function codexPaneReady(screen: string): boolean {
  return /(^|⏎)\s*›/.test(screen) && /\? for shortcuts/.test(screen) && !CODEX_BUSY.test(screen);
}

export type CodexWakeRoute = { kind: 'server'; threadId: string } | { kind: 'pane'; pane: string } | { kind: 'none'; why: string };

export function codexWakeRoute(trap: TrapRegistration): CodexWakeRoute {
  if (trap.codexServer) return { kind: 'server', threadId: trap.sessionId };
  const pane = trap.window?.tmuxPane;
  const socket = trap.window?.tmuxSocket;
  if (pane && socket && path.basename(socket) === TMUX_SOCKET) return { kind: 'pane', pane };
  return { kind: 'none', why: pane ? 'its pane is on another tmux server' : 'it records no tmux pane and is not on the shared Codex server' };
}

async function typeIntoPane(pane: string, text: string, run: TmuxRunner): Promise<'started' | 'busy' | { blocked: string }> {
  const screen = await tmuxPaneTail(pane, 4, run);
  if (screen && CODEX_BUSY.test(screen)) return 'busy';
  if (!screen || !codexPaneReady(screen)) return { blocked: screen ? `its pane shows ${screen}` : 'its pane cannot be read' };
  await run(['send-keys', '-t', pane, '-l', text]);
  await new Promise(resolve => setTimeout(resolve, CODEX_PASTE_SETTLE_MS));
  await run(['send-keys', '-t', pane, 'Enter']);
  return 'started';
}

export interface CodexClaimWatchDeps {
  startTurn?: typeof startCodexTurn;
  tmux?: TmuxRunner;
}

const waking = new Set<string>();

export async function wakeCodexTrap(trap: TrapRegistration, text: string, deps: CodexClaimWatchDeps = {}): Promise<'started' | 'busy' | { blocked: string }> {
  const key = trap.sessionId;
  if (waking.has(key)) return 'busy';
  waking.add(key);
  try {
    const route = codexWakeRoute(trap);
    if (route.kind === 'server') return await (deps.startTurn ?? startCodexTurn)(route.threadId, text);
    if (route.kind === 'pane') return await typeIntoPane(route.pane, text, deps.tmux ?? tmuxRunner());
    return { blocked: route.why };
  } finally { waking.delete(key); }
}

export function createCodexClaimWatch(deps: CodexClaimWatchDeps = {}): (now: number, log: (message: string) => void) => Promise<void> | undefined {
  let running = false;
  return (now, log) => {
    if (running) return undefined;
    const soak = loadConfig().soak;
    const steps = unacknowledgedCodexClaims(now, { wakeAfterMs: soak.codexClaimWakeSecs * 1000, releaseAfterMs: soak.codexClaimReleaseSecs * 1000 });
    if (steps.length === 0) return undefined;
    running = true;
    return (async () => {
      for (const step of steps) {
        const name = step.trap.name ?? step.trap.trapId;
        if (step.kind !== 'wake') {
          const { requeued, finalized } = releaseUnacknowledgedClaim(step);
          if (requeued) log(`Codex trap ${name} never reported for ${requeued} after a wake: back in the queue`);
          if (finalized) log(`Codex trap ${name} never read its cancelled ${finalized}: finalized`);
          continue;
        }
        const claimAt = unreportedTrapBait(step.trap)?.claim.at;
        if (!claimAt) continue;
        try {
          const text = codexClaimWakeMessage(step.dispatchId);
          const result = await wakeCodexTrap(step.trap, text, deps);
          if (result === 'busy') continue;
          recordClaimWake(step.trap, step.dispatchId, claimAt, now);
          if (typeof result === 'object') {
            postNotice({
              kind: 'codex-wake-blocked',
              text: `Cannot wake Codex trap ${name} for dispatch ${step.dispatchId}: ${result.blocked}. Check its pane before restoring the claim.`,
              refId: step.dispatchId,
              repo: step.trap.repo,
              grounds: step.trap.configured?.grounds,
              dedupeKey: `codex-claim-blocked-${step.trap.trapId}-${step.trap.sessionId}-${step.dispatchId}-${claimAt}`,
            });
          }
          const why = typeof result === 'object' ? result.blocked : undefined;
          log(why ? `cannot wake Codex trap ${name} for ${step.dispatchId}: ${why}` : `woke Codex trap ${name} for its unread ${step.dispatchId}`);
        } catch (error) {
          log(`could not wake Codex trap ${name} for ${step.dispatchId}, will retry: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    })().finally(() => {
      running = false;
    });
  };
}
