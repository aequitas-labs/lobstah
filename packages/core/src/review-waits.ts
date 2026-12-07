import * as fs from 'node:fs';
import * as path from 'node:path';
import { readTurnWaits } from './turn-owner.js';

interface UmePark {
  artifacts?: unknown;
  session?: unknown;
}

export function hasLiveReviewWait(sessionId: string | undefined, cwd: string | undefined): boolean {
  if (sessionId && readTurnWaits(sessionId).length > 0) return true;
  if (!cwd) return false;
  try {
    const state = JSON.parse(fs.readFileSync(path.join(cwd, '.ume', 'next.json'), 'utf8')) as { park?: UmePark | null };
    const park = state.park;
    return !!park && Array.isArray(park.artifacts) && park.artifacts.some(artifact => typeof artifact === 'string' && artifact.length > 0) &&
      (park.session == null || park.session === sessionId);
  } catch {
    return false;
  }
}
