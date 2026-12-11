import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addWatch, dispatchPrUrls, enqueue, ensureLayout, hiddenMarker, mergeEvidence, readEvidence, readWatch, retireRunnerPr } from '@lobstah/core';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const id = '33333333-3333-3333-3333-333333333333';
const placeholder = 'https://github.com/example/repo/pull/7';
const realPr = 'https://github.com/example/repo/pull/42';
const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-runner-pr-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  enqueue({ id, repo: 'web', brief: 'work' });
  mergeEvidence(id, 'work', { prUrl: placeholder, runnerPrUrl: placeholder, prUrls: [placeholder] });
  addWatch('pr:example/repo#7', 'check', { owner: `dispatch:${id}` });
});

afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

it('a late report closes the placeholder with a pointer and watches only the real PR', () => {
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const calls = path.join(home, 'github-calls');
  const comment = path.join(home, 'github-comment');
  const script = path.join(bin, 'github.cjs');
  fs.writeFileSync(script, `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[1] === 'comment') fs.writeFileSync(${JSON.stringify(comment)}, fs.readFileSync(0, 'utf8'));
if (args[1] === 'view') process.stdout.write(JSON.stringify({ url: ${JSON.stringify(placeholder)}, state: 'CLOSED', headRefName: 'lobstah/test', baseRefName: 'main' }));
`);
  const gh = path.join(bin, process.platform === 'win32' ? 'gh.cmd' : 'gh');
  fs.writeFileSync(gh, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  fs.chmodSync(gh, 0o755);
  mergeEvidence(id, 'work', { pushes: [{ branch: 'lobstah/test', at: new Date().toISOString() }, { branch: 'worker/real', at: new Date().toISOString() }] });
  const result = spawnSync(process.execPath, [cli, 'report', id, 'done', 'finished', '--pr', realPr], {
    cwd: home, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const commands = fs.readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
  expect(commands.filter((args) => args[1] === 'comment' || args[1] === 'close')).toEqual([
    ['pr', 'comment', placeholder, '--body-file', '-'],
    ['pr', 'close', placeholder],
  ]);
  expect(fs.readFileSync(comment, 'utf8')).toBe(`Continued in ${realPr}. ${hiddenMarker()}`);
  expect(dispatchPrUrls(readEvidence(id, 'work'))).toEqual([realPr]);
  expect(readEvidence(id, 'work').runnerPrUrl).toBeUndefined();
  expect(readWatch('pr:example/repo#7')).toBeUndefined();
  expect(readWatch('pr:example/repo#42')?.owner).toBe(`dispatch:${id}`);
});

it('recognizes an older unmarked runner draft by its exact dispatch title', async () => {
  mergeEvidence(id, 'work', { runnerPrUrl: undefined });
  const calls: string[][] = [];
  await retireRunnerPr(id, 'work', [realPr], async (args) => {
    calls.push(args);
    return args[1] === 'view' ? JSON.stringify({ title: 'lobstah 33333333', isDraft: true, state: 'OPEN' }) : '';
  });
  expect(calls.map((args) => args[1])).toEqual(['view', 'comment', 'close']);
  expect(readEvidence(id, 'work').prUrl).toBe(realPr);
});

it('keeps an adopted worker PR when another PR is reported', async () => {
  mergeEvidence(id, 'work', { runnerPrUrl: undefined });
  const calls: string[][] = [];
  await retireRunnerPr(id, 'work', [realPr], async (args) => {
    calls.push(args);
    return JSON.stringify({ title: 'Worker change', isDraft: true, state: 'OPEN' });
  });
  expect(calls.map((args) => args[1])).toEqual(['view']);
  expect(readWatch('pr:example/repo#7')).toBeDefined();
});

it('keeps a placeholder explicitly included in a reported stack', async () => {
  const calls: string[][] = [];
  await retireRunnerPr(id, 'work', [placeholder, realPr], async (args) => { calls.push(args); return ''; });
  expect(calls).toEqual([]);
  expect(readWatch('pr:example/repo#7')).toBeDefined();
});

it('preserves retry evidence and the placeholder watch when closure fails', async () => {
  await expect(retireRunnerPr(id, 'work', [realPr], async (args) => {
    if (args[1] === 'close') throw new Error('offline');
    return '';
  })).rejects.toThrow('offline');
  expect(readEvidence(id, 'work').runnerPrUrl).toBe(placeholder);
  expect(readWatch('pr:example/repo#7')).toBeDefined();
});
