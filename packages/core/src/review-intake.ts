import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export interface IgnoredReviewRequest { url: string; reason: string }
export interface ReviewIntakeRecord { at: string; ignored: IgnoredReviewRequest[] }

const intakeFile = (): string => path.join(lobstahHome(), 'review-intake.json');

export function recordReviewIntake(ignored: IgnoredReviewRequest[], now = Date.now()): void {
  const file = intakeFile();
  const record: ReviewIntakeRecord = { at: new Date(now).toISOString(), ignored };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = uniqueTempPath(file);
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
  atomicRenameSync(temporary, file);
}

export function readReviewIntake(): ReviewIntakeRecord | undefined {
  try {
    const record = JSON.parse(fs.readFileSync(intakeFile(), 'utf8')) as ReviewIntakeRecord;
    return Array.isArray(record.ignored) ? record : undefined;
  } catch {
    return undefined;
  }
}
