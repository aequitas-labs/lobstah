import {
  githubBlockedUntil,
  headCheckGate,
  latestCheckOutcomes,
  parsePrRef,
  prEvidence,
  readPr,
  upsertPr,
  type GhReview,
  type GhRollupItem,
  type PrEvidence,
  type PrRecord,
  type PrReview,
} from '@lobstah/core';
import type { GithubApi } from './pr-merge.js';

export interface LiveHead {
  mergeQueue?: PrRecord['mergeQueue'];
  number: number;
  state: string;
  draft: boolean;
  headSha: string;
  baseRefName: string;
  headRefName: string;
  mergeStateStatus: string;
  mergedAt?: string;
  rollup: GhRollupItem[];
  rollupReadInFull: boolean;
  review?: LiveReview;
}

export interface LiveReview {
  decision: string;
  reviews: GhReview[];
  unresolvedThreads: number;
}

export interface LiveRepoHeads {
  defaultBranch: string;
  heads: Map<number, LiveHead>;
}

export type ReadLiveHeads = (repo: string, numbers: readonly number[]) => LiveRepoHeads | { error: string } | undefined;

export interface ObservedMergeHeads {
  defaultBranch(repo: string): string | undefined;
  head(key: string): LiveHead | undefined;
  mergeGate(key: string): PrEvidence['checks'] | undefined;
}

interface GraphqlCheckContext extends GhRollupItem {
  checkSuite?: { app?: GhRollupItem['app']; workflowRun?: { workflow?: { name?: string } } };
}

interface GraphqlPull {
  id?: string;
  isMergeQueueEnabled?: boolean;
  mergeQueueEntry?: NonNullable<PrRecord['mergeQueue']>['entry'];
  number: number;
  state: string;
  isDraft: boolean;
  headRefOid: string;
  baseRefName: string;
  headRefName: string;
  mergeStateStatus: string;
  mergedAt?: string | null;
  reviewDecision?: string | null;
  reviews?: { nodes?: GhReview[]; pageInfo?: { hasPreviousPage?: boolean } };
  reviewThreads?: { nodes?: Array<{ isResolved: boolean }>; pageInfo?: { hasNextPage?: boolean } };
  commits?: {
    nodes?: Array<{
      commit: { oid: string; statusCheckRollup?: { contexts?: { nodes?: GraphqlCheckContext[]; pageInfo?: { hasNextPage?: boolean } } } | null };
    }>;
  };
}

const contextFields = (n: number) =>
  `__typename
  ... on CheckRun{name status conclusion detailsUrl startedAt completedAt isRequired(pullRequestNumber:${n}) checkSuite{app{name slug} workflowRun{workflow{name}}}}
  ... on StatusContext{context state targetUrl createdAt isRequired(pullRequestNumber:${n})}`;

export function liveHeadsQuery(numbers: readonly number[]): string {
  const pulls = numbers.map(
    (n) => `pr${n}:pullRequest(number:${n}){id isMergeQueueEnabled mergeQueueEntry{id state} number state isDraft headRefOid baseRefName headRefName mergeStateStatus mergedAt reviewDecision
    reviews(last:100){nodes{author{login} state submittedAt} pageInfo{hasPreviousPage}}
    reviewThreads(first:100){nodes{isResolved} pageInfo{hasNextPage}}
    commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){nodes{${contextFields(n)}} pageInfo{hasNextPage}}}}}}}`,
  );
  return `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){defaultBranchRef{name}\n${pulls.join('\n')}}}`;
}

function liveHead(pull: GraphqlPull): LiveHead {
  const commit = pull.commits?.nodes?.[0]?.commit;
  const contexts = commit?.statusCheckRollup?.contexts;
  const rollup = (contexts?.nodes ?? []).map(({ checkSuite, ...context }) => ({
    ...context,
    ...(checkSuite?.app ? { app: checkSuite.app } : {}),
    ...(checkSuite?.workflowRun?.workflow?.name ? { workflowName: checkSuite.workflowRun.workflow.name } : {}),
  }));
  return {
    ...(pull.id && typeof pull.isMergeQueueEnabled === 'boolean' ? { mergeQueue: { enabled: pull.isMergeQueueEnabled, pullRequestId: pull.id, entry: pull.mergeQueueEntry ?? null } } : {}),
    number: pull.number,
    state: pull.state,
    draft: pull.isDraft,
    headSha: pull.headRefOid,
    baseRefName: pull.baseRefName,
    headRefName: pull.headRefName,
    mergeStateStatus: pull.mergeStateStatus,
    ...(pull.mergedAt ? { mergedAt: pull.mergedAt } : {}),
    rollup,
    rollupReadInFull: commit?.oid === pull.headRefOid && !contexts?.pageInfo?.hasNextPage,
    ...(reviewReadInFull(pull) ? { review: {
      decision: pull.reviewDecision ?? '',
      reviews: pull.reviews?.nodes ?? [],
      unresolvedThreads: (pull.reviewThreads?.nodes ?? []).filter((thread) => !thread.isResolved).length,
    } } : {}),
  };
}

function reviewReadInFull(pull: GraphqlPull): boolean {
  return !!pull.reviews?.nodes && !pull.reviews.pageInfo?.hasPreviousPage && !!pull.reviewThreads?.nodes && !pull.reviewThreads.pageInfo?.hasNextPage;
}

export function githubLiveHeads(api: GithubApi): ReadLiveHeads {
  return (repo, numbers) => {
    const [owner, name] = repo.split('/');
    const result = api('POST', 'graphql', { query: liveHeadsQuery(numbers), variables: { owner, repo: name } });
    if (!result.ok) return { error: result.why };
    const errors = result.json.errors as Array<{ message?: string }> | undefined;
    const repository = (result.json.data as { repository?: Record<string, unknown> } | undefined)?.repository;
    if (errors?.length || !repository) return { error: errors?.map((e) => e.message).join('; ') || 'GitHub returned no repository.' };
    const defaultBranch = (repository.defaultBranchRef as { name?: string } | null)?.name;
    if (!defaultBranch) return { error: 'GitHub named no default branch.' };
    const heads = new Map<number, LiveHead>();
    for (const n of numbers) {
      const pull = repository[`pr${n}`] as GraphqlPull | null | undefined;
      if (pull?.headRefOid) heads.set(n, liveHead(pull));
    }
    return { defaultBranch, heads };
  };
}

export const MERGE_HEAD_READ_SPACING_MS = 15_000;

export function pacedLiveHeads(read: ReadLiveHeads, spacingMs = MERGE_HEAD_READ_SPACING_MS, clock: () => number = Date.now): ReadLiveHeads {
  const lastReadAt = new Map<string, number>();
  return (repo, numbers) => {
    const now = clock();
    if (githubBlockedUntil(now)) return undefined;
    if (now - (lastReadAt.get(repo) ?? -Infinity) < spacingMs) return undefined;
    lastReadAt.set(repo, now);
    return read(repo, numbers);
  };
}

function liveEvidence(record: PrRecord, head: LiveHead, observedAt: string): PrEvidence {
  const ref = parsePrRef(record.url)!;
  const view = {
    state: head.state,
    isDraft: head.draft,
    headRefOid: head.headSha,
    baseRefName: head.baseRefName,
    headRefName: head.headRefName,
    mergeStateStatus: head.mergeStateStatus,
    statusCheckRollup: head.rollup,
    ...(head.mergedAt ? { mergedAt: head.mergedAt } : {}),
    ...(head.review ? { reviewDecision: head.review.decision, reviews: head.review.reviews, unresolvedThreads: head.review.unresolvedThreads } : {}),
  };
  const observed = prEvidence(ref, view, observedAt);
  return {
    url: record.url,
    number: record.number,
    state: observed.state,
    draft: observed.draft,
    reviewDecision: head.review ? observed.reviewDecision : record.reviewDecision,
    ...(head.review && observed.review ? { review: liveReview(record.review, observed.review) } : {}),
    mergeStateStatus: observed.mergeStateStatus,
    headSha: observed.headSha,
    ...(head.mergeQueue ? { mergeQueue: head.mergeQueue } : {}),
    ...(observed.baseRefName ? { baseRefName: observed.baseRefName } : {}),
    ...(observed.headRefName ? { headRefName: observed.headRefName } : {}),
    checks: head.rollupReadInFull ? observed.checks : { ...observed.checks, unknown: 'latest run' },
    failingChecks: observed.failingChecks,
    observedAt,
    ...(observed.mergedAt ? { mergedAt: observed.mergedAt } : {}),
  };
}

function liveReview(stored: PrReview | undefined, live: PrReview): PrReview {
  const { lastUnresolvedCommentAt, ...rest } = { ...stored, ...live };
  return live.unresolvedThreads ? { ...rest, ...(lastUnresolvedCommentAt ? { lastUnresolvedCommentAt } : {}) } : rest;
}

export function observeMergeHeads(
  keys: Iterable<string>,
  read: ReadLiveHeads,
  log: (message: string) => void,
  now: number = Date.now(),
): ObservedMergeHeads {
  const byRepo = new Map<string, number[]>();
  for (const key of keys) {
    const ref = parsePrRef(key);
    if (!ref) continue;
    const repo = `${ref.owner}/${ref.repo}`;
    const numbers = byRepo.get(repo) ?? [];
    if (!numbers.includes(ref.number)) numbers.push(ref.number);
    byRepo.set(repo, numbers);
  }
  const defaultBranches = new Map<string, string>();
  const heads = new Map<string, LiveHead>();
  const observedAt = new Date(now).toISOString();
  for (const [repo, numbers] of byRepo) {
    const answer = read(repo, numbers);
    if (!answer) continue;
    if ('error' in answer) {
      log(`could not read the current heads of ${repo} for merge when green, will try again: ${answer.error}`);
      continue;
    }
    defaultBranches.set(repo.toLowerCase(), answer.defaultBranch);
    for (const [number, head] of answer.heads) {
      const key = `pr:${repo}#${number}`;
      const record = readPr(key);
      if (!record) continue;
      upsertPr(liveEvidence(record, head, observedAt));
      heads.set(key, head);
    }
  }
  return {
    defaultBranch: (repo) => defaultBranches.get(repo.toLowerCase()),
    head: (key) => heads.get(key),
    mergeGate: (key) => {
      const head = heads.get(key);
      return head && headCheckGate(latestCheckOutcomes(head.rollup), head.rollupReadInFull);
    },
  };
}
