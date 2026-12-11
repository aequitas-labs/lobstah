import { reviewWaitState } from './pr.js';
import { loadConfig } from './config.js';
import { readEvidence } from './evidence.js';
import { markRepliesRule } from './marker.js';
import { readPr, withPrLock, writePr } from './prs.js';
import type { PrRecord } from './prs.js';
import type { PrEvidence } from './pr.js';
import type { Lane } from './types.js';

export type RepairKind = 'conflict' | 'checks' | 'review';
export type PrCommit = {
  sha?: string;
  author?: { login?: string } | null;
  committer?: { login?: string } | null;
  commit?: { author?: { email?: string }; committer?: { email?: string } };
};

export function branchOwnership(commits: PrCommit[], knownShas: ReadonlySet<string>): { safe: boolean; reason?: string } {
  let lastKnown = -1;
  commits.forEach((c, i) => {
    if (c.sha && [...knownShas].some((sha) => c.sha!.startsWith(sha.split(' ')[0]!))) lastKnown = i;
  });
  if (lastKnown < 0) return { safe: false, reason: 'commit ownership unknown: no dispatch commit on the PR branch' };
  const identity = (c: PrCommit) => [
    c.author?.login ?? c.commit?.author?.email ?? '',
    c.committer?.login ?? c.commit?.committer?.email ?? '',
  ];
  const owner = identity(commits[lastKnown]!);
  if (owner.some((x) => !x)) return { safe: false, reason: 'commit ownership unknown: dispatch identity missing' };
  for (const commit of commits.slice(lastKnown + 1)) {
    const current = identity(commit);
    if (current.some((x) => !x)) return { safe: false, reason: 'commit ownership unknown: newer commit identity missing' };
    if (current[0] !== owner[0] || current[1] !== owner[1]) return { safe: false, reason: 'person commits since the last lobstah commit' };
  }
  return { safe: true };
}

export function matchesGate(name: string, patterns: readonly string[]): boolean {
  return patterns.some((p) =>
    p.includes('*') ? new RegExp(`^${p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name) : p === name,
  );
}

export function humanGatesFor(pr: Pick<PrRecord, 'humanGates'> | undefined, repoKey: string | undefined, ids: Iterable<string> = []): string[] {
  const out = new Set<string>();
  const configured = repoKey ? loadConfig().repos[repoKey]?.humanGateChecks : undefined;
  for (const name of configured ?? []) out.add(name);
  for (const name of pr?.humanGates ?? []) out.add(name);
  for (const id of ids) for (const lane of ['work', 'chore'] as Lane[]) for (const name of readEvidence(id, lane).humanGates ?? []) out.add(name);
  return [...out];
}

export function recordHumanGates(key: string, names: readonly string[]): string[] | undefined {
  if (names.length === 0) return readPr(key)?.humanGates;
  return withPrLock(key, () => {
    const pr = readPr(key);
    if (!pr) return undefined;
    const humanGates = [...new Set([...(pr.humanGates ?? []), ...names])];
    writePr({ ...pr, humanGates });
    return humanGates;
  });
}

export function failingCheckNames(pr: Pick<PrRecord, 'failingChecks' | 'checks'>): string[] {
  return [...new Set((pr.failingChecks ?? []).map((c) => c.name))];
}

export function repairableChecks(pr: Pick<PrRecord, 'failingChecks' | 'checks'>, gates: readonly string[] = []): string[] {
  return failingCheckNames(pr).filter((name) => !matchesGate(name, gates));
}

export function unrepairedChecks(candidates: readonly string[], repairedAtHead: readonly string[] | undefined): string[] {
  return candidates.filter((name) => !(repairedAtHead ?? []).includes(name));
}

export function hasRepairableReview(pr: Pick<PrEvidence, 'review'>): boolean {
  return pr.review?.changesRequested === true || ((pr.review?.unresolvedThreads ?? 0) > 0 && !!pr.review?.lastInlineCommentAt);
}

export function repairKind(pr: PrRecord, gates: readonly string[] = []): RepairKind | undefined {
  if (pr.mergeStateStatus === 'DIRTY') return 'conflict';
  if (pr.checks.failed > 0 && (!pr.failingChecks?.length || repairableChecks(pr, gates).length > 0)) return 'checks';
  if ((hasRepairableReview(pr) || pr.reviewDecision === 'CHANGES_REQUESTED') && !reviewWaitState(pr)) return 'review';
  return undefined;
}

export function repairLimit(n: number): number {
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2;
}

export const PUSH_RETRIES = 3;

export const PUSH_REJECTED = 'push rejected:';

export function pushRule(branch: string | undefined, id = '<dispatch id>', mode: 'rebase' | 'merge' = 'rebase', also: readonly string[] = []): string {
  const b = branch ?? "the PR's head branch";
  return [
    also.length ? `Push only to the existing branch ${b} and the branches of the PRs stacked on it named below.` : `Push only to the existing branch ${b}.`,
    mode === 'merge'
      ? `If the push is rejected as non-fast-forward because ${b} moved, fetch ${b}, merge the moved head into your branch, and push again with a normal push. Retry at most ${PUSH_RETRIES} times. Never force-push.`
      : `If the push is rejected as non-fast-forward because ${b} moved, fetch ${b}, rebase your commits onto the moved head again, and push with \`--force-with-lease=${b}:<the head you just fetched>\`. Retry at most ${PUSH_RETRIES} times.`,
    'If a push hook fails with a real test or type error, do not retry the push: fix the error, commit, and push again.',
    `If you still cannot push, report \`lobstah report ${id} failed "${PUSH_REJECTED} <rejection text>; moved head <full sha of the head you fetched>"\` and leave the PR as it was.`,
    'Never push to another branch. Never open a new PR.',
  ].join(' ');
}

export function standalonePr(baseRefName: string | undefined, trunk: string | undefined): boolean {
  return baseRefName !== undefined && trunk !== undefined && baseRefName === trunk;
}

export function conflictUpdate(base: string | undefined, branch: string | undefined, standalone: boolean): string {
  const b = base ?? "the PR's base branch";
  const head = branch ?? "the PR's head branch";
  return standalone
    ? `Fetch origin/${b} and merge it into ${head} with a merge commit (\`git merge origin/${b}\`), resolving the conflicts in that merge. Do not rebase, and do not force-push: push the merge commit with a normal push.`
    : `This PR is stacked on its base branch ${b}. Fetch origin/${b} and rebase ${head} onto it, resolving the conflicts. Push with \`--force-with-lease=${head}:<the head you started from>\`.`;
}

export interface StackedPr {
  url: string;
  number: number;
  headRefName: string;
  baseRefName: string;
}

export function stackUpdate(above: readonly StackedPr[], mode: 'rebase' | 'merge'): string {
  if (above.length === 0) return '';
  const list = above.map((p) => `#${p.number} (${p.url}, branch ${p.headRefName} on ${p.baseRefName})`).join(', ');
  const how =
    mode === 'merge'
      ? 'fetch origin, check out its branch, merge its updated base into it with a merge commit (`git merge origin/<its base>`), and push with a normal push. Never force-push.'
      : `fetch origin, check out its branch, rebase it onto its updated base (\`git rebase --onto origin/<its base> <its base's head before your push> <its branch>\`), and push with \`--force-with-lease=<its branch>:<its head you started from>\`; on a non-fast-forward rejection, fetch and redo the rebase, at most ${PUSH_RETRIES} times.`;
  return (
    `PRs are stacked on this PR: ${list}. After you push this PR, bring each of them up to date with its base, in that order: ${how} ` +
    'If an update conflicts, abort it (`git merge --abort` or `git rebase --abort`), leave that PR and the PRs above it as they were, and name them in your report note: lobstah repairs a conflicting PR as its own repair.'
  );
}

export function prReviewed(pr: Pick<PrRecord, 'reviewDecision' | 'review'>): boolean {
  return pr.reviewDecision === 'APPROVED' || pr.reviewDecision === 'CHANGES_REQUESTED' || pr.review?.lastReviewAt !== undefined || pr.review?.changesRequested === true;
}

export function rerequestReview(pr: { url: string; number?: number; repo?: string; baseRefName?: string }, id = '<dispatch id>', reviewers: readonly string[] = []): string {
  const n = pr.number !== undefined ? String(pr.number) : pr.url;
  const repo = pr.repo ? ` --repo ${pr.repo}` : '';
  const base = `origin/${pr.baseRefName ?? "<the PR's base branch>"}`;
  const who = reviewers.length
    ? `its reviewers: \`gh pr edit ${n}${repo} --add-reviewer ${reviewers.join(',')}\``
    : `its current reviewers: list them with \`gh pr view ${n}${repo} --json reviews,reviewRequests\`, then \`gh pr edit ${n}${repo} --add-reviewer <login>,<login>\``;
  return (
    `This PR had a review. Before you change anything, record the patch-id of the PR's own change: \`git diff $(git merge-base ${base} HEAD) HEAD | git patch-id --stable\`. ` +
    `After you push, fetch ${base} and run the same command again. If the patch-id is the same, the review still holds: do not ask for it again. ` +
    `If it differs, your push changed the PR's own change, which invalidates the review: re-request review from ${who}. ` +
    `Then report \`lobstah report ${id} done "<note>" --pr ${pr.url}\`: the PR's watch starts the next round when the review comes back.`
  );
}

export function repairBrief(
  pr: PrRecord,
  kind: RepairKind,
  arg: string | { id?: string; checks?: readonly string[]; gates?: readonly string[]; trunk?: string; above?: readonly StackedPr[] } = {},
): string {
  const opts = typeof arg === 'string' ? { id: arg } : arg;
  const intro = `Repair ${pr.url} on its existing branch ${pr.headRefName ?? '(see PR)'} at ${pr.headSha}. Do not open a new PR.`;
  const resolution = "For code already on main, take main's version. Keep only this PR's own changes. Never change behavior. If resolving a conflict would change code behavior, stop and report needs-decision.";
  const standalone = standalonePr(pr.baseRefName, opts.trunk);
  const report = prReviewed(pr) ? rerequestReview(pr, opts.id) : 'Report done with the same PR URL.';
  const above = opts.above ?? [];
  const finish = (mode: 'rebase' | 'merge' = 'rebase', stackMode: 'rebase' | 'merge' = mode) =>
    `Run the relevant tests. ${pushRule(pr.headRefName, opts.id, mode, above.map((p) => p.headRefName))}${above.length ? ` ${stackUpdate(above, stackMode)}` : ''} ${report}`;
  if (kind === 'conflict')
    return `${intro}\n${resolution} ${conflictUpdate(pr.baseRefName, pr.headRefName, standalone)} ${finish(standalone ? 'merge' : 'rebase')}`;
  if (kind === 'checks') {
    const failing = (pr.failingChecks ?? []).filter((c) => !opts.checks || opts.checks.includes(c.name));
    const checks = failing.map((c) => `- ${c.name}${c.detailsUrl ? ` — ${c.detailsUrl}` : ''}`).join('\n');
    const gated = failingCheckNames(pr).filter((name) => matchesGate(name, opts.gates ?? []));
    const gates = gated.length
      ? `\nThese failing checks are human gates. They pass only when a person approves. Do not work on them: ${gated.join(', ')}.`
      : '';
    return (
      `${intro}\n${resolution}\nLatest failing checks:\n${checks || '- Read the failing check from GitHub'}${gates}\n` +
      `Read each check log. Fix a real failure. If it is a flake, rerun it at most once. ` +
      `If a check cannot pass until a person approves the change, it is a human gate: do not change code for it, and name it on your report with --human-gate "<check name>", once per check. ${finish('rebase', 'merge')}`
    );
  }
  return `${intro}\n${resolution} Read the requested review changes and comments with gh pr view --comments, and inline comments with gh api --paginate repos/${pr.repo}/pulls/${pr.number}/comments. Address the feedback. If a comment needs a person's decision, report needs-decision instead of guessing. ${markRepliesRule(opts.id)} ${finish('rebase', 'merge')}`;
}
