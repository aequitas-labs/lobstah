export interface WallClock {
  stop(): void;
  elapsed(): number;
  window(): number;
}

const DEFAULT_TICK_MS = 5000;
const MIN_SLEEP_GAP_MS = 60_000;
const SLEEP_GAP_IN_TICKS = 6;

export function startWallClock(opts: {
  limitMs: number;
  maxMs?: number;
  initialElapsedMs?: number;
  initialWindowMs?: number;
  paused: () => boolean;
  progress?: () => boolean;
  onTick?: (elapsedMs: number, windowMs: number) => void;
  onExpire: () => void;
  tickMs?: number;
  sleepGapMs?: number;
  now?: () => number;
}): WallClock {
  const now = opts.now ?? Date.now;
  const tickMs = Math.max(1, Math.min(opts.tickMs ?? DEFAULT_TICK_MS, opts.limitMs));
  const sleepGapMs = opts.sleepGapMs ?? Math.max(MIN_SLEEP_GAP_MS, tickMs * SLEEP_GAP_IN_TICKS);
  let runningMs = opts.initialElapsedMs ?? 0;
  const maxMs = Math.max(opts.limitMs, opts.maxMs ?? opts.limitMs);
  let windowMs = Math.min(maxMs, Math.max(opts.limitMs, opts.initialWindowMs ?? opts.limitMs));
  let lastTickAt = now();
  let stoppedOrExpired = false;
  const awakeMsSince = (tickAt: number): number => {
    const sinceLastTick = Math.max(0, tickAt - lastTickAt);
    const crossedSystemSleep = sinceLastTick > sleepGapMs;
    return crossedSystemSleep ? Math.min(sinceLastTick, tickMs) : sinceLastTick;
  };
  const progressProbeGrantsMoreTime = (): boolean => {
    try {
      return opts.progress?.() ?? false;
    } catch {
      return false;
    }
  };
  const check = () => {
    const tickAt = now();
    let paused = false;
    try {
      paused = opts.paused();
    } catch {
      paused = false;
    }
    if (!paused) runningMs += awakeMsSince(tickAt);
    lastTickAt = tickAt;
    if (!stoppedOrExpired && runningMs >= windowMs && runningMs < maxMs) {
      if (progressProbeGrantsMoreTime()) windowMs = Math.min(maxMs, windowMs + opts.limitMs);
    }
    opts.onTick?.(runningMs, windowMs);
    if (!stoppedOrExpired && runningMs >= windowMs) {
      stoppedOrExpired = true;
      clearInterval(timer);
      opts.onExpire();
    }
  };
  const timer = setInterval(check, tickMs);
  timer.unref?.();
  return {
    stop: () => {
      stoppedOrExpired = true;
      clearInterval(timer);
    },
    elapsed: () => runningMs,
    window: () => windowMs,
  };
}
