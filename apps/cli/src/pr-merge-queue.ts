import type { PrRecord } from '@lobstah/core';
import type { GithubApi } from './pr-merge.js';

type QueueObservation = NonNullable<PrRecord['mergeQueue']>;
export type QueueRead = { ok: true; queue: QueueObservation } | { ok: false; why: string };

export function readMergeQueue(pr: PrRecord, api: GithubApi): QueueRead {
  const [owner, repo] = pr.repo.split('/');
  const result = api('POST', 'graphql', {
    query: 'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){id isMergeQueueEnabled mergeQueueEntry{id state}}}}',
    variables: { owner, repo, number: pr.number },
  });
  if (!result.ok) return result;
  const data = result.json.data as { repository?: { pullRequest?: { id?: string; isMergeQueueEnabled?: boolean; mergeQueueEntry?: QueueObservation['entry'] } } } | undefined;
  const pull = data?.repository?.pullRequest;
  if (result.json.errors || !pull?.id || typeof pull.isMergeQueueEnabled !== 'boolean') {
    return { ok: false, why: 'Could not read the merge queue requirements. Try again.' };
  }
  return { ok: true, queue: { enabled: pull.isMergeQueueEnabled, pullRequestId: pull.id, entry: pull.mergeQueueEntry ?? null } };
}

export function enqueuePullRequest(pr: PrRecord, queue: QueueObservation, api: GithubApi): { ok: true; entryId: string } | { ok: false; why: string } {
  if (queue.entry) return { ok: true, entryId: queue.entry.id };
  const result = api('POST', 'graphql', {
    query: 'mutation($input:EnqueuePullRequestInput!){enqueuePullRequest(input:$input){mergeQueueEntry{id}}}',
    variables: { input: { pullRequestId: queue.pullRequestId, expectedHeadOid: pr.headSha } },
  });
  if (!result.ok) return result;
  const data = result.json.data as { enqueuePullRequest?: { mergeQueueEntry?: { id?: string } } } | undefined;
  const entryId = data?.enqueuePullRequest?.mergeQueueEntry?.id;
  if (result.json.errors || !entryId) {
    const errors = result.json.errors as Array<{ message?: string }> | undefined;
    return { ok: false, why: errors?.map((error) => error.message).join('; ') || 'GitHub did not confirm a merge queue entry.' };
  }
  return { ok: true, entryId };
}

export function mergeQueueFailure(queue: QueueObservation, entryId: string): string | undefined {
  if (!queue.entry || queue.entry.id !== entryId) return 'Removed from the merge queue without merging. Check the PR and request a merge again.';
  if (queue.entry.state === 'UNMERGEABLE') return 'Merge queue checks failed. Check the PR before requesting a merge again.';
  return undefined;
}
