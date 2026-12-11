import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isTrapCatch, mergeEvidence, parsePrRef, readEvidence, readStatusLog, readWatch, recordPush, resolveOnPath, retireRunnerPr } from '@lobstah/core';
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
  reportGraceMs?: number;
}): RemoteRun {
  const { id, lane, cwd, trunk, policy, existingPrUrl } = opts;
  const command = async (bin: string, args: string[], timeout = 120_000, input?: string): Promise<string> => {
    const file = bin === 'gh' || bin === 'lobstah' ? (resolveOnPath(bin) ?? bin) : bin;
    const running = exec(file, args, {
      cwd, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024,
      shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(file),
    });
    if (input !== undefined) running.child.stdin?.end(input);
    return (await running).stdout.trim();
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
  const attemptedHeads = new Map<string, string>();
  const pushedHeads = new Map<string, string>();
  let busy: Promise<void> | undefined;
  let stopped = false;
  let draftOpened = false;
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
    command('gh', ['pr', 'list', '--state', 'open', '--head', branch, '--json', 'url', '--jq', '.[0].url // empty']);

  const waitForWorkerReport = async (): Promise<void> => {
    const graceMs = opts.reportGraceMs ?? 30_000;
    const deadline = Date.now() + graceMs;
    while (!readEvidence(id, lane).prUrl) {
      const pushes = readEvidence(id, lane).pushes ?? [];
      const lastPushAt = Math.max(0, ...pushes.map((push) => Date.parse(push.at) || 0));
      const remainingMs = Math.min(deadline, lastPushAt + graceMs) - Date.now();
      if (remainingMs <= 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, remainingMs)));
    }
  };

  const openDraftPr = async (branch: string): Promise<void> => {
    if (!policy.draftPr || draftOpened || readEvidence(id, lane).prUrl) return;
    const branches = [...new Set([...(readEvidence(id, lane).pushes ?? []).map((push) => push.branch), branch])].reverse();
    let url = '';
    let created = false;
    try {
      for (const pushedBranch of branches) {
        url = await existingPrUrlForBranch(pushedBranch);
        if (url) break;
      }
      if (readEvidence(id, lane).prUrl) return;
      if (!url) {
        url = await command('gh', ['pr', 'create', '--draft', '--base', trunk, '--head', branch,
          '--title', opts.title.slice(0, 120), '--body', `Work in progress for lobstah dispatch ${id}.`]);
        created = true;
      }
    } catch (err) {
      draftProblem = `draft PR unavailable: ${firstLine(err)}`;
      note(draftProblem);
      return;
    }
    const match = url.match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/);
    if (!match) return;
    draftOpened = true;
    draftProblem = undefined;
    if (created) mergeEvidence(id, lane, { runnerPrUrl: match[0] });
    const reportedPr = readEvidence(id, lane).prUrl;
    if (reportedPr && reportedPr !== match[0]) {
      await retireRunnerPr(id, lane, [reportedPr], (args, input) => command('gh', args, 120_000, input));
      await registerWatch(reportedPr).catch(() => {});
      return;
    }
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
    const rejectedPushWaitsForHeadToMove = head === attemptedHeads.get(branch);
    if (rejectedPushWaitsForHeadToMove) return;
    attemptedHeads.set(branch, head);
    if (head === pushedHeads.get(branch)) return;
    try {
      await git('push', '-u', 'origin', branch);
      pushedHeads.set(branch, head);
      pushProblem = undefined;
      mergeEvidence(id, lane, { branch });
      recordPush(id, lane, [branch]);
      note(`remote saved: ${branch}@${head.slice(0, 12)}`);
    } catch (err) {
      pushProblem = `push rejected for ${branch}@${head.slice(0, 12)}: ${firstLine(err)}; retry after HEAD moves`;
      note(pushProblem);
    }
  };

  const finishRemote = async (): Promise<void> => {
    await watching;
    const workerStatus = readStatusLog(id, lane).at(-1)?.verb;
    if (workerStatus === 'paused' || workerStatus === 'needs-decision') return;
    if (!policy.draftPr || trapClaimed() || existingPrUrl || !pushedHeads.size) return;
    await waitForWorkerReport();
    const branch = await branchName();
    if (branch && pushedHeads.has(branch)) await openDraftPr(branch);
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
      await finishRemote();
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
      await finishRemote();
      const head = await git('rev-parse', '--short', 'HEAD').catch(() => 'unknown');
      const pr = readEvidence(id, lane).prUrl;
      const message = `${saved}; ${branch}@${head}${pr ? `; ${existingPrUrl ? 'existing' : 'draft'} PR ${pr}` : ''}${pushProblem ? `; ${pushProblem}` : ''}${draftProblem ? `; ${draftProblem}` : ''}`;
      note(message);
      return message;
    },
  };
}
