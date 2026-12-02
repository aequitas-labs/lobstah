import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const NEVER_RUNS_ON_A_WINDOWS_MACHINE = [
  [/^packages\/glass-ui\/ui\//, 'glass page (browser)'],
  [/^apps\/cli\/glass\//, 'local glass page entry (browser)'],
  [/^services\/wharf\//, 'wharf Worker'],
  [/^services\/telemetry\//, 'telemetry Worker'],
  [/^apps\/site\//, 'website'],
  [/^apps\/pet\//, 'macOS pet'],
  [/^docs\//, 'docs'],
  [/^[^/]+\.md$/, 'top-level Markdown'],
  [/^\.github\/(?!workflows\/ci\.yml$)/, 'GitHub files'],
];

const PAGE_IMPORTS = [
  /^vitest$/,
  /^happy-dom$/,
  /^node:fs$/,
  /^@lobstah\/core$/,
  /^\.\/glass-dom\.js$/,
  /^\.\/fixtures\//,
  /^\.\.\/src\/glass-page\.generated\.js$/,
  /^(\.\.\/)+services\/wharf\//,
  /^(\.\.\/)+packages\/glass-ui\//,
];

export function pageOnlyTest(file, read = (f) => fs.readFileSync(path.join(root, f), 'utf8')) {
  if (!/^apps\/cli\/test\/[^/]+\.test\.ts$/.test(file)) return false;
  let source;
  try {
    source = read(file);
  } catch {
    return false;
  }
  const imports = [...source.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2]);
  return imports.some((i) => /glass-page\.generated\.js$/.test(i)) && imports.every((i) => PAGE_IMPORTS.some((p) => p.test(i)));
}

export function windowsDecision(paths, read) {
  for (const file of paths) {
    if (NEVER_RUNS_ON_A_WINDOWS_MACHINE.some(([p]) => p.test(file))) continue;
    if (pageOnlyTest(file, read)) continue;
    return { windows: true, because: file };
  }
  return { windows: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const list = process.argv[2];
  const paths = fs
    .readFileSync(list, 'utf8')
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const decision = paths.length ? windowsDecision(paths) : { windows: true, because: '(no changed paths found)' };
  console.error(decision.windows ? `Windows runs: ${decision.because} can affect it.` : `Windows skips: none of the ${paths.length} changed paths run on a person's Windows machine.`);
  console.log(`windows=${decision.windows}`);
}
