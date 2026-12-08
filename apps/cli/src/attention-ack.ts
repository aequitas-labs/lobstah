import { acknowledgeReview, loadConfig } from '@lobstah/core';
import { currentAck, writeAck } from './acks.js';
import { isHostedKey } from './hosted-view.js';
import type { TendAttention } from './tend.js';
import { ackHostedItem } from './wharf-commands.js';

export interface WalkingAck {
  key: string;
  stateHash: string;
  at: string;
  by: string;
}

export async function ackWalkingItem(item: Pick<TendAttention, 'key' | 'kind' | 'stateHash'>, by: string): Promise<WalkingAck> {
  const { key, stateHash } = item;
  if (item.kind === 'review' || item.kind === 'review:rereview') {
    if (!acknowledgeReview(key)) throw new Error('no such review');
    return { key, stateHash, at: new Date().toISOString(), by };
  }
  if (isHostedKey(key)) {
    const ack = await ackHostedItem(loadConfig(), key);
    return { key, stateHash, at: ack.at, by: ack.by };
  }
  const ack = currentAck(key, stateHash) ?? { key, kind: item.kind, stateHash, at: new Date().toISOString(), by };
  writeAck(ack);
  return { key, stateHash, at: ack.at, by: ack.by };
}
