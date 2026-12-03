import * as fs from 'node:fs';
import * as path from 'node:path';
import { dispatchPrUrls, laneDirs } from '@lobstah/core';
import type { Evidence } from '@lobstah/core';

export function prUrlKey(url: string): string {
  return url.replace(/\/+$/, '');
}

export function prEvidenceIndex(): Map<string, string> {
  const byUrl = new Map<string, { uuid: string; mtime: number }>();
  const stateDir = laneDirs('work').state;
  let files: string[];
  try {
    files = fs.readdirSync(stateDir).filter((f) => f.endsWith('.evidence'));
  } catch {
    return new Map();
  }
  for (const f of files) {
    const file = path.join(stateDir, f);
    try {
      const urls = dispatchPrUrls(JSON.parse(fs.readFileSync(file, 'utf8')) as Evidence);
      for (const url of urls) {
      const key = prUrlKey(url);
      const mtime = fs.statSync(file).mtimeMs;
      const newestEvidenceSoFar = byUrl.get(key);
      if (!newestEvidenceSoFar || mtime > newestEvidenceSoFar.mtime) byUrl.set(key, { uuid: f.slice(0, -'.evidence'.length), mtime });
      }
    } catch {
    }
  }
  return new Map([...byUrl].map(([url, v]) => [url, v.uuid]));
}
