import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from '@lobstah/core';
import type { ReviewOptInIdentity } from '@lobstah/core';

export interface PendingReviewRequest {
  owner: string;
  repo: string;
  number: number;
  optIn: ReviewOptInIdentity;
  before: string;
}

export interface ReviewIntakeProgress {
  searches: Record<string, string>;
  requests: PendingReviewRequest[];
}

function progressFile(identity: string): string {
  const account = createHash('sha256').update(identity.toLowerCase()).digest('hex');
  return path.join(lobstahHome(), 'pickup', `review-intake-${account}.json`);
}

export function readReviewIntakeProgress(identity: string): ReviewIntakeProgress {
  try {
    return JSON.parse(fs.readFileSync(progressFile(identity), 'utf8')) as ReviewIntakeProgress;
  } catch {
    return { searches: {}, requests: [] };
  }
}

export function writeReviewIntakeProgress(identity: string, progress: ReviewIntakeProgress): void {
  const file = progressFile(identity);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, `${JSON.stringify(progress)}\n`);
  atomicRenameSync(temporary, file);
}
