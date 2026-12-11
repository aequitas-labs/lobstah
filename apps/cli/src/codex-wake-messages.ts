import fs from 'node:fs';
import path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath, type TrapRegistration } from '@lobstah/core';

interface DeliveredMessages { sessionId: string; messages: string[] }
const deliveryFile = (trap: TrapRegistration): string => path.join(lobstahHome(), 'codex-send-wakes', `${encodeURIComponent(trap.trapId)}.json`);

export function deliveredCodexMessages(trap: TrapRegistration): string[] {
  try {
    const old = JSON.parse(fs.readFileSync(deliveryFile(trap), 'utf8')) as DeliveredMessages;
    return old.sessionId === trap.sessionId ? old.messages : [];
  } catch { return []; }
}

export function recordCodexMessageDelivery(trap: TrapRegistration, messages: string[]): void {
  const file = deliveryFile(trap);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify({ sessionId: trap.sessionId, messages: [...new Set([...deliveredCodexMessages(trap), ...messages])] } satisfies DeliveredMessages));
  atomicRenameSync(tmp, file);
}
