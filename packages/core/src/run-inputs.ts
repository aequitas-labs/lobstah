export interface SealedInput {
  epk: string;
  iv: string;
  ct: string;
}

export type RunInputValues = Record<string, string | SealedInput>;

export const RUN_SEAL_INFO = 'lobstah run input v1';

export const RUN_LINE_SEAL_INFO = 'lobstah run line v1';

export function runLineSignedText(key: string, attempt: string, seq: number, secret: boolean, sealed: SealedInput): string {
  return JSON.stringify([RUN_LINE_SEAL_INFO, key, attempt, seq, secret, sealed.epk, sealed.iv, sealed.ct]);
}

export function isSealedInput(value: unknown): value is SealedInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (['epk', 'iv', 'ct'] as const).every((k) => typeof v[k] === 'string' && /^[A-Za-z0-9_-]{1,4096}$/.test(v[k] as string)) && Object.keys(v).length === 3;
}

export function runInputsText(inputs: RunInputValues): string {
  return JSON.stringify(
    Object.keys(inputs)
      .sort()
      .map((name) => {
        const v = inputs[name]!;
        return typeof v === 'string' ? [name, v] : [name, v.epk, v.iv, v.ct];
      }),
  );
}
