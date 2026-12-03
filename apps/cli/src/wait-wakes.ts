import { QUIET_NOTICE_KINDS, quietWait, readRequest } from '@lobstah/core';
import type { Notice, ReplyEvent, TodoDueEvent, WatchAttention } from '@lobstah/core';
import type { NotifyEvent } from '@lobstah/supervisor';
import type { Digest } from './digest.js';

const statusKey = (id: string, verb: string, at: string) => JSON.stringify(['status', id, verb, at]);

export function helmWakeKeys(batch: {
  events?: readonly NotifyEvent[];
  watches?: readonly WatchAttention[];
  notices?: readonly Notice[];
  replies?: readonly ReplyEvent[];
  todos?: readonly TodoDueEvent[];
}): string[] {
  return [
    ...(batch.events ?? []).filter(e => e.entry.verb !== 'working' && !quietWait(e.entry)).map(e => statusKey(e.id, e.entry.verb, e.entry.at)),
    ...(batch.watches ?? []).flatMap(w => w.events.map(e => JSON.stringify(['watch', w.watch.key, e.seq]))),
    ...(batch.notices ?? []).filter(n => !n.quiet && !QUIET_NOTICE_KINDS.includes(n.kind))
      .map(n => JSON.stringify(['notice', n.kind, n.refId, n.stateHash ?? n.seq])),
    ...(batch.replies ?? []).map(r => JSON.stringify(['reply', r.id, r.entry.at])),
    ...(batch.todos ?? []).map(t => JSON.stringify(['todo', t.grounds, t.id, t.firedAt])),
  ];
}

export function digestWakeKeys(d: Digest): string[] {
  return [
    ...d.landed.map(e => statusKey(e.id, e.verb, e.at)),
    ...d.arisen.filter(e => e.at !== undefined).map(e => statusKey(e.id, e.verb, e.at!)),
  ];
}

function wakeLabels(batch: Parameters<typeof helmWakeKeys>[0]): string[] {
  const short = (id: string | undefined) => (id ? ` ${id.slice(0, 8)}` : '');
  return [
    ...(batch.todos ?? []).map((t) => `todo ${t.id}`),
    ...(batch.events ?? []).map((e) => `${e.entry.verb}${short(e.id)}`),
    ...(batch.watches ?? []).map((w) => `watch ${w.watch.key}`),
    ...(batch.notices ?? []).map((n) => {
      if (n.kind !== 'decision-answer') return `${n.kind}${short(n.refId)}`;
      const key = n.refId ? String(readRequest(n.refId)?.payload.key ?? '') : '';
      return `answer${short(key.replace(/^decision:/, '') || n.refId)}`;
    }),
    ...(batch.replies ?? []).map((r) => `reply${short(r.id)}`),
  ];
}

export function wakeIndex(batch: Parameters<typeof helmWakeKeys>[0]): string {
  const labels = wakeLabels(batch);
  return `wake[${labels.length}]: ${labels.join(', ')}`;
}
