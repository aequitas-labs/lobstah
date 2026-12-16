import * as fs from 'node:fs';
import { localModel } from './worker-metadata.js';

interface ClaudeAssistantRecord {
  type?: string;
  sessionId?: string;
  isSidechain?: boolean;
  agentId?: string;
  message?: { model?: unknown };
}

export function claudeSessionModel(transcriptPath: string, sessionId: string): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    const offset = Math.max(0, stat.size - 1024 * 1024);
    const buffer = Buffer.alloc(stat.size - offset);
    const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const lines = buffer.subarray(0, count).toString('utf8').split('\n');
    if (offset > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      let record: ClaudeAssistantRecord;
      try { record = JSON.parse(lines[i]) as ClaudeAssistantRecord; } catch { continue; }
      if (!record || record.type !== 'assistant' || record.sessionId !== sessionId || record.isSidechain || record.agentId) continue;
      const model = localModel(record.message?.model);
      if (model) return model;
    }
  } catch {
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return null;
}
