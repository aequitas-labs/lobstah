import {
  IdleWait, acknowledgeTrapMessage, baitBrief, cancelRequested, claimBait,
  hasOpenCatch, heartbeatTrap, laneOf, loadConfig, needsFreshTrapSession,
  readTrap, resumeTrapTurn, stowTrap, toonHelp, toonKV, trapSessionTitle,
  TRAP_INSTRUCTION_RULE, unhandled, unhandledTrapMessages, unreportedTrapBait,
} from '@lobstah/core';
import { recordCodexMessageDelivery } from './codex-wake-messages.js';
import type { Lane, TrapRegistration } from '@lobstah/core';
import { ClaudeTaskCompletions } from './claude-task-completions.js';

export const HOOK_PARK_MS = 14_400_000;
export const PARK_RENEWAL_REASON = 'lobstah: this trap is still signed on. End this turn now to keep listening; the Stop hook will park again.';

export type ParkEnd = 'woke' | 'gone' | 'timeout';

function dispatchInboxInstruction(id: string, lane: Lane, trap: TrapRegistration): string | undefined {
  const messages = unhandled(id, lane);
  if (trap.harness === 'codex' && messages.length > 0) recordCodexMessageDelivery(trap, messages.map(message => `dispatch:${id}:${message.file}`));
  return messages.length > 0 ? [
    `New instruction for your dispatch ${id}:`,
    ...messages.map(message => message.text),
    `Read it with \`lobstah inbox ${id}\`, act on it, and keep reporting.`,
    TRAP_INSTRUCTION_RULE,
  ].join('\n\n') : undefined;
}

export async function soakPark(trapId: string, timeout: string | undefined, plain = false, transcriptPath?: string): Promise<ParkEnd> {
  const hookDeadline = plain ? Infinity : Date.now() + HOOK_PARK_MS;
  const registration = readTrap(trapId);
  const sessionId = registration?.sessionId;
  const tasks = !plain && registration?.harness === 'claude' && sessionId && typeof transcriptPath === 'string'
    ? new ClaudeTaskCompletions(transcriptPath, sessionId) : undefined;
  let idle = new IdleWait(sessionId, loadConfig().wait, timeout);
  const rearm = `lobstah soak --wait${timeout === undefined ? '' : ` --timeout ${timeout}`}`;
  const block = plain
    ? (reason: string) => {
        idle.woke();
        const trap = readTrap(trapId);
        if (trap) resumeTrapTurn(trap, true);
        console.log(reason);
        console.log(toonHelp([`${rearm}   (when you finish handling this, run this here to keep listening)`]));
      }
    : (reason: string) => { idle.woke(); const trap = readTrap(trapId); if (trap) resumeTrapTurn(trap, true); console.log(JSON.stringify({ decision: 'block', reason })); };
  while (true) {
    if (readTrap(trapId)?.sessionId !== sessionId) return 'gone';
    const reg = heartbeatTrap(trapId, { parked: true });
    if (!reg) {
      if (plain) {
        console.log(
          toonKV({ trap: `wt:${trapId}`, soaking: false, note: 'registration gone (stowed or swept) — sign on again with `lobstah soak`' }),
        );
      }
      return 'gone';
    }
    const msgs = unhandledTrapMessages(trapId);
    if (msgs.length > 0) {
      const lines = msgs.map((m) => {
        acknowledgeTrapMessage(trapId, m.file);
        return `[from ${m.from}] ${m.text}`;
      });
      block(
        [
          `Message${msgs.length > 1 ? 's' : ''} for this session:`,
          ...lines,
          TRAP_INSTRUCTION_RULE,
        ].join('\n'),
      );
      return 'woke';
    }
    if (hasOpenCatch(reg)) {
      const id = reg.claimed!;
      const lane = laneOf(id) ?? 'work';
      if (cancelRequested(id, lane)) {
        block(
          `Your assigned dispatch ${id} was cancelled. Stop working on it, leave the worktree as it is, ` +
            `and run \`lobstah report ${id} failed "cancelled by request"\`.`,
        );
        return 'woke';
      }
      const pending = unreportedTrapBait(reg);
      const awaitingFreshSession = pending && needsFreshTrapSession(pending.descriptor);
      const instruction = awaitingFreshSession ? undefined : dispatchInboxInstruction(id, lane, reg);
      if (!awaitingFreshSession && (pending || instruction)) {
        block([instruction, pending ? baitBrief(id, pending.descriptor) : undefined].filter(Boolean).join('\n\n'));
        return 'woke';
      }
    } else {
      if (reg.one && reg.claimed) {
        stowTrap(trapId, 'signed off after its one catch', reg.sessionId);
        return 'gone';
      }
      const caught = claimBait(reg);
      if (caught && !needsFreshTrapSession(caught.descriptor)) {
        if (plain) {
          const title = trapSessionTitle({ sessionId: reg.sessionId, cwd: reg.worktree })?.title;
          if (title) console.log(toonKV({ title }));
        }
        block([baitBrief(caught.id, caught.descriptor), dispatchInboxInstruction(caught.id, caught.lane, reg)].filter(Boolean).join('\n\n'));
        return 'woke';
      }
    }
    if (tasks?.poll()) {
      block('A background task in this Claude Code session finished. Read its task notification and act on the result.');
      return 'woke';
    }
    if (!idle.probe && Date.now() >= hookDeadline) {
      console.log(JSON.stringify({ decision: 'block', reason: PARK_RENEWAL_REASON }));
      return 'timeout';
    }
    if (idle.expired()) {
      idle.timedOut();
      if (!idle.probe) {
        idle = new IdleWait(sessionId, loadConfig().wait, timeout);
        continue;
      }
      if (plain) {
        console.log(toonKV({ timeout: true, waitedSecs: idle.timeoutSecs, stillSignedOn: true }));
        console.log(toonHelp([`${rearm}   (no work yet — run this again to keep listening)`, `lobstah stow   (sign off instead)`]));
        process.exitCode = 3;
      }
      return 'timeout';
    }
    await new Promise((r) => setTimeout(r, Math.min(idle.pollMs(1500), Math.max(1, hookDeadline - Date.now()))));
  }
}
