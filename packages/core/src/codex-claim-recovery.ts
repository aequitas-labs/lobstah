import fs from 'node:fs';
import { trapUsageLimit } from './usage-limits.js';
import path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';
import { cancelRequested } from './queue.js';
import { listTraps, needsFreshTrapSession, releaseCatch, trapAddress, trapRepoLabel, unreportedTrapBait, type TrapRegistration } from './soak.js';
import { postNotice } from './notices.js';

export type UnacknowledgedClaimStep =
  | { kind: 'wake'; trap: TrapRegistration; dispatchId: string }
  | { kind: 'release'; trap: TrapRegistration; dispatchId: string }
  | { kind: 'cancel'; trap: TrapRegistration; dispatchId: string };

interface ClaimWake {
  dispatchId: string;
  claimAt: string;
  wokeAt: string;
}

const wakeFile = (trapId: string) => path.join(lobstahHome(), 'codex-claim-wakes', `${encodeURIComponent(trapId)}.json`);

function readWake(trapId: string): ClaimWake | undefined {
  try {
    return JSON.parse(fs.readFileSync(wakeFile(trapId), 'utf8')) as ClaimWake;
  } catch {
    return undefined;
  }
}

export function recordClaimWake(trap: TrapRegistration, dispatchId: string, claimAt: string, now = Date.now()): void {
  const file = wakeFile(trap.trapId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify({ dispatchId, claimAt, wokeAt: new Date(now).toISOString() } satisfies ClaimWake));
  atomicRenameSync(tmp, file);
}

export function unacknowledgedCodexClaims(now: number, opts: { wakeAfterMs: number; releaseAfterMs: number }): UnacknowledgedClaimStep[] {
  const steps: UnacknowledgedClaimStep[] = [];
  for (const trap of listTraps()) {
    if (trap.harness !== 'codex') continue;
    const bait = unreportedTrapBait(trap);
    if (!bait) continue;
    if (cancelRequested(bait.id, bait.lane)) {
      steps.push({ kind: 'cancel', trap, dispatchId: bait.id });
      continue;
    }
    const keepClaimSticky = needsFreshTrapSession(bait.descriptor) || trapUsageLimit(trap);
    if (keepClaimSticky) continue;
    const claimedAt = Date.parse(bait.claim.at);
    if (!Number.isFinite(claimedAt)) continue;
    const wake = readWake(trap.trapId);
    const woke = wake?.dispatchId === bait.id && wake.claimAt === bait.claim.at ? Date.parse(wake.wokeAt) : undefined;
    if (woke === undefined) {
      if (now - claimedAt >= opts.wakeAfterMs) steps.push({ kind: 'wake', trap, dispatchId: bait.id });
    } else if (now - woke >= opts.releaseAfterMs) {
      steps.push({ kind: 'release', trap, dispatchId: bait.id });
    }
  }
  return steps;
}

export function releaseUnacknowledgedClaim(step: Extract<UnacknowledgedClaimStep, { kind: 'release' | 'cancel' }>): { requeued?: string; finalized?: string } {
  const result = releaseCatch(step.trap);
  fs.rmSync(wakeFile(step.trap.trapId), { force: true });
  if (step.kind === 'release' && result.requeued) {
    postNotice({
      kind: 'trap-claim-released',
      refId: step.dispatchId,
      repo: step.trap.repo,
      text:
        `${trapRepoLabel(step.trap)} claimed ${step.dispatchId} but never reported, even after lobstah woke it. ` +
        `The dispatch is back in the queue; check the trap's session with \`lobstah focus ${trapAddress(step.trap)}\`, ` +
        `or stow it with \`lobstah stow --wt ${trapAddress(step.trap)}\` and address the work elsewhere.`,
      dedupeKey: `trap-claim-released-${step.dispatchId}`,
    });
  }
  return result;
}
