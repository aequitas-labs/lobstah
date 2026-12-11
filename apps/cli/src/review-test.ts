import fs from 'node:fs';
import * as path from 'node:path';
import {
  laneDirs, laneOf, recordUnfinishedReviewTest, reviewDraftNowNote, reviewTestTimeoutMinutes,
  reviewWindowRemainingMs, runReviewTest, unfinishedReviewTestFinding,
} from '@lobstah/core';
import type { Descriptor, Lane, ReviewTestLimits, ReviewTestOutcome } from '@lobstah/core';

export const REVIEW_TEST_STOPPED_EXIT = 124;

function reviewTestLimits(id: string, lane: Lane): ReviewTestLimits | undefined {
  try {
    return (JSON.parse(fs.readFileSync(path.join(laneDirs(lane).active, id, 'descriptor.json'), 'utf8')) as Descriptor).reviewTests;
  } catch {
    return undefined;
  }
}

export function reviewTestReport(id: string, command: string, outcome: Extract<ReviewTestOutcome, { outcome: 'stopped' }>): string {
  const why = outcome.stop === 'deadline' ? 'the review is near the end of its time' : `it ran ${reviewTestTimeoutMinutes(outcome.ranMs)} min`;
  return `review-test: stopped \`${command}\` because ${why}. The review will note: ${unfinishedReviewTestFinding({ command, ranMs: outcome.ranMs })}\n${reviewDraftNowNote(id)}`;
}

export async function reviewTestCommand(positionals: string[]): Promise<number> {
  const [id, ...command] = positionals;
  if (!id || !command.length) throw new Error('usage: lobstah review-test <dispatch-id> -- <command>');
  const lane = laneOf(id);
  const limits = lane ? reviewTestLimits(id, lane) : undefined;
  if (!lane || !limits) throw new Error(`${id} is not a running review job`);
  const commandLine = command.join(' ');
  const outcome = await runReviewTest({
    command,
    limits,
    windowRemainingMs: () => reviewWindowRemainingMs(id, lane),
  });
  if (outcome.outcome === 'finished') return outcome.exitCode;
  recordUnfinishedReviewTest(limits.draftDir, { command: commandLine, ranMs: outcome.ranMs });
  process.stderr.write(`${reviewTestReport(id, commandLine, outcome)}\n`);
  return REVIEW_TEST_STOPPED_EXIT;
}
