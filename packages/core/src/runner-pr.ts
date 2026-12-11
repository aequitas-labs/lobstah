import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readEvidence, mergeEvidence } from './evidence.js';
import { hiddenMarker } from './marker.js';
import { dispatchPrUrls, parsePrRef } from './pr.js';
import { resolveOnPath } from './harness.js';
import { readWatch, removeWatch } from './watch.js';
import type { Lane } from './types.js';

export type RunnerPrCommand = (args: string[], input?: string) => Promise<string>;

const githubCommand: RunnerPrCommand = async (args, input) => {
  const executable = resolveOnPath('gh') ?? 'gh';
  const exec = promisify(execFile);
  const running = exec(executable, args, {
    encoding: 'utf8', timeout: 15_000,
    shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable),
  });
  if (input !== undefined) running.child.stdin?.end(input);
  return (await running).stdout.trim();
};

export async function retireRunnerPr(
  id: string,
  lane: Lane,
  reported: readonly string[],
  command: RunnerPrCommand = githubCommand,
): Promise<string | undefined> {
  const evidence = readEvidence(id, lane);
  const placeholder = parsePrRef(evidence.runnerPrUrl ?? evidence.prUrl ?? '');
  const realPr = reported.map(parsePrRef).find((ref) => ref && ref.key !== placeholder?.key);
  if (!placeholder || !realPr || reported.some((url) => parsePrRef(url)?.key === placeholder.key)) return undefined;
  if (placeholder.owner !== realPr.owner || placeholder.repo !== realPr.repo) return undefined;
  if (!evidence.runnerPrUrl) {
    const view = JSON.parse(await command(['pr', 'view', placeholder.url, '--json', 'title,isDraft,state'])) as {
      title: string;
      isDraft: boolean;
      state: string;
    };
    if (view.title !== `lobstah ${id.slice(0, 8)}` || !view.isDraft || view.state !== 'OPEN') return undefined;
  }
  await command(['pr', 'comment', placeholder.url, '--body-file', '-'], `Continued in ${realPr.url}. ${hiddenMarker()}`);
  await command(['pr', 'close', placeholder.url]);
  const watch = readWatch(placeholder.key);
  if (watch?.owner === `dispatch:${id}`) removeWatch(placeholder.key);
  const current = readEvidence(id, lane);
  const urls = dispatchPrUrls({ prUrls: [...reported, ...dispatchPrUrls(current)] }).filter((url) => url !== placeholder.url);
  const positions = { ...current.prPositions };
  delete positions[placeholder.url];
  mergeEvidence(id, lane, {
    prUrl: realPr.url,
    prUrls: urls,
    prPositions: positions,
    runnerPrUrl: undefined,
    ...(current.pr?.url === placeholder.url ? { pr: undefined } : {}),
  });
  return placeholder.url;
}
