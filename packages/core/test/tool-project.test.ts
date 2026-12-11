import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parkCommandsIn, parkProjectEnv, recordParkProjects, shellCommandText } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

const SESSION = '423bfb38-4469-4c2b-b1bb-4cafa3928878';
const WAIT = ['ume await 0b9811aa-d02 --turn-line --since {cursor}', 'ume feedback 0b9811aa-d02'];
let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-tool-project-')); process.env.LOBSTAH_HOME = home; });
afterEach(() => { delete process.env.LOBSTAH_HOME; removeTempDir(home); });

describe('parkCommandsIn', () => {
  it("reads a park's targets and the project set inline before that tool, as Claude Code's shell wraps it too", () => {
    expect(parkCommandsIn('UME_PROJECT=vr95mce908 ume park dbbd03aa-434')).toEqual([{ tool: 'ume', targets: ['dbbd03aa-434'], project: { variable: 'UME_PROJECT', value: 'vr95mce908' } }]);
    expect(parkCommandsIn("eval 'UME_PROJECT=vr95mce908 UME_LAX_FLAGS=1 ume-next park a1 a2 --until any' < /dev/null")).toEqual([{ tool: 'ume', targets: ['a1', 'a2', 'any'], project: { variable: 'UME_PROJECT', value: 'vr95mce908' } }]);
    expect(parkCommandsIn('cd wt && ume park a1')).toEqual([{ tool: 'ume', targets: ['a1'] }]);
  });

  it('ignores calls that park nothing, a project set for another tool, an exported one, and a value with shell syntax', () => {
    expect(parkCommandsIn('UME_PROJECT=p ume await --watch a1')).toEqual([]);
    expect(parkCommandsIn('ume park')).toEqual([]);
    expect(parkCommandsIn('ume unpark a1')).toEqual([]);
    expect(parkCommandsIn('GOOGLE_CLOUD_PROJECT=p ume park a1')).toEqual([{ tool: 'ume', targets: ['a1'] }]);
    expect(parkCommandsIn('export UME_PROJECT=x; ume park a1')).toEqual([{ tool: 'ume', targets: ['a1'] }]);
    expect(parkCommandsIn('UME_PROJECT=$(cat p) ume park a1')).toEqual([{ tool: 'ume', targets: ['a1'] }]);
  });
});

describe('recordParkProjects and parkProjectEnv', () => {
  it('gives a wait the project its park resolved, never a later inline project for something else', () => {
    recordParkProjects(SESSION, 'UME_PROJECT=ourrwyi8p5 ume park 0b9811aa-d02');
    recordParkProjects(SESSION, 'git status');
    recordParkProjects(SESSION, 'UME_PROJECT=dr61xpsvqw ume get fae919b1-1de --format md');
    recordParkProjects(SESSION, 'UME_PROJECT=dr61xpsvqw ume park fae919b1-1de');
    expect(parkProjectEnv(SESSION, 'ume', WAIT)).toEqual({ UME_PROJECT: 'ourrwyi8p5' });
    expect(parkProjectEnv(SESSION, 'ume', ['ume await fae919b1-1de --turn-line'])).toEqual({ UME_PROJECT: 'dr61xpsvqw' });
    expect(parkProjectEnv('another-session', 'ume', WAIT)).toEqual({});
    expect(parkProjectEnv(SESSION, 'review-tool', WAIT)).toEqual({});
  });

  it("leaves a wait parked without an inline project to its directory's pin, even after inline calls for other projects", () => {
    recordParkProjects(SESSION, 'UME_PROJECT=dr61xpsvqw ume get fae919b1-1de --format md');
    recordParkProjects(SESSION, 'ume park 0b9811aa-d02');
    expect(parkProjectEnv(SESSION, 'ume', WAIT)).toEqual({});
  });

  it('forgets a project when the same artifact is parked again without one', () => {
    recordParkProjects(SESSION, 'UME_PROJECT=dr61xpsvqw ume park 0b9811aa-d02');
    recordParkProjects(SESSION, 'ume park 0b9811aa-d02');
    expect(parkProjectEnv(SESSION, 'ume', WAIT)).toEqual({});
  });

  it("reads Claude Code's and Codex's shell tool inputs", () => {
    expect(shellCommandText({ command: 'ume sets' })).toBe('ume sets');
    expect(shellCommandText({ cmd: 'UME_PROJECT=p ume sets' })).toBe('UME_PROJECT=p ume sets');
    expect(shellCommandText({ command: ['bash', '-lc', 'UME_PROJECT=p ume sets'] })).toBe('bash -lc UME_PROJECT=p ume sets');
    expect(shellCommandText({ file_path: '/x' })).toBeUndefined();
    expect(shellCommandText(null)).toBeUndefined();
  });
});
