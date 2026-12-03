import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

const sourceTreesBesidesOwnSrc: Record<string, string[]> = {
  'apps/cli': ['apps/cli/glass', 'packages/glass-ui/ui'],
};

function newest(dir: string): { file: string; mtimeMs: number } | undefined {
  let best: { file: string; mtimeMs: number } | undefined;
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full);
      } else {
        const { mtimeMs } = fs.statSync(full);
        if (!best || mtimeMs > best.mtimeMs) best = { file: full, mtimeMs };
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return best;
}

interface TscBuiltPackage {
  dir: string;
  main: string;
}

function tscBuiltPackages(): TscBuiltPackage[] {
  return ['apps', 'packages'].flatMap((group) => fs.readdirSync(path.join(root, group)).flatMap((name) => {
    const dir = `${group}/${name}`;
    let manifest: { main?: string; scripts?: { build?: string } };
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
    } catch {
      return [];
    }
    return manifest.main && manifest.scripts?.build?.includes('tsc') ? [{ dir, main: manifest.main }] : [];
  }));
}

export function staleBuild(): string | undefined {
  for (const { dir, main } of tscBuiltPackages()) {
    let lastBuiltAtEntryMtime: number;
    try {
      lastBuiltAtEntryMtime = fs.statSync(path.join(root, dir, main)).mtimeMs;
    } catch {
      return `${dir} has no build. Run \`pnpm build\`, then run the tests again.`;
    }
    for (const input of [`${dir}/src`, ...(sourceTreesBesidesOwnSrc[dir] ?? [])]) {
      const source = newest(path.join(root, input));
      if (source && source.mtimeMs > lastBuiltAtEntryMtime) {
        const file = path.relative(root, source.file).split(path.sep).join('/');
        return `${dir}/dist is older than ${file}, so this test would run the last build instead of the checkout. Run \`pnpm build\`, then run the tests again.`;
      }
    }
  }
  return undefined;
}

let checked: string | undefined | null = null;

beforeAll(() => {
  const testPath = expect.getState().testPath;
  if (!testPath) return;
  const text = fs.readFileSync(testPath, 'utf8');
  if (!/dist\/main\.js|from '@lobstah\//.test(text)) return;
  if (checked === null) checked = staleBuild();
  if (checked) throw new Error(checked);
});
