export type SessionIdSource = 'flag' | 'stdin' | 'env';

export interface ResolvedSession {
  id: string;
  source: SessionIdSource;
  from: string;
}

export const SESSION_ENV_KEYS = ['CLAUDE_CODE_SESSION_ID'] as const;

export function resolveSessionId(opts: {
  flag?: string;
  stdin?: () => string | undefined;
  env?: NodeJS.ProcessEnv;
}): ResolvedSession | undefined {
  if (opts.flag) return { id: opts.flag, source: 'flag', from: '--session' };
  const fromStdin = opts.stdin?.();
  if (fromStdin) return { id: fromStdin, source: 'stdin', from: 'hook stdin' };
  const env = opts.env ?? process.env;
  for (const key of SESSION_ENV_KEYS) {
    const v = env[key]?.trim();
    if (v) return { id: v, source: 'env', from: `$${key}` };
  }
  return undefined;
}

export function explainRefusal(refusal: string, who: ResolvedSession | undefined): string {
  if (!who) return `${refusal} (no --session given and none resolved from the environment)`;
  const override = who.source === 'flag' ? '' : '; pass --session to override';
  return `${refusal} (resolved session ${who.id} from ${who.from}${override})`;
}
