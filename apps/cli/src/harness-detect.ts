import { harnessFromSessionId } from '@lobstah/core';

export type Harness = 'claude' | 'codex';
export type HarnessSource = 'flag' | 'prior' | 'env' | 'session-id';

export interface HarnessResolution {
  harness?: Harness;
  source?: HarnessSource;
  reason?: string;
}

export { harnessFromSessionId };

export function detectHarness(opts: {
  flag?: string;
  prior?: string;
  sessionId?: string;
  env?: NodeJS.ProcessEnv;
}): HarnessResolution {
  if (opts.flag !== undefined) {
    if (opts.flag !== 'claude' && opts.flag !== 'codex') {
      return { reason: `--harness must be claude or codex, got "${opts.flag}"` };
    }
    return { harness: opts.flag, source: 'flag' };
  }
  if (opts.prior === 'claude' || opts.prior === 'codex') return { harness: opts.prior, source: 'prior' };
  const keys = Object.keys(opts.env ?? process.env);
  const claude = keys.some((k) => k.startsWith('CLAUDE'));
  const codex = keys.some((k) => k.startsWith('CODEX'));
  if (claude !== codex) return { harness: claude ? 'claude' : 'codex', source: 'env' };
  const byId = harnessFromSessionId(opts.sessionId);
  if (byId) return { harness: byId, source: 'session-id' };
  return {
    reason:
      (claude ? 'both CLAUDE* and CODEX* are set' : 'neither CLAUDE* nor CODEX* is set') +
      ` and the session id ${opts.sessionId ? `"${opts.sessionId}"` : '(none)'} is neither a UUIDv7 (Codex) nor a UUIDv4 (Claude Code)`,
  };
}
