import * as fs from 'node:fs';
import * as path from 'node:path';
import { uniqueTempPath, lobstahHome } from '@lobstah/core';
import type { MergeView, MergeViewPr } from '@lobstah/core';

export type { MergeView, MergeViewPr } from '@lobstah/core';

function viewPath(): string {
  return path.join(lobstahHome(), 'pickup', 'merge-view.json');
}

export function readMergeView(): MergeView | undefined {
  try {
    return JSON.parse(fs.readFileSync(viewPath(), 'utf8')) as MergeView;
  } catch {
    return undefined;
  }
}

export function writeMergeView(view: MergeView): void {
  const file = viewPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(view, null, 2));
  fs.renameSync(tmp, file);
}

const RECENT_RETENTION_MS = 48 * 3600_000;

export async function recordMergeView(
  repo: string,
  open: MergeViewPr[],
  disposition: (n: number) => Promise<'open' | 'merged' | 'closed'>,
  now = new Date(),
): Promise<void> {
  const prev = readMergeView();
  const recent = (prev?.recent ?? []).filter((r) => now.getTime() - Date.parse(r.at) < RECENT_RETENTION_MS);
  const stillOpen = new Set(open.map((p) => p.number));
  for (const was of prev?.open ?? []) {
    if (stillOpen.has(was.number)) continue;
    try {
      const leftAs = await disposition(was.number);
      const transientListingGap = leftAs === 'open';
      if (transientListingGap) continue;
      recent.push({ number: was.number, url: was.url, disposition: leftAs, at: now.toISOString() });
    } catch {
    }
  }
  writeMergeView({ updatedAt: now.toISOString(), repo, open, recent });
}

export function readPickupMap(): Record<string, { uuid: string; kind: string; lastReported?: string }> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(lobstahHome(), 'pickup', 'state.json'), 'utf8')) as {
      map?: Record<string, { uuid: string; kind: string; lastReported?: string }>;
    };
    return raw.map ?? {};
  } catch {
    return {};
  }
}
