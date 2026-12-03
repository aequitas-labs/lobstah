import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isTrapCatch, mergeEvidence, parsePrRef, readEvidence, readWatch, recordPush, resolveOnPath } from '@lobstah/core';
import type { Lane } from '@lobstah/core';

const exec = promisify(execFile);

const TRY_PUSH_WITHOUT_ORIGIN = '1';

export interface RemotePolicy {
  pushEarly: boolean;
  draftPr: boolean;
  checkpointOnStop: boolean;
}

export interface RemoteRun {
  stop(): Promise<void>;
  saveBeforeStop(): Promise<string>;
}

function firstLine(err: unknown): string {
  const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr).trim() : '';
  return (stderr || (err instanceof Error ? err.message : String(err))).replace(/\s+/g, ' ').slice(0, 240);
}

const GENERATED_OR_VENDORED_DIRS = ['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.turbo'];
const SECRET_FILE_NAME = /^(credentials?|secrets?|id_rsa|id_ed25519)(\.|$)/;

function isSecretFile(base: string): boolean {
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base.endsWith('.pem') || base.endsWith('.key') || base.endsWith('.p12')) return true;
  return SECRET_FILE_NAME.test(base);
}

export function checkpointAllowed(file: string): boolean {
  const parts = file.toLowerCase().split('/');
  const base = parts.at(-1) ?? '';
  if (parts.some((part) => GENERATED_OR_VENDORED_DIRS.includes(part))) return false;
  return !isSecretFile(base);
}

export function keepRemote(opts: {
  id: string;
  lane: Lane;
  cwd: string;
  trunk: string;
  title: string;
  policy: RemotePolicy;
  existingPrUrl?: string;
  intervalMs?: number;
}): RemoteRun {
  const { id, lane, cwd, trunk, policy, existingPrUrl } = opts;
  const command = async (bin: string, args: string[], timeout = 120_000): Promise<string> => {
    const file = bin === 'gh' || bin === 'lobstah' ? (resolveOnPath(bin) ?? bin) : bin;
    return (await exec(file, args, {
      cwd, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024,
      shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(file),
    })).stdout.trim();
  };
  const git = (...args: string[]) => command('git', args);
  const note = (message: string) => mergeEvidence(id, lane, { note: message.slice(0, 300) });
  if (existingPrUrl) mergeEvidence(id, lane, { prUrl: existingPrUrl });
  const registerWatch = async (url: string): Promise<void> => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    const localCli = path.join(root, 'apps', 'cli', 'dist', 'main.js');
    const args = ['watch', 'add', url, '--for', id];
    if (fs.existsSync(localCli)) await command(process.execPath, [localCli, ...args], 15_000);
    else await command('lobstah', args, 15_000);
  };
  let lastAttemptedHead: string | undefined;
  let pushedHead: string | undefined;
  let busy: Promise<void> | undefined;
  let stopped = false;
  let draftOpened = false;
  let opening: Promise<void> | undefined;
  let pushProblem: string | undefined;
  let draftProblem: string | undefined;
  const trapClaimed = () => isTrapCatch(id, lane);

  const existingWatch = existingPrUrl && parsePrRef(existingPrUrl);
  const watching = existingWatch && !readWatch(existingWatch.key)
    ? (async () => {
      await registerWatch(existingWatch.url)
        .catch((err) => note(`PR watch unavailable: ${firstLine(err)}`));
    })()
    : undefined;

  const branchName = async (): Promise<string | undefined> => {
    const branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => '');
    if (!branch || branch === trunk || branch === `origin/${trunk}`) return undefined;
    return branch;
  };

  const existingPrUrlForBranch = (branch: string): Promise<string> =>
    command('gh', ['pr', 'view', branch, '--json', 'url', '--jq', '.url']).catch(() => '');

  const openDraftPr = async (branch: string): Promise<void> => {
    if (!policy.draftPr || draftOpened || readEvidence(id, lane).prUrl) return;
    let url = await existingPrUrlForBranch(branch);
    if (!url) {
      try {
        url = await command('gh', ['pr', 'create', '--draft', '--base', trunk, '--head', branch,
          '--title', opts.title.slice(0, 120), '--body', `Work in progress for lobstah dispatch ${id}.`]);
      } catch (err) {
        draftProblem = `draft PR unavailable: ${firstLine(err)}`;
        note(draftProblem);
        return;
      }
    }
    const match = url.match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/);
    if (!match) return;
    draftOpened = true;
    draftProblem = undefined;
    mergeEvidence(id, lane, { prUrl: match[0] });
    await registerWatch(match[0]).catch(() => {});
  };

  const pushNewHead = async (): Promise<void> => {
    if (!policy.pushEarly || trapClaimed() || existingPrUrl) return;
    const branch = await branchName();
    if (!branch) return;
    const head = await git('rev-parse', 'HEAD');
    const commitsAheadOfTrunk = await git('rev-list', '--count', `origin/${trunk}..HEAD`).catch(() => TRY_PUSH_WITHOUT_ORIGIN);
    if (commitsAheadOfTrunk === '0') return;
    const rejectedPushWaitsForHeadToMove = head === lastAttemptedHead;
    if (rejectedPushWaitsForHeadToMove) return;
    lastAttemptedHead = head;
    if (head === pushedHead) return;
    try {
      await git('push', '-u', 'origin', branch);
      pushedHead = head;
      pushProblem = undefined;
      mergeEvidence(id, lane, { branch });
      recordPush(id, lane, [branch]);
      note(`remote saved: ${branch}@${head.slice(0, 12)}`);
      if (!opening) opening = openDraftPr(branch).finally(() => { opening = undefined; });
    } catch (err) {
      pushProblem = `push rejected for ${branch}@${head.slice(0, 12)}: ${firstLine(err)}; retry after HEAD moves`;
      note(pushProblem);
    }
  };

  const poll = () => {
    if (busy || stopped) return;
    busy = pushNewHead().catch((err) => note(`remote check unavailable: ${firstLine(err)}`)).finally(() => { busy = undefined; });
  };
  if (policy.pushEarly) poll();
  const timer = setInterval(poll, Math.min(10_000, Math.max(1000, opts.intervalMs ?? 10_000)));
  timer.unref?.();

  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await busy;
      await pushNewHead().catch((err) => note(`final push unavailable: ${firstLine(err)}`));
      await opening;
      await watching;
    },
    saveBeforeStop: async () => {
      stopped = true;
      clearInterval(timer);
      await busy;
      if (trapClaimed()) return 'checkpoint skipped: trap-claimed dispatch';
      const branch = await branchName();
      if (!branch) {
        const message = 'checkpoint skipped: detached or trunk; files left in place';
        note(message);
        return message;
      }
      let saved = 'no working-tree changes';
      if (policy.checkpointOnStop) {
        try {
          const paths = (await git('ls-files', '-m', '-o', '-d', '--exclude-standard', '-z'))
            .split('\0').filter(Boolean).filter(checkpointAllowed);
          if (paths.length) {
            await git('add', '-A', '--', ...paths);
            const staged = await git('diff', '--cached', '--name-only', '--', ...paths);
            if (staged) {
              await git('commit', '--only', '-m', 'Checkpoint before runner stop', '--', ...paths);
              saved = `checkpoint committed (${staged.split('\n').length} files)`;
            }
          }
        } catch (err) { saved = `checkpoint unavailable: ${firstLine(err)}`; }
      }
      await pushNewHead().catch((err) => note(`final push unavailable: ${firstLine(err)}`));
      await opening;
      await watching;
      const head = await git('rev-parse', '--short', 'HEAD').catch(() => 'unknown');
      const pr = readEvidence(id, lane).prUrl;
      const message = `${saved}; ${branch}@${head}${pr ? `; ${existingPrUrl ? 'existing' : 'draft'} PR ${pr}` : ''}${pushProblem ? `; ${pushProblem}` : ''}${draftProblem ? `; ${draftProblem}` : ''}`;
      note(message);
      return message;
    },
  };
}
