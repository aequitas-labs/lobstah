import {
  CODEX_DESKTOP_THREAD,
  codexDesktopThread,
  harnessFromSessionId,
  readEvidence,
  resolveSessionHarness,
  storedDescriptor,
} from '@lobstah/core';
import type { Config, Descriptor, Lane } from '@lobstah/core';

export interface StartPlan {
  harness: string;
  resume?: { sessionId: string; own: boolean; origin?: { id: string; lane: Lane } };
  cold?: { why: string; fromHarness?: string; origin?: { id: string; lane: Lane } };
  note?: string;
}

export interface PlanInput {
  id: string;
  lane: Lane;
  descriptor: Descriptor;
  cfg: Config;
  resolvedHarness: string;
  envResume?: string;
}

const short = (s: string) => s.slice(0, 8);

function harnessOriginWasAskedFor(id: string, lane: Lane, cfg: Config): string {
  const originDescriptor = storedDescriptor(id, lane);
  return originDescriptor?.harness
    ?? (originDescriptor?.repo ? cfg.repos[originDescriptor.repo]?.harness?.default : undefined)
    ?? cfg.harness.default
    ?? 'claude';
}

function requestsHarnessSwap(
  requested: string | undefined,
  originHarness: string,
  harnessExplicit: boolean | undefined,
  chainAskedHarness: () => string,
): requested is string {
  if (requested === undefined || requested === originHarness) return false;
  const descriptorPredatesExplicitRecord = harnessExplicit === undefined;
  if (!descriptorPredatesExplicitRecord) return harnessExplicit;
  const inheritedHabit = requested === chainAskedHarness();
  return !inheritedHabit;
}

export function planStart(input: PlanInput): StartPlan {
  const { id, lane, descriptor, cfg, resolvedHarness, envResume: daemonRestartSessionId } = input;

  if (daemonRestartSessionId) {
    const own = resolveSessionHarness(id, cfg, lane);
    const harness = (own.sessionId === daemonRestartSessionId ? own.harness : harnessFromSessionId(daemonRestartSessionId)) ?? resolvedHarness;
    if (harness === 'codex' && codexDesktopThread(daemonRestartSessionId)) {
      return {
        harness: resolvedHarness,
        cold: { why: CODEX_DESKTOP_THREAD, fromHarness: harness },
        note: `restart: ${CODEX_DESKTOP_THREAD} (${short(daemonRestartSessionId)}), starting cold on ${resolvedHarness}`,
      };
    }
    return {
      harness,
      resume: { sessionId: daemonRestartSessionId, own: true },
      note: harness !== resolvedHarness ? `resuming own ${harness} session ${short(daemonRestartSessionId)}` : undefined,
    };
  }

  const sessionFromEarlierRun = readEvidence(id, lane).sessionId;
  if (sessionFromEarlierRun) {
    const from = resolveSessionHarness(id, cfg, lane).harness;
    return {
      harness: resolvedHarness,
      cold: { why: `session ${short(sessionFromEarlierRun)} is not resumed on a respawn`, fromHarness: from },
      note: `respawn: starting cold on ${resolvedHarness}${from ? ` (previous session: ${from})` : ''}`,
    };
  }

  if (!descriptor.followUp) return { harness: resolvedHarness };

  const originId = descriptor.followUp;
  const origin = resolveSessionHarness(originId, cfg);
  const originLane = origin.lane ?? lane;
  const originRef = { id: originId, lane: originLane };
  if (descriptor.sessionMode === 'fresh') {
    return { harness: resolvedHarness,
      cold: { why: 'fresh session requested', fromHarness: origin.harness, origin: originRef },
      note: `follow-up of ${short(originId)}: starting fresh on ${resolvedHarness} with a progress note` };
  }
  if (!origin.sessionId) {
    return {
      harness: resolvedHarness,
      cold: { why: `follow-up origin ${short(originId)} has no recorded session`, origin: originRef },
      note: `follow-up of ${short(originId)}: no session recorded — starting cold on ${resolvedHarness} with a progress note`,
    };
  }
  if (!origin.harness) {
    return {
      harness: resolvedHarness,
      resume: { sessionId: origin.sessionId, own: false, origin: originRef },
      note: `follow-up of ${short(originId)}: resuming session ${short(origin.sessionId)} on ${resolvedHarness} (origin harness unknown)`,
    };
  }

  const requested = descriptor.harness;
  const chainAskedHarness = () => harnessOriginWasAskedFor(originId, originLane, cfg);
  if (requestsHarnessSwap(requested, origin.harness, descriptor.harnessExplicit, chainAskedHarness)) {
    return {
      harness: requested,
      cold: { why: `swap from ${origin.harness} to ${requested}`, fromHarness: origin.harness, origin: originRef },
      note:
        `follow-up of ${short(originId)}: swap — origin session is ${origin.harness}, ${requested} requested; ` +
        `starting cold on ${requested} with a progress note`,
    };
  }

  if (origin.harness === 'codex' && codexDesktopThread(origin.sessionId)) {
    return {
      harness: resolvedHarness,
      cold: { why: CODEX_DESKTOP_THREAD, fromHarness: origin.harness, origin: originRef },
      note:
        `follow-up of ${short(originId)}: ${CODEX_DESKTOP_THREAD} (${short(origin.sessionId)}), ` +
        `starting cold on ${resolvedHarness} with a progress note`,
    };
  }

  const ignored = requested !== undefined && requested !== origin.harness ? ` (--harness ${requested} ignored for the resume)` : '';
  return {
    harness: origin.harness,
    resume: { sessionId: origin.sessionId, own: false, origin: originRef },
    note:
      `follow-up of ${short(originId)}: resuming ${origin.harness} session ${short(origin.sessionId)} ` +
      `(harness from ${origin.source})${ignored}`,
  };
}
