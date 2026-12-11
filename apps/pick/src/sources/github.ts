import { dispatchPrLines, parsePrRef, routePrQuestionReply, syncDispatchPrQuestions, laneOf, requiresStackedMergeEndpoint } from '@lobstah/core';
import type { PrQuestionReply, PrQuestionTransport, PrRef } from '@lobstah/core';
import type { Evidence, Verb } from '@lobstah/core';
import { loadConfig, markRepliesRule, rerequestReview, storedDescriptor, withBriefHooks } from '@lobstah/core';
import { MARKER, lobstahWrote, marker, reviewToolWrote } from '../types.js';
import type { AsyncMergeResult, MergeSource, PollContext, PrCandidate, PrRun, Source, TrackedItem, WorkItem } from '../types.js';
import { prEvidenceIndex, prUrlKey } from '../pr-evidence.js';
import { approvalPatchId, reviewDiffId } from '../reviews-diff.js';

export interface GithubConfig {
  repo: string;
  key: string;
  identity: string;
  token: () => string;
  startLabel: string;
  claimedLabel: string;
  issues?: boolean;
  prFeedback?: boolean;
  feedbackBots?: string[];
}

const API = 'https://api.github.com';

interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: Array<{ name: string }>;
  pull_request?: unknown;
}

interface GhUser {
  login: string;
  type?: string;
}

interface GhReview {
  id: number;
  user: GhUser;
  state: string;
  commit_id: string;
  submitted_at: string;
  body: string | null;
}

interface GhComment {
  id: number;
  body: string;
  user: GhUser;
  created_at: string;
  html_url?: string;
  in_reply_to_id?: number;
}

interface GhReviewComment extends GhComment {
  node_id: string;
  pull_request_review_id: number | null;
  in_reply_to_id?: number;
}

interface GhReviewThread {
  path: string;
  line: number | null;
  originalLine: number | null;
  isResolved: boolean;
  comments: { nodes: Array<{ id: string; url: string }> };
}

interface GhThreadPage {
  nodes: GhReviewThread[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

interface FeedbackEvent {
  at: string;
  tag: string;
  own: boolean;
  text: string;
  reviewer?: string;
  review?: GhReview;
}

interface PrFeedback {
  tag: string;
  heldOnly: boolean;
  context: string;
  personFeedback: string;
  reviewers: string[];
  reviewThreadId?: number;
}

function feedbackText(login: string, body: string | null, url?: string): string {
  return `${login}${url ? ` (${url})` : ''}:\n${body?.trim() || '(No text.)'}`;
}

const REVIEW_FEEDBACK_SETTLE_MS = 30_000;

const SUBMITTED_REVIEW_TAG = 'rv';
const INLINE_THREAD_COMMENT_TAG = 'rc';
const CONVERSATION_COMMENT_TAG = 'ic';

interface GhPull {
  number: number;
  title: string;
  state: string;
  html_url: string;
  user: { login: string };
  head: { ref: string; sha: string; repo?: { full_name?: string } };
  base?: { ref: string; sha?: string; repo?: { default_branch?: string; full_name?: string } };
  stack?: { number: number; position: number; size: number; base: { ref: string } } | null;
  labels: Array<{ name: string }>;
  assignees: Array<{ login: string }>;
  requested_reviewers?: GhUser[];
  mergeable_state?: string;
  draft: boolean;
}

export class GithubSource implements Source, MergeSource {
  name: string;
  private defaultBranchRead?: Promise<string>;
  private reviewDiffs = new Map<string, string>();
  constructor(private cfg: GithubConfig) {
    this.name = `gh:${cfg.repo}`;
  }

  owns(key: string): boolean {
    if (!key.startsWith(`${this.name}#`)) return false;
    return key.startsWith(`${this.name}#pr`) ? this.cfg.prFeedback !== false : this.cfg.issues !== false;
  }

  private async api<T>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(`${API}${url}`, {
      method,
      headers: {
        authorization: `Bearer ${this.cfg.token()}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'lobstah-pick',
        'X-GitHub-Api-Version': '2026-03-10',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 409 && url.endsWith('/merge-async')) {
      const existing = await res.json() as AsyncMergeResult;
      if (existing.status === 'pending' && existing.details?.uuid &&
          existing.details.expected_head_sha === (body as { sha?: string })?.sha &&
          existing.details.merge_method === (body as { merge_method?: string })?.merge_method) return existing as T;
      throw new Error('github merge-async: 409 A different merge request is already pending.');
    }
    if (!res.ok) throw new Error(`github ${method} ${url}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  }

  private issueKey(n: number): string {
    return `gh:${this.cfg.repo}#${n}`;
  }
  private numberOf(key: string): number {
    return Number(key.split('#').pop());
  }

  async poll(ctx?: PollContext): Promise<WorkItem[]> {
    const items: WorkItem[] = [];
    const issues = this.cfg.issues === false ? [] : await this.api<GhIssue[]>(
      'GET',
      `/repos/${this.cfg.repo}/issues?labels=${encodeURIComponent(this.cfg.startLabel)}&assignee=${this.cfg.identity}&state=open&per_page=50`,
    );
    for (const issue of issues) {
      if (issue.pull_request) continue;
      items.push({
        key: this.issueKey(issue.number),
        kind: 'issue',
        repoKey: this.cfg.key,
        title: issue.title,
        brief: withBriefHooks(
          `${issue.title}\n\n${issue.body ?? ''}\n\nWhen the change is complete, commit it, push the branch, and open a PR against ${this.cfg.repo} referencing #${issue.number}.`,
          loadConfig(),
          this.cfg.key,
          'issue',
        ),
      });
    }
    if (this.cfg.prFeedback === false) return items;
    const evidence = prEvidenceIndex();
    const pulls = await this.api<GhPull[]>('GET', `/repos/${this.cfg.repo}/pulls?state=open&per_page=50`);
    for (const pr of pulls) {
      const { dispatchId: uuid } = this.pullOwnership(pr, evidence);
      if (!uuid) continue;
      const subject = `gh:${this.cfg.repo}#pr${pr.number}`;
      const feedback = await this.latestFeedback(pr.number, pr.user.login, ctx?.runs(subject, uuid) ?? []);
      if (!feedback) continue;
      items.push({
        key: `${subject}@${feedback.tag}`,
        subject,
        kind: 'review',
        repoKey: this.cfg.key,
        title: pr.title,
        followUp: uuid,
        pr: { url: pr.html_url, headRefName: pr.head.ref, headSha: pr.head.sha, feedbackReviewers: feedback.reviewers, ...(feedback.reviewThreadId ? { reviewThreadId: feedback.reviewThreadId } : {}) },
        ...(feedback.heldOnly ? { heldOnly: true } : {}),
        ...(feedback.personFeedback ? { personFeedback: feedback.personFeedback } : {}),
        brief: withBriefHooks(
          `Address the review feedback on ${pr.html_url} (branch ${pr.head.ref}). Check out that branch in this worktree, read the full review discussion with \`gh pr view ${pr.number} --comments\`, implement what the feedback asks, and push. Reply to review threads where a reply is warranted. ${markRepliesRule(uuid)} ${rerequestReview({ url: pr.html_url, number: pr.number, repo: this.cfg.repo, baseRefName: pr.base?.ref }, undefined, feedback.reviewers)}${feedback.context}`,
          loadConfig(),
          this.cfg.key,
          'review',
        ),
      });
    }
    return items;
  }

  private async latestFeedback(pullNumber: number, workerLogin: string, runs: readonly PrRun[]): Promise<PrFeedback | undefined> {
    const pr = parsePrRef(`https://github.com/${this.cfg.repo}/pull/${pullNumber}`)!;
    const events: FeedbackEvent[] = [];
    const isOwnIdentity = (login: string): boolean => login.toLowerCase() === this.cfg.identity.toLowerCase();
    const isWorker = (login: string): boolean => isOwnIdentity(login) || login.toLowerCase() === workerLogin.toLowerCase();
    const reviews = await this.paged<GhReview>(`/repos/${this.cfg.repo}/pulls/${pullNumber}/reviews`);
    const discussion = await this.paged<GhReviewComment>(`/repos/${this.cfg.repo}/pulls/${pullNumber}/comments`);
    const conversation = await this.paged<GhComment>(`/repos/${this.cfg.repo}/issues/${pullNumber}/comments`);
    const replies = [...discussion.map((reply) => ({ reply, kind: 'review' as const })), ...conversation.map((reply) => ({ reply, kind: 'conversation' as const }))]
      .sort((left, right) => ms(left.reply.created_at) - ms(right.reply.created_at) || left.reply.id - right.reply.id);
    const answers = new Set<string>();
    for (const { reply, kind } of replies) {
      if (routePrQuestionReply(pr, reply, this.cfg.identity, kind)) answers.add(`${kind}:${reply.id}`);
    }
    const comments = discussion.filter((comment) => !answers.has(`review:${comment.id}`));
    const byReview = new Map(reviews.map((review) => [review.id, review]));
    const feedbackBots = new Set<string>((this.cfg.feedbackBots ?? []).map((login) => login.toLowerCase()));
    const isIgnoredBot = (user: GhUser): boolean => user.type === 'Bot' && !feedbackBots.has(user.login.toLowerCase());
    const isReviewerFeedback = (user: GhUser, body: string | null): boolean =>
      !lobstahWrote(body) && (reviewToolWrote(body) || (!isIgnoredBot(user) && !isWorker(user.login)));
    const isExternalComment = (comment: GhReviewComment): boolean => isReviewerFeedback(comment.user, comment.body);
    for (const review of reviews) {
      if (!review.submitted_at || !isReviewerFeedback(review.user, review.body)) continue;
      const inline = comments.some((comment) => comment.pull_request_review_id === review.id &&
        ms(comment.created_at) <= ms(review.submitted_at) && isExternalComment(comment));
      const actionable = review.state === 'CHANGES_REQUESTED' || (review.state === 'COMMENTED' && ((review.body ?? '').trim() !== '' || inline));
      if (actionable) events.push({ at: review.submitted_at, tag: `${SUBMITTED_REVIEW_TAG}${review.id}`, own: false, text: feedbackText(review.user.login, review.body), reviewer: review.user.login, review });
    }
    for (const c of comments) {
      if (!isExternalComment(c)) continue;
      const review = c.pull_request_review_id == null ? undefined : byReview.get(c.pull_request_review_id);
      if (review && (!review.submitted_at || ms(c.created_at) <= ms(review.submitted_at))) continue;
      events.push({ at: c.created_at, tag: `${INLINE_THREAD_COMMENT_TAG}${c.id}`, own: false, text: feedbackText(c.user.login, c.body, c.html_url), reviewer: c.user.login,
        ...(review && isReviewerFeedback(review.user, review.body) &&
          ['CHANGES_REQUESTED', 'COMMENTED'].includes(review.state) ? { review } : {}),
      });
    }
    for (const c of conversation) {
      if (answers.has(`conversation:${c.id}`)) continue;
      if (!lobstahWrote(c.body) && !isIgnoredBot(c.user)) events.push({ at: c.created_at, tag: `${CONVERSATION_COMMENT_TAG}${c.id}`, own: isOwnIdentity(c.user.login), text: feedbackText(c.user.login, c.body, c.html_url), reviewer: isWorker(c.user.login) ? undefined : c.user.login });
    }
    const guarded = guardFeedback(events, runs);
    if (!guarded) return undefined;
    const personFeedback: string = events
      .filter((event) => ms(event.at) > latestRunStart(runs))
      .sort((left, right) => ms(left.at) - ms(right.at))
      .map((event) => event.text)
      .join('\n\n');
    const reviewers = [...new Map(events.filter((event) => event.reviewer && (event.tag === guarded.tag || ms(event.at) > latestRunStart(runs)))
      .map((event) => [event.reviewer!.toLowerCase(), event.reviewer!])).values()];
    const feedback = { ...guarded, personFeedback, reviewers };
    const trigger = events.find((event) => event.tag === feedback.tag)!;
    if (trigger.tag.startsWith(CONVERSATION_COMMENT_TAG)) return { ...feedback, context: '' };
    if (Date.now() - ms(trigger.at) < REVIEW_FEEDBACK_SETTLE_MS) return undefined;
    const threads = await this.unresolvedFeedbackThreads(pullNumber, discussion);
    const review = trigger.review;
    const origin = comments.find((comment) => trigger.tag === `${INLINE_THREAD_COMMENT_TAG}${comment.id}`);
    const initialThreads = review ? [...new Set(comments.filter((comment) => comment.pull_request_review_id === review.id &&
      ms(comment.created_at) <= ms(review.submitted_at) && isExternalComment(comment)).map((comment) => comment.in_reply_to_id ?? comment.id))] : [];
    const reviewThreadId = origin ? origin.in_reply_to_id ?? origin.id : initialThreads.length === 1 ? initialThreads[0] : undefined;
    const body = review ? `\n\nReview by ${review.user.login} (${review.state}):\n${review.body?.trim() || '(No review body.)'}` : '';
    return { ...feedback, context: `${body}${threads}`, ...(reviewThreadId !== undefined ? { reviewThreadId } : {}) };
  }

  private async unresolvedFeedbackThreads(pullNumber: number, comments: readonly GhReviewComment[]): Promise<string> {
    const [owner, repo] = this.cfg.repo.split('/');
    const threads: string[] = [];
    const visited = new Set<string>();
    let cursor: string | null = null;
    do {
      const result: { data?: { repository?: { pullRequest?: { reviewThreads: GhThreadPage } } }; errors?: Array<{ message: string }> } =
        await this.api('POST', '/graphql', {
          query: `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
            repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
              reviewThreads(first: 100, after: $cursor) {
                pageInfo { hasNextPage endCursor }
                nodes { path line originalLine isResolved comments(first: 1) { nodes { id url } } }
              }
            } }
          }`,
          variables: { owner, repo, number: pullNumber, cursor },
        });
      const page = result.data?.repository?.pullRequest?.reviewThreads;
      if (result.errors?.length || !page?.pageInfo || !Array.isArray(page.nodes)) throw new Error('github review feedback: could not read complete review threads');
      for (const thread of page.nodes) {
        if (thread.isResolved) continue;
        const root = thread.comments.nodes[0];
        if (!root) throw new Error('github review feedback: missing thread comment');
        const rootComment = comments.find((comment) => comment.node_id === root.id);
        if (!rootComment) throw new Error('github review feedback: missing thread discussion');
        const discussion = comments.filter((comment) => comment.id === rootComment.id || comment.in_reply_to_id === rootComment.id);
        const line = thread.line ?? thread.originalLine;
        threads.push(`${thread.path}${line == null ? '' : `:${line}`} — ${root.url}\n${discussion.map((comment) => `${comment.user.login}: ${comment.body}`).join('\n\n')}`);
      }
      if (!page.pageInfo.hasNextPage) break;
      cursor = page.pageInfo.endCursor;
      if (!cursor || visited.has(cursor)) throw new Error('github review feedback: repeated or missing thread cursor');
      visited.add(cursor);
    } while (cursor);
    return threads.length ? `\n\nUnresolved review threads:\n\n${threads.join('\n\n')}` : '';
  }

  private async paged<T>(url: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const batch = await this.api<T[]>('GET', `${url}?per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
    }
  }

  async claim(item: WorkItem): Promise<boolean> {
    if (item.kind === 'review') return true;
    const n = this.numberOf(item.key);
    const issue = await this.api<GhIssue>('GET', `/repos/${this.cfg.repo}/issues/${n}`);
    if (issue.labels.some((l) => l.name === this.cfg.claimedLabel)) return false;
    await this.api('POST', `/repos/${this.cfg.repo}/issues/${n}/labels`, { labels: [this.cfg.claimedLabel] });
    await this.api('DELETE', `/repos/${this.cfg.repo}/issues/${n}/labels/${encodeURIComponent(this.cfg.startLabel)}`).catch(() => {});
    return true;
  }

  async report(key: string, verb: Verb, evidence: Evidence & { uuid: string }): Promise<void> {
    const n = this.numberOf(key.replace(/@.*$/, '').replace('#pr', '#'));
    if (key.includes('#pr') && verb === 'needs-decision') {
      await syncDispatchPrQuestions(evidence.uuid, laneOf(evidence.uuid) ?? 'work', this.questionTransport(), parsePrRef(`https://github.com/${this.cfg.repo}/pull/${n}`)!);
      return;
    }
    if (key.includes('#pr') && verb === 'done') await this.requestFeedbackReview(n, evidence.uuid);
    const lines = [`${marker(evidence.uuid)} **${verb}**`];
    lines.push(...dispatchPrLines(evidence));
    if (evidence.branch) lines.push(`branch: \`${evidence.branch}\``);
    if (evidence.note) lines.push(evidence.note);
    await this.api('POST', `/repos/${this.cfg.repo}/issues/${n}/comments`, { body: lines.join('\n') });
  }

  private async requestFeedbackReview(n: number, uuid: string): Promise<void> {
    const started = storedDescriptor(uuid, laneOf(uuid) ?? 'work')?.pr;
    if (!started?.headSha) return;
    const pr = await this.api<GhPull>('GET', `/repos/${this.cfg.repo}/pulls/${n}`);
    if (pr.state !== 'open' || pr.head.sha === started.headSha) return;
    const reviews = await this.latestReviews(n);
    const addressed = started.feedbackReviewers?.map((login) => login.toLowerCase());
    const candidates = reviews.filter((review) => review.state === 'CHANGES_REQUESTED' &&
      (!addressed || addressed.includes(review.user.login.toLowerCase())));
    if (!candidates.length) return;
    const commit = await this.api<{ commit: { committer: { date: string } } }>('GET', `/repos/${this.cfg.repo}/commits/${pr.head.sha}`);
    const headAt = Date.parse(commit.commit.committer.date);
    const reviewers = candidates.filter((review) => Date.parse(review.submitted_at) < headAt).map((review) => review.user.login);
    await this.requestMissingReviewers(pr, reviewers);
  }

  private async requestMissingReviewers(pr: GhPull, reviewers: readonly string[]): Promise<void> {
    const excluded = new Set([pr.user.login, ...(pr.requested_reviewers ?? []).map((reviewer) => reviewer.login)].map((login) => login.toLowerCase()));
    const requested = [...new Map(reviewers.filter((reviewer) => !excluded.has(reviewer.toLowerCase()))
      .map((reviewer) => [reviewer.toLowerCase(), reviewer])).values()];
    if (requested.length) await this.api('POST', `/repos/${this.cfg.repo}/pulls/${pr.number}/requested_reviewers`, { reviewers: requested });
  }

  private questionTransport(): PrQuestionTransport {
    const repo = (pr: PrRef) => `/repos/${pr.owner}/${pr.repo}`;
    return {
      identity: this.cfg.identity,
      comments: (pr) => this.paged<PrQuestionReply>(`${repo(pr)}/issues/${pr.number}/comments`),
      reviewComments: (pr) => this.paged<PrQuestionReply>(`${repo(pr)}/pulls/${pr.number}/comments`),
      post: (pr, body) => this.api('POST', `${repo(pr)}/issues/${pr.number}/comments`, { body }),
      edit: (pr, id, body) => this.api('PATCH', `${repo(pr)}/issues/comments/${id}`, { body }),
    };
  }

  async createLiveComment(key: string, body: string): Promise<string> {
    const n = this.numberOf(key.replace(/@.*$/, '').replace('#pr', '#'));
    const result = await this.api<{ id: number }>('POST', `/repos/${this.cfg.repo}/issues/${n}/comments`, { body });
    return String(result.id);
  }

  async editLiveComment(_key: string, commentId: string, body: string): Promise<void> {
    await this.api('PATCH', `/repos/${this.cfg.repo}/issues/comments/${commentId}`, { body });
  }

  async inbound(key: string, since?: string): Promise<string[]> {
    if (key.includes('#pr')) return [];
    const n = this.numberOf(key);
    const url = `/repos/${this.cfg.repo}/issues/${n}/comments${since ? `?since=${encodeURIComponent(since)}` : ''}`;
    const comments = await this.api<Array<{ body: string; user: { login: string } }>>('GET', url);
    return comments.filter((c) => c.user.login !== this.cfg.identity && !lobstahWrote(c.body)).map((c) => c.body);
  }

  async inProgress(): Promise<TrackedItem[]> {
    if (this.cfg.issues === false) return [];
    const issues = await this.api<GhIssue[]>(
      'GET',
      `/repos/${this.cfg.repo}/issues?labels=${encodeURIComponent(this.cfg.claimedLabel)}&state=all&per_page=100`,
    );
    return issues.filter((i) => !i.pull_request).map((i) => ({ key: this.issueKey(i.number), open: i.state === 'open' }));
  }

  async recoverUuid(key: string): Promise<string | undefined> {
    const n = this.numberOf(key);
    const comments = await this.api<Array<{ body: string }>>('GET', `/repos/${this.cfg.repo}/issues/${n}/comments?per_page=100`);
    for (const c of comments.reverse()) {
      const m = MARKER.exec(c.body);
      if (m) return m[1];
    }
    return undefined;
  }

  async reset(key: string, note: string): Promise<void> {
    const n = this.numberOf(key);
    await this.api('POST', `/repos/${this.cfg.repo}/issues/${n}/comments`, { body: note });
    await this.api('POST', `/repos/${this.cfg.repo}/issues/${n}/labels`, { labels: [this.cfg.startLabel] });
    await this.api('DELETE', `/repos/${this.cfg.repo}/issues/${n}/labels/${encodeURIComponent(this.cfg.claimedLabel)}`).catch(() => {});
  }

  private async latestReviews(n: number): Promise<GhReview[]> {
    const all = await this.paged<GhReview>(`/repos/${this.cfg.repo}/pulls/${n}/reviews`);
    const latest = new Map<string, GhReview>();
    for (const r of all) {
      if (r.state !== 'APPROVED' && r.state !== 'CHANGES_REQUESTED' && r.state !== 'DISMISSED') continue;
      latest.set(r.user.login.toLowerCase(), r);
    }
    return [...latest.values()];
  }

  private async reviewedChanges(base: string, head: string): Promise<string | undefined> {
    const key = `${base}...${head}`;
    const cached = this.reviewDiffs.get(key);
    if (cached) return cached;
    const fingerprint = await reviewDiffId(this.cfg.repo, base, head,
      { token: this.cfg.token, now: Date.now(), log: (_message: string): void => {}, patchId: approvalPatchId });
    if (fingerprint) {
      if (this.reviewDiffs.size >= 200) this.reviewDiffs.clear();
      this.reviewDiffs.set(key, fingerprint);
    }
    return fingerprint;
  }

  private pullOwnership(pr: GhPull, evidence: ReadonlyMap<string, string>): { owned: boolean; dispatchId: string | undefined } {
    const branchDispatchId = /^lobstah\/([0-9a-f-]{36})$/.exec(pr.head.ref)?.[1];
    const authoredByIdentity = pr.user.login === this.cfg.identity;
    const dispatchId = branchDispatchId && (authoredByIdentity || laneOf(branchDispatchId) !== undefined || [...evidence.values()].includes(branchDispatchId))
      ? branchDispatchId
      : evidence.get(prUrlKey(pr.html_url));
    return { owned: authoredByIdentity || dispatchId !== undefined, dispatchId };
  }

  private async toCandidate(pr: GhPull, evidence: ReadonlyMap<string, string> = prEvidenceIndex()): Promise<PrCandidate> {
    const eligible = this.pullOwnership(pr, evidence).owned && (!pr.head.repo?.full_name || pr.head.repo.full_name.toLowerCase() === this.cfg.repo.toLowerCase());
    const reviews = eligible ? await this.latestReviews(pr.number) : [];
    const defaultBranch = pr.base?.repo?.default_branch ?? await (this.defaultBranchRead ??=
      this.api<{ default_branch: string }>('GET', `/repos/${this.cfg.repo}`).then((repository) => repository.default_branch));
    if (!defaultBranch) throw new Error('GitHub did not return the default branch.');
    const unchangedHeads = new Set<string>();
    const previousApprovals = reviews.filter(review => review.state === 'APPROVED' && review.commit_id !== pr.head.sha);
    if (pr.base?.sha && previousApprovals.length) {
      const currentDiff = await this.reviewedChanges(pr.base.sha, pr.head.sha);
      if (currentDiff) for (const head of new Set(previousApprovals.map(review => review.commit_id))) {
        const reviewedDiff = await this.reviewedChanges(pr.base.sha, head);
        if (reviewedDiff === currentDiff) unchangedHeads.add(head);
      }
    }
    return {
      number: pr.number,
      url: pr.html_url,
      author: pr.user.login,
      headSha: pr.head.sha,
      headRef: pr.head.ref,
      baseRef: pr.base?.ref,
      defaultBranch,
      ...(pr.stack ? { linkedStack: { ...pr.stack, base: pr.stack.base.ref } } : {}),
      eligible,
      labels: pr.labels.map((l) => l.name),
      assignees: pr.assignees.map((a) => a.login),
      reviews: reviews.map((r) => ({ id: r.id, author: r.user.login, state: r.state, sha: r.commit_id,
        ...(unchangedHeads.has(r.commit_id) ? { unchanged: true } : {}) })),
      mergeableState: pr.draft ? 'draft' : (pr.mergeable_state ?? 'unknown'),
    };
  }

  async mergeCandidates(): Promise<PrCandidate[]> {
    this.defaultBranchRead = undefined;
    const pulls: GhPull[] = [];
    for (let page = 1; ; page++) {
      const batch = await this.api<GhPull[]>('GET', `/repos/${this.cfg.repo}/pulls?state=open&per_page=100&page=${page}`);
      pulls.push(...batch);
      if (batch.length < 100) break;
    }
    const evidence = prEvidenceIndex();
    return Promise.all(pulls.map((p) => this.toCandidate(p, evidence)));
  }

  async refresh(n: number): Promise<PrCandidate | undefined> {
    const pr = await this.api<GhPull>('GET', `/repos/${this.cfg.repo}/pulls/${n}`);
    return pr.state === 'open' ? this.toCandidate(pr) : undefined;
  }

  async disposition(n: number): Promise<'open' | 'merged' | 'closed'> {
    const pr = await this.api<GhPull & { merged_at?: string | null }>('GET', `/repos/${this.cfg.repo}/pulls/${n}`);
    if (pr.state === 'open') return 'open';
    return pr.merged_at ? 'merged' : 'closed';
  }

  forgeRepo(): string {
    return this.cfg.repo;
  }

  async updateBranch(n: number): Promise<void> {
    const pr = await this.api<GhPull>('GET', `/repos/${this.cfg.repo}/pulls/${n}`);
    await this.api('PUT', `/repos/${this.cfg.repo}/pulls/${n}/update-branch`, { expected_head_sha: pr.head.sha });
  }

  async requestReview(n: number, reviewers: string[]): Promise<void> {
    const pr = await this.api<GhPull>('GET', `/repos/${this.cfg.repo}/pulls/${n}`);
    await this.requestMissingReviewers({ ...pr, number: n }, reviewers);
  }

  async merge(n: number, method: string, expectedHeadSha?: string): Promise<void | AsyncMergeResult> {
    let result: { merged?: boolean; message?: string };
    try {
      result = await this.api('PUT', `/repos/${this.cfg.repo}/pulls/${n}/merge`, { merge_method: method, ...(expectedHeadSha ? { sha: expectedHeadSha } : {}) });
    } catch (error) {
      if (!(error instanceof Error) || !requiresStackedMergeEndpoint(error.message)) throw error;
      if (!expectedHeadSha) throw new Error('Cannot merge a stack without the checked head.');
      const queued = await this.mergeLinked(n, method, expectedHeadSha);
      if (queued.status === 'failed') throw new Error(queued.details.message ?? 'GitHub refused the stack merge.');
      if (!['pending', 'enqueued', 'merged'].includes(queued.status) || (queued.status === 'pending' && !queued.details.uuid)) {
        throw new Error('GitHub did not return an accepted merge request.');
      }
      return queued;
    }
    if (result.merged !== true) throw new Error(result.message ?? 'GitHub did not merge the PR.');
  }

  async retarget(number: number, branch: string): Promise<void> {
    await this.api('PATCH', `/repos/${this.cfg.repo}/pulls/${number}`, { base: branch });
  }

  async includesBase(number: number): Promise<boolean> {
    const pr = await this.api<GhPull>('GET', `/repos/${this.cfg.repo}/pulls/${number}`);
    if (!pr.base?.sha) throw new Error('GitHub did not return the base commit.');
    const comparison = await this.api<{ behind_by: number }>('GET', `/repos/${this.cfg.repo}/compare/${pr.base.sha}...${pr.head.sha}`);
    return comparison.behind_by === 0;
  }

  async checks(number: number, head: string): Promise<'green' | 'pending' | 'red'> {
    const [owner, repo] = this.cfg.repo.split('/');
    const result = await this.api<{ data?: { repository?: { pullRequest?: { headRefOid: string; commits: { nodes: Array<{ commit: { statusCheckRollup?: { state: string } | null } }> } } } }; errors?: unknown[] }>('POST', '/graphql', {
      query: 'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){headRefOid commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}',
      variables: { owner, repo, number },
    });
    const pr = result.data?.repository?.pullRequest;
    if (result.errors?.length || !pr || pr.headRefOid !== head) return 'pending';
    const status = pr.commits.nodes[0]?.commit.statusCheckRollup?.state;
    return status === 'SUCCESS' ? 'green' : status === 'FAILURE' || status === 'ERROR' ? 'red' : 'pending';
  }

  async linkedMembers(stack: number): Promise<number[]> {
    const result = await this.api<{ pull_requests: Array<{ number: number; state: string }> }>('GET', `/repos/${this.cfg.repo}/stacks/${stack}`);
    return result.pull_requests.filter((pr) => pr.state === 'open').map((pr) => pr.number);
  }

  async mergeLinked(number: number, method: string, head: string): Promise<AsyncMergeResult> {
    return this.api('PUT', `/repos/${this.cfg.repo}/pulls/${number}/merge-async`, { merge_method: method, sha: head, merge_action: 'default' });
  }

  async linkedResult(number: number, uuid: string): Promise<AsyncMergeResult> {
    return this.api('GET', `/repos/${this.cfg.repo}/pulls/${number}/merge-async/${encodeURIComponent(uuid)}`);
  }

  async comment(n: number, text: string): Promise<void> {
    await this.api('POST', `/repos/${this.cfg.repo}/issues/${n}/comments`, { body: text });
  }

  async addLabel(n: number, label: string): Promise<void> {
    await this.api('POST', `/repos/${this.cfg.repo}/issues/${n}/labels`, { labels: [label] });
  }

  repoKey(): string {
    return this.cfg.key;
  }
}

const ms = (iso: string): number => Date.parse(iso) || 0;

const latestRunStart = (runs: readonly PrRun[]): number => Math.max(0, ...runs.map((run) => ms(run.start)));

export function guardFeedback(
  events: ReadonlyArray<{ at: string; tag: string; own: boolean }>,
  runs: readonly PrRun[],
): { tag: string; heldOnly: boolean } | undefined {
  const runAt = (at: string): PrRun | undefined =>
    runs.find((r) => ms(r.start) <= ms(at) && (r.end === undefined || ms(at) <= ms(r.end)));
  const counted: Array<{ at: string; tag: string; held: boolean }> = [];
  for (const e of events) {
    const run = e.own ? runAt(e.at) : undefined;
    if (run?.heldOnly) continue;
    counted.push({ at: e.at, tag: e.tag, held: run !== undefined });
  }
  counted.sort((a, b) => (a.at === b.at ? a.tag.localeCompare(b.tag) : ms(a.at) - ms(b.at)));
  const newest = counted.at(-1);
  if (!newest) return undefined;
  const since = latestRunStart(runs);
  const opening = counted.filter((e) => ms(e.at) > since);
  return { tag: newest.tag, heldOnly: opening.length > 0 && opening.every((e) => e.held) };
}
