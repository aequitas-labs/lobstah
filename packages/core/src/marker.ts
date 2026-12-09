import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lobstahHome, uniqueTempPath } from './paths.js';

export const HIDDEN_MARKER = /<!-- lobstah(?::[^>]*)? -->/;

export function installId(): string {
  const file = path.join(lobstahHome(), 'install-id');
  try { return fs.readFileSync(file, 'utf8').trim(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, `${randomUUID()}\n`);
  try {
    fs.linkSync(temporary, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    fs.unlinkSync(temporary);
  }
  return fs.readFileSync(file, 'utf8').trim();
}

export function roleMarker(role: 'reply' | 'review', detail?: string): string {
  return `<!-- lobstah:${role} install=${installId()}${detail ? ` ${detail}` : ''} -->`;
}

export function markerRole(marker: string): { role: 'reply' | 'review'; install: string } | undefined {
  const found = /^<!-- lobstah:(reply|review) install=([^\s>]+)(?: [^>]+)? -->$/.exec(marker);
  return found ? { role: found[1] as 'reply' | 'review', install: found[2]! } : undefined;
}

export function hiddenMarker(tag?: string): string {
  return roleMarker('reply', tag ? `dispatch=${tag}` : undefined);
}

export function markRepliesRule(tag?: string): string {
  return `End every comment or reply you post on the PR with \`${hiddenMarker(tag)}\` so lobstah knows you wrote it.`;
}
