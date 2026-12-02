import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';

export function resolveOnPath(bin: string, pathVar: string | undefined = process.env.PATH): string | undefined {
  if (!pathVar) return undefined;
  const names = process.platform === 'win32' ? [bin, `${bin}.exe`, `${bin}.cmd`, `${bin}.bat`] : [bin];
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
      }
    }
  }
  return undefined;
}

export function onPath(bin: string, pathVar: string | undefined = process.env.PATH): boolean {
  return resolveOnPath(bin, pathVar) !== undefined;
}

export function packagePresent(specifier: string, fromFile: string = import.meta.url): boolean {
  const require_ = createRequire(fromFile);
  try {
    require_.resolve(specifier);
    return true;
  } catch {
  }
  for (const dir of require_.resolve.paths(specifier) ?? []) {
    if (fs.existsSync(path.join(dir, specifier, 'package.json'))) return true;
  }
  return false;
}

export function detectHarnesses(): string[] {
  const out: string[] = [];
  if (onPath('claude') || packagePresent('@anthropic-ai/claude-agent-sdk')) out.push('claude');
  if (onPath('codex') || packagePresent('@openai/codex-sdk')) out.push('codex');
  return out;
}

export function codexInvocation(argv: string[], pathVar: string | undefined = process.env.PATH): { file: string; argv: string[] } | undefined {
  if (onPath('codex', pathVar)) return { file: 'codex', argv };
  const require_ = createRequire(import.meta.url);
  try {
    const cli = require_.resolve('@openai/codex/bin/codex.js');
    return { file: process.execPath, argv: [cli, ...argv] };
  } catch {
  }
  for (const dir of require_.resolve.paths('@openai/codex') ?? []) {
    const cli = path.join(dir, '@openai', 'codex', 'bin', 'codex.js');
    if (fs.existsSync(cli)) return { file: process.execPath, argv: [cli, ...argv] };
  }
  return undefined;
}
