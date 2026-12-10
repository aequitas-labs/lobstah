import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Source } from '../src/types.js';
import { GithubSource } from '../src/sources/github.js';
import { LinearSource } from '../src/sources/linear.js';
import { removeTempDir } from '../../../test/temp-dir.js';

interface IssueSourceFixture {
  name: string;
  source: () => Source;
  response: unknown;
  brief: string;
}

const issueSources: IssueSourceFixture[] = [
  {
    name: 'GitHub',
    source: () => new GithubSource({
      repo: 'owner/project', key: 'demo', identity: 'worker', token: () => 'token',
      startLabel: 'lobstah', claimedLabel: 'claimed', prFeedback: false,
    }),
    response: [{ number: 42, title: 'Fix pickup', body: 'Issue details' }],
    brief: 'Fix pickup\n\nIssue details\n\nWhen the change is complete, commit it, push the branch, and open a PR against owner/project referencing #42.',
  },
  {
    name: 'Linear',
    source: () => new LinearSource({
      token: () => 'token', startState: 'Todo', claimedState: 'In Progress', doneState: 'In Review',
      route: { TEAM: 'demo' },
    }),
    response: { data: { issues: {
      nodes: [{ id: 'issue-id', identifier: 'TEAM-42', title: 'Fix pickup', description: 'Issue details', team: { key: 'TEAM', id: 'team-id' } }],
      pageInfo: { hasNextPage: false, endCursor: null },
    } } },
    brief: 'TEAM-42: Fix pickup\n\nIssue details\n\nWhen the change is complete, commit it, push the branch, and open a PR whose description includes "Fixes TEAM-42".',
  },
];

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-issue-hooks-'));
  process.env.LOBSTAH_HOME = home;
});
afterEach(() => {
  vi.unstubAllGlobals();
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

describe.each(issueSources)('$name issue brief hooks', ({ source, response, brief }) => {
  it.each([
    {
      name: 'repo issue hook',
      config: '[repos.demo.hooks.brief]\nissue = "Run the issue step."',
      suffix: '\n\nRun the issue step.',
    },
    {
      name: 'global all hook',
      config: '[hooks.brief]\nall = "Run the global step."',
      suffix: '\n\nRun the global step.',
    },
    {
      name: 'global and repo hooks in order',
      config: '[hooks.brief]\nissue = "Global issue."\nall = "Global all."\n[repos.demo.hooks.brief]\nissue = "Repo issue."\nall = "Repo all."',
      suffix: '\n\nGlobal issue.\n\nGlobal all.\n\nRepo issue.\n\nRepo all.',
    },
    {
      name: 'repo without hooks',
      config: '[repos.other]\npath = "/other"\n[repos.other.hooks.brief]\nissue = "Other repo step."\nall = "Other repo all."',
      suffix: '',
    },
  ])('applies $name', async ({ config, suffix }) => {
    fs.writeFileSync(path.join(home, 'config.toml'), `[repos.demo]\npath = "/demo"\n${config}\n`);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(response), { status: 200 }));

    const items = await source().poll();

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'issue', repoKey: 'demo', brief: brief + suffix });
  });
});
