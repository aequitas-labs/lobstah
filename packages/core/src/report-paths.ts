import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { lobstahHome } from './paths.js';

function inside(root: string, file: string): boolean {
  const relative = path.relative(fs.realpathSync(root), file);
  return relative !== '' && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
}

export function localReportPath(input: string): string | undefined {
  const expanded = input.startsWith('~/.lobstah/') ? path.join(lobstahHome(), input.slice('~/.lobstah/'.length))
    : input.startsWith('~/') ? path.join(os.homedir(), input.slice(2)) : input;
  if (!path.isAbsolute(expanded) || path.extname(expanded).toLowerCase() !== '.md') return undefined;
  try {
    const file = fs.realpathSync(expanded);
    if (!fs.statSync(file).isFile() || path.extname(file).toLowerCase() !== '.md') return undefined;
    if (inside(lobstahHome(), file)) return file;
    let directory = path.dirname(file);
    for (;;) {
      const git = path.join(directory, '.git');
      if (fs.existsSync(git) && fs.statSync(git).isFile() && /^gitdir: /m.test(fs.readFileSync(git, 'utf8'))) return file;
      const parent = path.dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  } catch {
    return undefined;
  }
}

export function fileReportKey(file: string): string {
  return `report:file:${Buffer.from(file).toString('base64url')}`;
}

export function fileReportPath(key: string): string | undefined {
  const encoded = /^report:file:([A-Za-z0-9_-]+)$/.exec(key)?.[1];
  if (!encoded) return undefined;
  const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
  return fileReportKey(decoded) === key ? localReportPath(decoded) : undefined;
}
