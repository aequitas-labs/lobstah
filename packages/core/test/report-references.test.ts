import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askDecision, decisionDir, decisionReportReferences, dispatchReportKey, ensureLayout, fileReport, readDecision, readReport, readReportMarkdown, reportMarkdownPath, resolveReportReference } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const ID = 'aaaaaaaa-1111-4000-8000-000000000001';
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-report-references-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

function report(lane: 'work' | 'chore' = 'work') {
  const file = path.join(home, 'findings.md');
  fs.writeFileSync(file, '# Findings\n\nKeep this report close.');
  return fileReport({ key: dispatchReportKey(ID, lane), file, author: 'kind-crab', fallbackTitle: 'Findings', maxBytes: 10000, dispatch: ID, lane });
}
const ask = (detailText = '', dispatch?: string, lane?: 'work' | 'chore') => askDecision({ title: 'Ship this?', detailText, dispatch, lane, askedBy: 'helm', maxBytes: 10000 }).meta;

it.each(['work', 'chore'] as const)('stores the %s dispatch report on its card', (lane) => {
  const filed = report(lane);
  expect(ask('', ID, lane).references).toEqual([{ kind: 'report', key: filed.key }]);
});

it.each(['key', 'id', 'short id', 'path', 'tilde path'] as const)('detects a report from a %s in the detail', (source) => {
  const filed = report();
  const mention = { key: filed.key, id: ID, 'short id': ID.slice(0, 8), path: reportMarkdownPath(filed.key)!, 'tilde path': `~/.lobstah/state/${ID}/report.md` }[source];
  expect(ask(`Read \`${mention}\` before deciding.`).references).toEqual([{ kind: 'report', key: filed.key }]);
});

it('adds a late report to an older card at display time without changing the stored card', () => {
  const card = ask(`Report: ~/.lobstah/state/${ID}/report.md`, ID);
  expect(card.references).toBeUndefined();
  const filed = report();
  expect(decisionReportReferences(card, `Report: ~/.lobstah/state/${ID}/report.md`)).toEqual([{ kind: 'report', key: filed.key }]);
  expect(readDecision(card.key)?.references).toBeUndefined();
  expect(fs.existsSync(path.join(decisionDir(card.key)!, 'decision.json'))).toBe(true);
});

it('deduplicates reports from explicit references, dispatches and several mentions', () => {
  const filed = report();
  const references = [{ kind: 'report' as const, key: filed.key }];
  expect(decisionReportReferences({ dispatch: ID, references }, `${filed.key}\n${ID}\n${reportMarkdownPath(filed.key)}`)).toEqual(references);
});

it('keeps a missing path or dispatch as plain detail and preserves explicit missing references', () => {
  const detail = `Missing ~/.lobstah/state/${ID}/report.md and ${ID}`;
  expect(ask(detail, ID).references).toBeUndefined();
  const filed = report();
  fs.rmSync(reportMarkdownPath(filed.key)!);
  expect(ask(detail, ID).references).toBeUndefined();
  expect(decisionReportReferences({ references: [{ kind: 'report', key: filed.key }] }, detail)).toEqual([{ kind: 'report', key: filed.key }]);
});

it('opens a Markdown path under the lobstah home in the existing report view', () => {
  const file = path.join(home, 'source findings.md');
  fs.writeFileSync(file, '# Source findings\n\nThe original report.');
  const references = ask(`Read \`${file}\`.`).references!;
  expect(references).toHaveLength(1);
  expect(readReport(references[0]!.key)).toMatchObject({ title: 'Source findings', bytes: fs.statSync(file).size });
  expect(readReportMarkdown(references[0]!.key)).toContain('The original report.');
  fs.rmSync(file);
  expect(readReport(references[0]!.key)).toBeUndefined();
  expect(readReportMarkdown(references[0]!.key)).toBeUndefined();
});

it('accepts a worktree Markdown path and refuses files outside allowed roots', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-report-worktree-'));
  try {
    const file = path.join(outside, 'report.md');
    fs.writeFileSync(file, '# Worktree findings');
    expect(resolveReportReference(file)).toBeUndefined();
    fs.writeFileSync(path.join(outside, '.git'), 'gitdir: /repo/.git/worktrees/findings\n');
    const key = resolveReportReference(file)!;
    expect(readReportMarkdown(key)).toBe('# Worktree findings');
    fs.rmSync(path.join(outside, '.git'));
    expect(readReportMarkdown(key)).toBeUndefined();
  } finally { removeTempDir(outside); }
});

it.runIf(process.platform !== 'win32')('does not follow a Markdown symlink outside the allowed roots', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-private-report-'));
  try {
    const file = path.join(outside, 'private.md');
    fs.writeFileSync(file, '# Private');
    const link = path.join(home, 'linked.md');
    fs.symlinkSync(file, link);
    expect(resolveReportReference(link)).toBeUndefined();
  } finally { removeTempDir(outside); }
});
