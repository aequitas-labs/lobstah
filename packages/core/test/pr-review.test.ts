import { describe, expect, it } from 'vitest';
import { parsePullRequestReference, prReviewUrl, scanPullRequestReferences, validReviewTool } from '../src/pr-review.js';

describe('review links', () => {
  const url = 'https://github.com/Acme/web/pull/42';
  it('keeps GitHub as the default, including deep links', () => {
    expect(prReviewUrl(url)).toBe(url);
    expect(prReviewUrl(url + '/files#diff')).toBe(url + '/files#diff');
  });
  it('uses verified presets and a custom HTTPS template per repo', () => {
    expect(prReviewUrl(url, { 'acme/web': 'graphite' })).toBe('https://app.graphite.com/github/pr/Acme/web/42');
    expect(prReviewUrl(url, { 'acme/web': 'linear' })).toBe('https://linear.review/Acme/web/pull/42');
    expect(prReviewUrl(url, { 'acme/web': 'linear-app' })).toBe('linear://review/Acme/web/pull/42');
    expect(prReviewUrl(url, { 'acme/web': 'https://review.example/{owner}/{repo}?pr={number}' })).toBe('https://review.example/Acme/web?pr=42');
    expect(prReviewUrl(url, { 'acme/other': 'linear' })).toBe(url);
  });
  it('never treats reports, decisions or arbitrary URLs as PRs', () => {
    for (const url of ['http://127.0.0.1:4949/report/a', '#decision/a', 'https://example.com/a/b/pull/42']) expect(prReviewUrl(url, { 'a/b': 'linear' })).toBe(url);
  });
  it('refuses unsafe or malformed templates', () => {
    for (const tool of ['javascript:alert(1)', 'linear://review/{owner}/{repo}/pull/{number}', 'other://review/{owner}/{repo}/pull/{number}', 'http://example.com/{owner}/{repo}/{number}', 'https://u:p@host/{owner}/{repo}/{number}', 'https://host/{owner}/{repo}/{number}/{unknown}', 'https://host/no-number', 'https://host/{owner}/{repo}/{number}/ has space']) {
      expect(validReviewTool(tool)).toBe(false);
      expect(prReviewUrl(url, { 'acme/web': tool })).toBe(url);
    }
  });
});

describe('PR references', () => {
  const reference = { owner: 'Acme', repo: 'web', number: 42 };
  const github = 'https://github.com/Acme/web/pull/42';

  it.each([
    github,
    `${github}/files?diff=split#discussion_r1`,
    'pr:Acme/web#42',
    'https://app.graphite.com/github/pr/Acme/web/42',
    'https://linear.review/Acme/web/pull/42',
    'linear://review/Acme/web/pull/42',
  ])('parses and scans %s', (text) => {
    expect(parsePullRequestReference(text)).toEqual(reference);
    expect(scanPullRequestReferences(`See [PR](${text}), then decide.`)).toEqual([reference]);
  });

  it.each([
    'https://review.example/{owner}/{repo}?pr={number}',
    'https://review.example/pulls/{number}/{repo}/{owner}',
    'https://review.example/?owner={owner}&repo={repo}&number={number}#review',
    'https://review.example/{owner}/{repo}/{number}?base={owner}/{repo}&pr={number}',
    'https://review.example/pr/({number})/{owner}/{repo}/done.json',
  ])('round-trips a configured template: %s', (template) => {
    const tools = { 'acme/web': template };
    const link = prReviewUrl(github, tools);
    expect(parsePullRequestReference(link, tools)).toEqual(reference);
    expect(scanPullRequestReferences(`Review <${link}>.`, tools)).toEqual([reference]);
    expect(parsePullRequestReference(link)).toBeUndefined();
  });

  it('returns every distinct PR in mention order across formats and repository casing', () => {
    const text = 'linear://review/Acme/api/pull/7, pr:acme/web#42; ' +
      `${github}/files https://app.graphite.com/github/pr/ACME/API/7 ` +
      'https://linear.review/Acme/web/pull/43.';
    expect(scanPullRequestReferences(text)).toEqual([
      { owner: 'Acme', repo: 'api', number: 7 },
      { owner: 'acme', repo: 'web', number: 42 },
      { owner: 'Acme', repo: 'web', number: 43 },
    ]);
  });

  it.each([
    'https://github.com/Acme/web/issues/42',
    'https://github.com/Acme/web/commit/42',
    'https://linear.app/acme/issue/WEB-42',
    'https://example.com/Acme/web/pull/42',
    'https://github.com.evil.test/Acme/web/pull/42',
    'https://evil.test/https://github.com/Acme/web/pull/42',
    'https://github.com/Acme/web/pull/42oops',
    'https://github.com/Acme/web/pull/0',
    'pr:Acme/web#0',
    'pr:Acme/web#9007199254740992',
    'notpr:Acme/web#42',
  ])('ignores non-PR links and invalid references: %s', (text) => {
    expect(parsePullRequestReference(text)).toBeUndefined();
    expect(scanPullRequestReferences(text)).toEqual([]);
  });

  it('escapes template punctuation and ignores invalid configured tools', () => {
    const tools = { 'acme/web': 'https://review.example/{owner}/{repo}?pr={number}', 'acme/api': 'http://unsafe/{owner}/{repo}/{number}' };
    expect(scanPullRequestReferences('https://reviewXexample/Acme/web?pr=42 http://unsafe/Acme/api/7', tools)).toEqual([]);
  });
});
