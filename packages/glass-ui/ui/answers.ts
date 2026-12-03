export type GlassRead<T> = { ok: true; status: number; data: T } | { ok: false; status: number };

export interface GlassVerdict {
  ok?: boolean;
  reason?: string;
}

export interface GlassWrite<T> {
  ok: boolean;
  status: number;
  body: T;
}
