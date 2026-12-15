import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendStatus, claimNext, complete, dispatchAttachmentsDir, enqueue, ensureLayout } from '@lobstah/core';
import { applyCull, applyRebuildOutput, planCull, planPressureCull, planRebuildOutput, removeWorktree, runCull } from '../src/cull.js';
import { mergedWorktreeUnsafe } from '../src/merged-worktree-safety.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const DAY = 86_400_000;

function age(p: string, days: number): void {
  const t = new Date(Date.now() - days * DAY);
  fs.utimesSync(p, t, t);
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function orphan(id: string, days: number): string {
  const repo = path.join(home, 'repo');
  if (!fs.existsSync(repo)) {
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    const remote = path.join(home, 'remote.git');
    git(home, 'clone', '-q', '--bare', repo, remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'fetch', '-q', 'origin');
  }
  const wt = path.join(home, 'worktrees', id);
  git(repo, 'worktree', 'add', '-q', '-b', id, wt);
  age(wt, days);
  return wt;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-cull-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(path.join(home, "config.toml"), "[limits]\nrecordRetentionDays = 14\n");
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

describe('planCull', () => {
  it.each(['orphan', 'trap'] as const)('reclaims a published %s with only tooling files and configured regenerated output', (kind) => {
    const wt = orphan(`generated-${kind}`, 30);
    git(wt, 'branch', '--set-upstream-to=origin/main');
    const generated = path.join(wt, 'apps', 'design', 'generated.ts');
    fs.mkdirSync(path.dirname(generated), { recursive: true });
    fs.writeFileSync(generated, 'initial output');
    git(wt, 'add', '.');
    git(wt, 'commit', '-qm', 'generated output');
    git(wt, 'push', '-q', 'origin', 'HEAD:main');
    fs.writeFileSync(generated, 'regenerated');
    for (const file of ['.ume/next.json', '.temp/note', '.temp-log', '.playwright-cli/state']) {
      fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
      fs.writeFileSync(path.join(wt, file), 'tool output');
    }
    fs.writeFileSync(path.join(wt, '.lobstah-trap'), JSON.stringify({ trapId: 'old-trap', ...(kind === 'trap' ? { createdBy: 'soak' } : {}) }));
    fs.writeFileSync(path.join(home, 'config.toml'), `[repos.r]\npath = ${JSON.stringify(path.join(home, 'repo'))}\nignoreDirty = ["apps/design/generated.ts"]\n`);
    age(wt, 30);
    expect(planCull(3, Date.now(), { measure: false }).map((i) => i.id)).toEqual([`generated-${kind}`]);
    expect(planPressureCull().map((i) => i.id)).toEqual([`generated-${kind}`]);
    expect(mergedWorktreeUnsafe(wt, [git(wt, 'rev-parse', 'HEAD')], 'main', new Map())).toBeUndefined();
    const plan = planCull(3, Date.now(), { measure: false });
    fs.writeFileSync(path.join(wt, 'real-edits.txt'), 'keep this');
    expect(planPressureCull()).toEqual([]);
    expect(planCull(3, Date.now(), { measure: false })).toEqual([]);
    expect(mergedWorktreeUnsafe(wt, [], 'main', new Map())).toBe('dirty (1 files)');
    expect(applyCull(plan)).toEqual([]);
    expect(fs.readFileSync(path.join(wt, 'real-edits.txt'), 'utf8')).toBe('keep this');
    fs.unlinkSync(path.join(wt, 'real-edits.txt'));
    expect(applyCull(plan).map((i) => i.id)).toEqual([`generated-${kind}`]);
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(path.join(home, 'repo'), 'branch', '--list', `generated-${kind}`)).toContain(`generated-${kind}`);
    if (kind === 'trap') expect(git(path.join(home, 'repo'), 'rev-parse', 'refs/lobstah/traps/old-trap')).toMatch(/^[a-f0-9]{40}$/);
  });
  it('flags old done entries and keeps recent ones', () => {
    for (const [id, days] of [['old1', 20], ['fresh1', 2]] as const) {
      fs.mkdirSync(path.join(home, 'done', id));
      age(path.join(home, 'done', id), days);
    }
    const plan = planCull(14);
    expect(plan.map((i) => `${i.kind}:${i.id}`)).toEqual(['done:old1']);
  });

  it('flags orphaned worktrees but never live or recently-done ones', () => {
    fs.mkdirSync(path.join(home, 'worktrees', 'live1'), { recursive: true });
    fs.mkdirSync(path.join(home, 'active', 'live1'));
    fs.mkdirSync(path.join(home, 'worktrees', 'recent1'));
    fs.mkdirSync(path.join(home, 'done', 'recent1'));
    orphan('ghost1', 30);
    const plan = planCull(14);
    expect(plan.map((i) => `${i.kind}:${i.id}`)).toEqual(['worktree:ghost1']);
  });

  it('applies the age cutoff to orphans, including its boundary, while pressure can take a recent published one', () => {
    const wt = orphan('recent-orphan', 1);
    expect(planCull(3, Date.now(), { measure: false })).toEqual([]);
    const modified = fs.statSync(wt).mtimeMs;
    expect(planCull(3, modified + 3 * DAY, { measure: false })).toEqual([]);
    expect(planCull(3, modified + 3 * DAY + 1, { measure: false }).map((i) => i.id)).toEqual(['recent-orphan']);
    expect(planPressureCull().map((i) => i.id)).toEqual(['recent-orphan']);
  });

  it('keeps dirty, unpublished, and unreadable orphans in retention and pressure passes', () => {
    const dirty = orphan('dirty-orphan', 30);
    fs.writeFileSync(path.join(dirty, 'notes.txt'), 'keep this');
    age(dirty, 30);
    const unpublished = orphan('unpublished-orphan', 30);
    git(unpublished, 'commit', '-q', '--allow-empty', '-m', 'local work');
    const unreadable = path.join(home, 'worktrees', 'not-a-checkout');
    fs.mkdirSync(unreadable);
    age(unreadable, 30);
    expect(planCull(3, Date.now(), { measure: false })).toEqual([]);
    expect(planPressureCull()).toEqual([]);
    for (const wt of [dirty, unpublished, unreadable]) expect(fs.existsSync(wt)).toBe(true);
  });

  it('removes only an old published orphan and keeps its branch', () => {
    const wt = orphan('published-orphan', 30);
    applyCull(planCull(3, Date.now(), { measure: false }));
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(path.join(home, 'repo'), 'branch', '--list', 'published-orphan')).toContain('published-orphan');
  });

  it('logs a worktree it could not remove, with the reason', () => {
    const wt = orphan('stuck-orphan', 30);
    fs.writeFileSync(path.join(home, 'worktrees', '.trash'), 'not a folder');
    const log: string[] = [];
    expect(applyCull(planCull(3, Date.now(), { measure: false }), (line) => log.push(line))).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^cull: kept worktree stuck-orphan \(cannot move it to .+\)$/);
    expect(git(wt, 'ls-files', '--deleted')).toBe('');
  });

  it('flags stale state for ids nothing knows, keeps state of known dispatches', () => {
    enqueue({ id: 'queued1', repo: 'r', brief: 'b' });
    appendStatus('queued1', 'work', 'working');
    appendStatus('lost1', 'work', 'failed');
    age(path.join(home, 'state', 'lost1.status'), 30);
    const plan = planCull(14);
    expect(plan.map((i) => `${i.kind}:${i.id}`)).toEqual(['state:lost1']);
  });

  it('never touches queue or active regardless of age', () => {
    enqueue({ id: 'q1', repo: 'r', brief: 'b' });
    age(path.join(home, 'queue', 'q1.json'), 60);
    fs.mkdirSync(path.join(home, 'active', 'a1'));
    age(path.join(home, 'active', 'a1'), 60);
    expect(planCull(14)).toEqual([]);
  });

  it('counts attachment bytes in the dry run and removes them with old state', () => {
    const done = path.join(home, 'done', 'old2');
    const attachments = dispatchAttachmentsDir('old2', 'work');
    fs.mkdirSync(done);
    fs.mkdirSync(attachments, { recursive: true });
    fs.writeFileSync(path.join(attachments, 'note.txt'), 'five!');
    age(done, 30);
    const plan = planCull(14);
    expect(plan.map((item) => `${item.kind}:${item.id}`)).toEqual(['done:old2', 'state:old2']);
    expect(plan.find((item) => item.kind === 'state')?.bytes).toBe(5);
    applyCull(plan);
    expect(fs.existsSync(attachments)).toBe(false);
    expect(fs.existsSync(done)).toBe(false);
  });

  it('keeps an old origin attachment while a live follow-up still references it', () => {
    const attachments = dispatchAttachmentsDir('origin', 'work');
    fs.mkdirSync(attachments, { recursive: true });
    const file = path.join(attachments, 'spec.txt');
    fs.writeFileSync(file, 'keep me');
    enqueue({ id: 'origin', repo: 'r', brief: 'first', attachments: [{ name: 'spec.txt', path: file, bytes: 7, type: 'text/plain' }] });
    claimNext('work');
    complete('origin', 'work');
    age(path.join(home, 'done', 'origin'), 30);
    enqueue({ id: 'child', repo: 'r', brief: 'next', followUp: 'origin' });
    const plan = planCull(14);
    expect(plan.map((item) => `${item.kind}:${item.id}`)).toContain('done:origin');
    expect(plan.map((item) => `${item.kind}:${item.id}`)).not.toContain('state:origin');
    applyCull(plan);
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me');
  });
});


function published(id: string, days: number, files: Record<string, string>): string {
  const wt = orphan(id, days);
  git(wt, 'branch', '--set-upstream-to=origin/main');
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
    fs.writeFileSync(path.join(wt, file), content);
  }
  git(wt, 'add', '.');
  git(wt, 'commit', '-qm', 'published files');
  git(wt, 'push', '-q', 'origin', `HEAD:${id}`);
  age(wt, days);
  return wt;
}

describe('generated-only changes', () => {
  const generatedFiles = { 'apps/design/lib/meta.generated.ts': 'v1', 'apps/design/public/prototypes/a/index.html': 'v1', 'src/app.ts': 'v1' };

  beforeEach(() => {
    published('generated-only', 30, generatedFiles);
    fs.writeFileSync(path.join(home, 'config.toml'), `[repos.r]\npath = ${JSON.stringify(path.join(home, 'repo'))}\n` +
      'generated = ["apps/design/lib/*.generated.ts", "apps/design/public/prototypes/**/*.html"]\n');
  });

  it('culls a worktree whose only changes are generated files and saves them as a patch', () => {
    const wt = path.join(home, 'worktrees', 'generated-only');
    fs.writeFileSync(path.join(wt, 'apps/design/lib/meta.generated.ts'), 'v2');
    fs.writeFileSync(path.join(wt, 'apps/design/public/prototypes/a/index.html'), 'v2');
    age(wt, 30);
    const plan = planCull(3, Date.now(), { measure: false });
    expect(plan.map((item) => item.id)).toEqual(['generated-only']);
    expect(applyCull(plan).map((item) => item.id)).toEqual(['generated-only']);
    expect(fs.existsSync(wt)).toBe(false);
    const archives = path.join(home, 'repo', '.git', 'lobstah', 'archives', 'generated-only');
    const [archive] = fs.readdirSync(archives);
    const patch = fs.readFileSync(path.join(archives, archive!, 'changes.patch'), 'utf8');
    expect(patch).toContain('+v2');
    expect(patch).toContain('apps/design/lib/meta.generated.ts');
    expect(patch).toContain('apps/design/public/prototypes/a/index.html');
    expect(fs.readdirSync(path.join(archives, archive!))).toEqual(['changes.patch']);
  });

  it.each([
    ['a real edit', 'src/app.ts'],
    ['an untracked file matching a generated glob', 'apps/design/lib/new.generated.ts'],
  ])('keeps a worktree with %s', (_label, file) => {
    const wt = path.join(home, 'worktrees', 'generated-only');
    fs.writeFileSync(path.join(wt, 'apps/design/lib/meta.generated.ts'), 'v2');
    fs.writeFileSync(path.join(wt, file), 'keep this');
    age(wt, 30);
    expect(planCull(3, Date.now(), { measure: false })).toEqual([]);
    expect(planPressureCull()).toEqual([]);
    expect(fs.readFileSync(path.join(wt, file), 'utf8')).toBe('keep this');
  });
});

describe.skipIf(process.platform === 'win32')('rebuildable output', () => {
  function withOutput(id: string): string {
    const wt = published(id, 0, { '.gitignore': 'node_modules/\n.next/\n.temp/\n', 'apps/web/page.ts': 'source' });
    for (const file of ['node_modules/pkg/index.js', 'apps/web/.next/server.js', '.temp/RunhomeDerivedData/Build/app', '.temp/notes.md']) {
      fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
      fs.writeFileSync(path.join(wt, file), Buffer.alloc(8192));
    }
    return wt;
  }

  it('strips ignored build output from an idle worktree and keeps the worktree', () => {
    const wt = withOutput('idle-output');
    const plan = planRebuildOutput(new Set(), true, []);
    expect(plan.map((item) => item.id)).toEqual(['idle-output']);
    expect(plan[0]!.targets.map((target) => path.relative(wt, target)).sort())
      .toEqual([path.join('.temp', 'RunhomeDerivedData'), path.join('apps', 'web', '.next'), 'node_modules']);
    expect(plan[0]!.bytes).toBeGreaterThanOrEqual(3 * 8192);
    expect(runCull(14, false, () => 0)).toMatch(/rebuildable output: [\d.]+ GB strippable in 1 idle worktree\(s\)/);
    expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(true);
    expect(applyRebuildOutput(plan, [])).toBe(1);
    for (const gone of ['node_modules', 'apps/web/.next', '.temp/RunhomeDerivedData']) expect(fs.existsSync(path.join(wt, gone))).toBe(false);
    expect(fs.readFileSync(path.join(wt, 'apps/web/page.ts'), 'utf8')).toBe('source');
    expect(fs.existsSync(path.join(wt, '.temp/notes.md'))).toBe(true);
  });

  it('never strips a directory that holds tracked files', () => {
    const wt = published('tracked-dist', 0, { '.gitignore': 'dist/\n', 'src/index.ts': 'source' });
    for (const file of ['fixtures/app/dist/index.js', 'packages/lib/dist/out.js']) {
      fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
      fs.writeFileSync(path.join(wt, file), 'built');
    }
    git(wt, 'add', '-f', 'fixtures/app/dist/index.js');
    git(wt, 'commit', '-qm', 'committed fixture output');
    fs.writeFileSync(path.join(wt, 'fixtures/app/dist/extra.js'), 'built');
    const plan = planRebuildOutput(new Set(), false, []);
    expect(plan.flatMap((item) => item.targets.map((target) => path.relative(wt, target)))).toEqual([path.join('packages', 'lib', 'dist')]);
    expect(applyRebuildOutput(plan, [])).toBe(1);
    expect(fs.existsSync(path.join(wt, 'packages/lib/dist'))).toBe(false);
    expect(fs.readFileSync(path.join(wt, 'fixtures/app/dist/index.js'), 'utf8')).toBe('built');
    expect(git(wt, 'status', '--porcelain')).toBe('');
  });

  it('never strips a worktree a process, live trap or active dispatch is using', async () => {
    const busy = withOutput('busy-output');
    const owned = withOutput('owned-output');
    fs.mkdirSync(path.join(home, 'active', 'owned-output'));
    const idlePlan = planRebuildOutput(new Set(), false, []);
    expect(idlePlan.map((item) => item.id)).toEqual(['busy-output']);
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: path.join(busy, 'apps', 'web'), stdio: 'ignore' });
    try {
      expect(planRebuildOutput(new Set(), false)).toEqual([]);
      expect(applyRebuildOutput(idlePlan)).toBe(0);
      expect(fs.existsSync(path.join(busy, 'node_modules'))).toBe(true);
    } finally {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    expect(planRebuildOutput(new Set(), false).map((item) => item.id)).toEqual(['busy-output']);
    fs.mkdirSync(path.join(home, 'soaking'), { recursive: true });
    fs.writeFileSync(path.join(home, 'soaking', 'busy-trap.json'), JSON.stringify({ trapId: 'busy-trap', worktree: busy }));
    expect(planRebuildOutput(new Set(), false, [])).toEqual([]);
    expect(applyRebuildOutput(idlePlan, [])).toBe(0);
    for (const wt of [busy, owned]) expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(true);
  }, 20_000);
});

it('archives uncommitted work before culling a finished dispatch and keeps it if archiving fails', () => {
  for (const failed of [false, true]) {
    const id = failed ? 'archive-fails' : 'archive-succeeds';
    const checkout = orphan(id, 30);
    enqueue({ id, repo: 'r', brief: 'finished work' });
    expect(claimNext('work')).toBe(id);
    appendStatus(id, 'work', 'done', 'finished');
    complete(id, 'work');
    fs.writeFileSync(path.join(checkout, 'unsaved'), 'keep this content');
    const archiveRoot = path.join(home, 'repo', '.git', 'lobstah');
    if (failed) {
      fs.rmSync(archiveRoot, { recursive: true, force: true });
      fs.writeFileSync(archiveRoot, 'cannot create archives here');
    }
    removeWorktree(id, checkout);
    expect(fs.existsSync(checkout)).toBe(failed);
    if (!failed) {
      const archives = path.join(archiveRoot, 'archives', id);
      const [name] = fs.readdirSync(archives);
      expect(fs.readFileSync(path.join(archives, name!, 'files', 'unsaved'), 'utf8')).toBe('keep this content');
    }
  }
});
