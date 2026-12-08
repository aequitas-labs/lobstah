import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspectSoakSite } from '../src/soak-site.js';
import { removeTempDir } from '../../../test/temp-dir.js';

function git(dir: string, ...args: string[]): void {
  const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
}

let root: string;
let primary: string;
let linked: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-site-'));
  primary = path.join(root, 'repo');
  linked = path.join(root, 'repo-wt');
  fs.mkdirSync(primary);
  git(primary, 'init', '-b', 'main');
  git(primary, 'config', 'user.email', 't@t');
  git(primary, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(primary, 'f'), 'x');
  git(primary, 'add', '.');
  git(primary, 'commit', '-m', 'init');
  git(primary, 'worktree', 'add', linked, '-b', 'side');
});
afterEach(() => {
  removeTempDir(root);
});

describe('inspectSoakSite', () => {
  const repos = () => ({ myrepo: { path: primary, trunk: 'main' } });

  it('flags the primary checkout and resolves its repo key', () => {
    const site = inspectSoakSite(primary, repos());
    expect(site?.primary).toBe(true);
    expect(site?.repoKey).toBe('myrepo');
  });

  it('a linked worktree is not primary but still resolves the repo key', () => {
    const site = inspectSoakSite(linked, repos());
    expect(site?.primary).toBe(false);
    expect(site?.repoKey).toBe('myrepo');
    const real = path.resolve(fs.realpathSync.native(linked));
    expect(site?.worktree).toBe(process.platform === 'win32' ? real.toLowerCase() : real);
  });

  it.each(['primary', 'linked'])('resolves absolute paths from a nested directory in the %s checkout', (checkout) => {
    const checkoutRoot = checkout === 'primary' ? primary : linked;
    const nested = path.join(checkoutRoot, 'nested');
    fs.mkdirSync(nested);
    expect(inspectSoakSite(nested, repos())).toEqual(inspectSoakSite(checkoutRoot, repos()));
  });

  it('an unconfigured repo yields no key; a non-repo yields nothing', () => {
    expect(inspectSoakSite(linked, {})?.repoKey).toBeUndefined();
    expect(inspectSoakSite(root, {})).toBeUndefined();
  });
});
