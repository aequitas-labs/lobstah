import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const out = path.join(root, 'build', 'bin');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const version = process.argv[2] ?? '0.0.0-dev';
const onlyTarget = process.argv[3];

const targets = [
  ['bun-darwin-arm64', 'lobstah-darwin-arm64'],
  ['bun-darwin-x64', 'lobstah-darwin-x64'],
  ['bun-linux-x64', 'lobstah-linux-x64'],
  ['bun-linux-arm64', 'lobstah-linux-arm64'],
  ['bun-windows-x64', 'lobstah-windows-x64.exe'],
];

for (const [target, name] of targets) {
  if (onlyTarget && !target.includes(onlyTarget)) continue;
  execFileSync(
    'bun',
    [
      'build', '--compile', `--target=${target}`,
      '--external', '@anthropic-ai/claude-agent-sdk',
      '--external', '@openai/codex-sdk',
      '--define', `process.env.LOBSTAH_BUILD_VERSION=${JSON.stringify(version)}`,
      'apps/cli/src/main.ts',
      'apps/cli/src/glass-snapshot-worker.ts',
      '--outfile', path.join(out, name),
    ],
    { cwd: root, stdio: 'inherit' },
  );
  console.log(`built ${name} @ ${version}`);
}
