# Pickup — tracker add-on

**Local work pickup from Linear and GitHub, without webhooks.**

Pickup is a poll loop that runs beside the daemon. It polls trackers outbound,
translates matching items into queue descriptors, translates state files back
into tracker updates, and — where enabled — merges approved PRs. It is the
fourth caller: core never learns it exists.

```
Linear / GitHub  <──poll──  apps/pick  ──writes──>  queue/
                 <──report──            <──reads───   state/  evidence  events
```

---

## Why polling is the product, not the compromise

Every existing tracker-driven agent needs inbound networking — OAuth apps plus
a tunnel, often sold as the hosted tier's headline feature. A webhook target
cannot run on a laptop behind NAT that sleeps.

A poll loop has zero inbound surface. No listener, no tunnel, no public
exposure. Offline means it doesn't poll; wake means it catches up. Latency is
the poll interval — 30–60 seconds against tasks measured in minutes.

This is the queue contract's own rule applied one layer up: watch as an
optimization, poll as the guarantee.

## Boundary

Pickup holds tracker credentials, so it lives in `apps/`, never `packages/core`
— the same rule that governs the bridge and the node plugin. Core stays free of
network, OAuth, and tracker vocabulary.

**Secrets never live in the config file.** Each source configures a token
*source*, in precedence order: `tokenCommand` (exec'd and cached ~5 minutes —
the fit for hourly-expiring GitHub App installation tokens, e.g. a
`gh-app-token.sh`-style minting script), `tokenFile` (read per call, so
rotation just works), or `tokenEnv` (read per call, so a wrapper can refresh
it). This mirrors OpenClaw's own secret-reference pattern: config carries a
reference, never the secret.

**GitHub permissions.** A GitHub App behind pickup, the workers, and PR
watches needs `Checks: read`, `Pull requests: read and write`,
`Contents: read and write`, `Metadata: read`, and — for GitHub issue
pickup — `Issues: read and write`. [github.md](github.md) says what each one
is used for and what fails without it; `lobstah doctor` probes them.

**Notifications are a hook, not a vendor.** `[hooks.pickupNotify].command`
is exec'd on every verb transition with `LOBSTAH_KEY`, `LOBSTAH_UUID`,
`LOBSTAH_VERB`, `LOBSTAH_NOTE`, and `LOBSTAH_PR_URL` in the environment —
fire-and-forget, never blocking the loop. Point it at whatever the host
already has (a Slack helper, `openclaw message send`); lobstah stays free of
messaging vendors.

**Live status.** With `[pickup].liveComment = true` (the default), pickup
creates one marked, editable comment per dispatch on Linear or GitHub. It
shows the current verb, waiting reason/link, latest activity and staleness,
elapsed time, attempt, branch, last commit, commits ahead of trunk, and draft
PR when known. Pickup edits it at most once per minute unless the verb changes,
and does not rewrite it when the underlying status is unchanged. A
`needs-decision`, `blocked`, `failed`, or `done` transition also gets a new
comment so humans are notified. If the tracker cannot edit the live comment,
pickup continues with the older transition-comment behavior.

**No LLM in the loop.** Issue-to-descriptor translation is mechanical. Judgment
about an ambiguous issue belongs to the dispatched agent, which reports
`needs-decision` — not to pickup. Fleet setups that wake an LLM to poll a
tracker pay tokens for a mechanical translation; a deterministic program is
the right tool, and it keeps token cost proportional to real work.

---

## Architecture

```
apps/pick/
  sources/
    linear/        # API key or OAuth app actor token
    github/        # PAT or GitHub App installation token
  loops/
    dispatch/      # issues + review feedback → descriptors
    reconcile/     # tracker state ⟷ lobstah state, both directions
    merge/         # opt-in: merge approved PRs, dispatch rebases on conflict
```

One source interface, four methods:

```ts
interface Source {
  poll(): WorkItem[]                    // items matching the pickup rules
  claim(item: WorkItem): boolean        // tracker-side state transition
  report(id: string, verb: Verb, evidence: Evidence): void
  inbound(id: string): Message[]        // new human comments since last poll
}
```

A source translates tracker vocabulary to lobstah vocabulary and nothing else.
The three loops are tracker-agnostic and drive whichever sources are configured.

---

## Dispatch loop

### Pickup rules

| Rule | Trigger | Descriptor |
|---|---|---|
| Issue pickup | Assigned to the configured identity, in the configured start state | Implementation brief from the issue |
| Feedback pickup | Human feedback on an open PR that maps back to a dispatch | Address-feedback brief; the agent reads the live thread |

A dispatch reports `done` when its PR opens, so the reviewer's side of the
conversation has to re-enter the queue as its own work. Feedback pickup
covers all of it: a `CHANGES_REQUESTED` review on any sha (a review of a
slightly stale head still asks for changes), a comment review with a body or
inline comments, a standalone inline review-thread comment, or a conversation
comment. A submitted review and its initial inline comments share one round
key (`pr<n>@rv<review id>`). Review feedback waits for 30 seconds without new
feedback before opening a round, so a burst of inline comments starts one
round. `APPROVED`, `DISMISSED`, and pending reviews never start rounds, nor do
their initial inline comments. Reviews and inline comments from the configured
identity or PR author never start rounds. Marked comments never start rounds.
The brief includes the triggering review's body and all unresolved inline
discussions, with file, line, text and thread links. Resolved threads are omitted.

Conversation comments keep their existing pickup behavior, including bot
comments and immediate pickup. The configured identity counts here because
lobstah's workers post as that account: the owner's own "also handle X" on a trap's PR differs from a worker's
reply only by the marker. An **active-round guard** covers a worker that
forgets the marker. An unmarked identity comment made while a lobstah run on
the PR works (the implementation dispatch or a round) is held: it waits for
the run to end, then opens a round. A round opened only by such held
comments drops, rather than holds, the identity's unmarked comments made
during its own run. A forgetful worker costs at most one extra round, never
a loop. A comment the owner writes during that one round is dropped too.

Everything lobstah writes carries a marker: status and live comments lead
with `[lobstah:<uuid>]`; notes with no dispatch behind them (an orphan reset)
end with the hidden `<!-- lobstah -->`; and the feedback and review-repair
briefs tell the worker to end every reply it posts with
`<!-- lobstah:<id> -->`. A review, inline comment, or conversation comment
carrying either marker is never feedback.

The PR maps back to a dispatch two ways: a `lobstah/<uuid>` branch names it
directly, and any other branch — a soaked session's PR — resolves through
the PR URL in its worker's evidence (`report --pr <url>`, or a trap's beat). A PR
that maps to neither is not lobstah's to answer.

A round goes to the trap that worked the PR (its claim, else its delivery
receipt) while that trap is live, and waits `[watch].repairTrapWaitSecs` for
it, as a repair chore does. Past the wait, any trap of the repo or the
daemon may take it.

Each feedback **round** is keyed by the newest feedback event, so a new
comment after a round completes opens the next round, while the same standing
feedback never double-dispatches. Rounds on one PR serialize — a round that
arrives while the previous one runs buffers until it finishes — and each
round sets `followUp` to the latest session in the chain (the previous
round, else the implementation dispatch), so feedback lands on the context
that made the choices; a fully culled chain starts cold and reads the thread
like anyone else. A round or implementation paused waiting on `review` or
`pr` counts as finished here: it waits for exactly this feedback, so the
feedback starts the next round. Paused on anything else, it still holds. A rebase chore starts cold on purpose — the conflict is
about commits the original session never saw.

### Claiming

The tracker-side state transition is the cross-machine mutex. Moving the issue
to In Progress (or applying a claim label) is pickup's atomic rename: two
machines polling the same workspace cannot double-dispatch, because exactly one
claim succeeds.

Pickup owns the mapping from tracker item to dispatch UUID, in its own state
directory. This is the design's rule — whoever dispatched holds the mapping — and
it is what lets `report` and `reconcile` correlate without anything on the
tracker knowing lobstah's identifiers.

### Routing and briefs

The descriptor's `repo` key resolves from config. The tracker never carries
machine detail:

```toml
[pickup.linear]
assignField = "delegate"             # agent token: Linear assigns agents via delegate
startState  = "Todo"
route       = { ENG = "myapp" }      # team key → repo key
```

GitHub routing needs no map: with no `repo` named in `[pickup.github]`, every
`[repos.<key>]` that opted in with `pickup = true` and has a GitHub `origin`
is polled, and the repo key doubles as the routing key. Opt-in is explicit —
being configured for dispatch never makes a repo pickable by itself.

The brief is assembled from the item — title, description, comments to date —
through an optional per-repo template. The issue is the durable instruction's
source; `brief.md` in `active/<uuid>/` remains the durable instruction itself.

### Reporting

Six verbs map to tracker vocabulary. The mapping is per-source and total — a
verb with no mapping is a config error at startup, not a silent drop.

| Verb | Linear (default) | GitHub (default) |
|---|---|---|
| `working` | In Progress + progress comment | comment |
| `needs-decision` | comment + `needs-human` label | comment + label |
| `blocked` | comment + `blocked` label | comment + label |
| `paused` | comment | comment |
| `done` | attach PR link, move to In Review | comment with PR link |
| `failed` | comment with evidence, back to Todo | comment with evidence |

### Inbox bridging

`inbound()` turns new human comments on a claimed item into
`inbox/<uuid>/NNN.msg` records. The tracker becomes the steering surface: a
comment on the Linear issue reaches the running agent through the same
between-turns delivery as any other inbox message — tracker-native steering
with none of the webhook plumbing.

---

## Watch loop

Pick's third loop family: standing outbound polls on anything external with
a CLI that can answer "anything new since cursor N?" — a ume review session,
a CI run. Registration goes through `lobstah watch add <key> --check <cmd>`
(the validated write path; the check contract and word set live in
[vocabulary.md](vocabulary.md#watch-contract)):

```bash
# an interactive session pushes a plan for review, then stops blocking on it
lobstah watch add ume:9f2c --check 'ume events 9f2c --since {cursor} --json'

# a worker pauses on a review round; events fork a continuation of its chain
lobstah watch add ume:9f2c --check '...' --for <dispatch-uuid>
```

Each cycle: run due checks (cadence = `[pickup].pollSecs`, or `--every` per
watch), append events, deliver by owner. Man-owned events surface through
`man wait`/`man haul` and fire `[hooks.pickupNotify]` with verb `watch`;
dispatch-owned events enqueue a continuation that forks the latest session
in the owning chain — one in flight per watch, later rounds buffer. With no
tracker sources configured, `lobstah pick` still runs in watch-only mode.
`man wait` runs due checks itself when no pick process is stamping them, so
watches work with every service stopped.

**Streams — the latency optimization.** `--stream <cmd>` names a long-lived
process (spawned with `{cursor}` substituted) that emits the same event
objects as NDJSON lines, plus bare `{"cursor": "N"}` checkpoints. Pick holds
one child per streaming watch and delivers each line the moment it arrives —
milliseconds instead of the poll interval. The queue contract's rule applies
one layer up: **watch as an optimization, poll as the guarantee** — appends
dedupe by `seq`, so the cadence check re-seeing a streamed event is a no-op,
and a dead stream just means cadence-only until the next cycle respawns it.
Stream and cadence events feed one serialized executor, so pick's state stays
single-writer. The daemon completes the fast path: it fs.watches the queue
directories, so a continuation enqueued by a stream event is claimed in
milliseconds too — end to end, an external event reaches a spawning session
in roughly harness start-up time.

## Review requests

Opt-in with `[reviews].enabled` ([configuration.md](configuration.md)). Each
cycle runs one GraphQL search for open PRs with
`user-review-requested:<identity>`, through `gh api graphql` on the shared
GitHub budget. A blocked budget skips the cycle. `user-review-requested`
matches requests that name the identity; a request made only to a team the
identity is on files nothing.

Each PR is one review item, `review:<owner>/<repo>#<n>`, in
`~/.lobstah/reviews/<owner>-<repo>-<n>/review.json`. An item holds rounds,
one per distinct PR diff while your review request stands on GitHub. A
re-request at the same head keeps the existing round and its draft. A new
push that changes the PR diff opens a fresh round even without another
request event, including after Skip or a posted review. Merging the base or
rebasing with the same diff keeps the existing round. When your review was
posted and the request comes back after it at a new head, a changed diff
opens a fresh round that drafts. The same diff instead opens a `returned`
round, which drafts nothing: in `auto-draft` and `auto-review` modes, pick
posts a comment-only review on the new head, "No changes since my review on
<short sha>; my earlier comments still stand." In other modes it only marks
the round. The glass shows a returned round as handled, not unread. A
base-only re-approval still answers an approved PR first. A changed diff
supersedes an open earlier round as `withdrawn`.
The new round follows the repo's review mode and daily automatic limit.
Diff comparisons run once per observed head and use the shared GitHub
budget; an unavailable comparison
waits for a later poll.
When the search stops returning a PR (the request was withdrawn, the
person reviewed it on GitHub, or the PR closed), pick re-reads the PR's
current requests. A direct request, or a requested team that includes the
person, keeps the round. Otherwise its open round is `withdrawn`. A pending
review or a draft the person asked for stays, but nothing drafts or
refreshes it automatically. The Reviews tab lists it under Done, not Needs
your review. A truncated search (more than 50 results) withdraws nothing.

**Drafting.** `[reviews].mode = "notify"` starts no jobs. `"on-demand"` enables the glass Review action for requested, stale, or failed rounds and starts no new requested reviews automatically. Existing drafts are repaired automatically when stale or staging fails. After a force-push with verified identical changes, an approval without inline comments or blocking findings carries over to the new head without another review job. Other old-head drafts show “stale: re-drafting” in the glass while repair starts, replacing any previous failure reason. `"auto-draft"` and `"auto-review"` start a review job for each requested round in
a configured repo: a chore-lane dispatch with the
`prReview` brief, `readOnly` (the runner pushes nothing, opens no PR, and
checkpoints nothing), and the `[reviews]` cost bounds. With `work = "trap"`
the job waits `trapWaitSecs` for a free trap of the repo, then pick hands it
to the daemon. The job reads the PR with `gh`, makes any checkout it needs
as a detached worktree of `pull/<n>/head` at the fixed path
`rounds/<round id>/checkout`, and writes `review.md` (the summary),
`comments.json` (inline comments: `path`, `line`, `side`, `body`), and `verdict.json` (`verdict`: `approve`, `comment`, or `request_changes`; `blocking`: findings with `path`, positive `line`, and `body`) into the
round's directory, `rounds/<round id>/`. Whenever the round's job ends
(drafted, stale, failed, or withdrawn and its job cancelled, a re-request
included), pick removes that checkout: `git worktree remove --force`, then
`git worktree prune`; nothing happens when the path is absent. It follows the repo's own review guidance at the PR head (REVIEW.md,
CONTRIBUTING.md, AGENTS.md, CLAUDE.md, the PR template), then the
review rules in `[hooks.brief].prReview`, then any
`[repos.<key>.hooks.brief].prReview` text. It never posts,
approves, requests changes, comments, or pushes. When the job reports done,
the round is `drafted`, or `stale` if the head moved meanwhile, or `failed`
with the reason when the files are missing or malformed. A skip rule, a PR
outside the configured repos, or `maxPerDay` jobs already started today
(UTC) leave the round `requested` with the reason. The daily cap stops only
the jobs lobstah starts on its own: a round you ask for (Draft on the
glass's Reviews tab, or a redraft) always starts, and counts toward the
day's total. `lobstah reviews redraft <key>` replaces a ready draft or retries a stale or
failed round at the current head, on the next pick cycle, in any mode.
After dismissing a review, after a returned round, or once the head moved past a posted review,
`lobstah reviews redraft <key> --new` opens a fresh round.

**Staging and posting.** With `mode = "auto-draft"` or `publish = false` for an on-demand job, a
fresh draft is staged on the PR as the identity's **pending review**:
`POST /repos/{o}/{r}/pulls/{n}/reviews` with no event, `commit_id` set to the
head the draft reviewed, the inline comments, and a body ending with
`<!-- lobstah:review <round id> -->`. GitHub shows a pending review only to
its author, so nothing is visible on the PR until the person opens it in
their review tool (`[repos.<key>].reviewTool`), edits the draft there, and
sends it, with whatever event they choose. When the request then disappears from the
search, pick reads that review once: submitted marks the round `posted` (by
`review tool`), deleted or dismissed dismisses it, and still pending keeps it in
`lobstah reviews` and Glass as “Ready to post” with its verdict’s send button. Previously withdrawn
staged drafts return to the inbox when GitHub confirms they are still pending.
A fresh draft replaces only unchanged content that lobstah generated in the
identity's lobstah-marked pending review, including drafts from older rounds.
Hand-written comments, summaries, and edits stay. A pending review without
lobstah's marker belongs to you: send or delete it before staging a new draft.
When the PR head changes, GitHub requires a new pending review for that commit:
hand-written inline comments carry over verbatim with file and line context in
the summary. A local backup survives failed replacement attempts.

With `mode = "auto-review"` (also legacy `post = "auto"`), pick publishes fresh drafts as REQUEST_CHANGES when there are blocking findings, otherwise COMMENT. An approve verdict is staged pending with a needs-you marker and always waits for the person’s Approve click; approval is never automatic. The glass Publish toggle selects draft or publish, including for on-demand jobs; the row action reads Review (draft) or Review (publish). The repo filter scopes both settings to `[repos.<key>.reviews]`, otherwise they change the global `[reviews]` default. Jobs started with publishing off stay draft-only even if the toggle changes later. Manual drafting respects `maxPerDay`, including retries of the same round. `lobstah reviews post <key>` explicitly sends a staged review as a
comment review. The glass shows Approve, Request changes, or Publish comment according to the verdict; that explicit click submits the draft’s verdict and summary as the identity. The glass shows requester names/avatars cached from the same authenticated search; workflow requests show the PR author with an automatic badge. Cards and rows open the configured review tool; drafted rounds link to their pending review. Skip (formerly Dismiss) means “Handle it yourself; removes lobstah’s draft”: it deletes any staged pending review without declining the request on GitHub. Redraft starts a stale round again. Every row action acknowledges and clears its notification and needs-you marker; opening a row only marks it seen and dims it. A stale draft is never staged or posted, including by hand. Publishing checks the live PR head immediately before submission; a changed or closed PR requires a new draft. Each round is staged at most once and posted at
most once: `staged.json` and `posted.json` in the round's directory are
created with `wx` before the call and removed if it fails, and a review on
the PR that already carries the round's marker is adopted (pending) or
recorded (sent) instead of written again. A failed stage or post keeps its
reason on the round. Failed publishing is not retried on its own; failed staging is repaired automatically. `lobstah reviews dismiss`
deletes any lobstah-marked pending review on the PR, including older rounds;
personal drafts and reviews already sent are never deleted.
Redraft keeps the pending review and unsent edits for the next staging pass.
Stale drafts and staging failures automatically start a replacement draft, with
persisted backoff between failed attempts. Repairs always require a send
click, including when the repo otherwise enables automatic posting. While
repair runs, Glass shows only a quiet Updating state without a new attention
badge. Muting, dismissing, closing, or explicitly cancelling stops the repair.

**Earlier threads.** A re-review job gets the identity's own unresolved
inline threads and judges each against the new head as `addressed`,
`partly`, or `not` (`"threads"` in `verdict.json`, each with a one-line
reason). When the draft finishes at the PR's current head, pick resolves each
addressed thread at once with GraphQL `resolveReviewThread`, without waiting
for the review to be published. Each thread is read again first and resolved
only if it is on this PR, the identity opened it, and it is still unresolved.
Threads opened by other reviewers or bots are never resolved, and a draft
whose head moved while it ran resolves nothing. A partly or not addressed
thread stays open; its short reply, if any, goes into the review body under
**Earlier threads**. The glass PR view lists **Resolved threads** for the
review, each with its reason and when it was resolved. A thread that fails to
resolve is listed there with the reason and stays open; the draft is
unaffected.

Reviews sharing an unambiguous branch stack use the PRs page's expandable
stack card, with the same stack icon and disclosure behavior. Its header shows
the title, starting and ending PR numbers, and the same repo and last-updated
line as the PRs page. The update time is the newest member review update. Click it, or press Enter
or Space, to show the PR cards in stack order. Actions stay on those PR cards.
Stacks keep their PR cards in both card and table views. In a stack review,
Previous and Next buttons, left/right arrow keys, and horizontal mobile swipes
move between PRs. Each move updates the URL; browser Back returns through prior PRs.
Standalone PRs keep their existing layout. “Needs your review” stays open.
“Waiting on response” holds submitted comments, change requests, and approvals
on open PRs; “Done” holds merged and closed PRs, newest first. Both sections
start collapsed with counts and remember this viewer’s disclosure choices.
A stack stays together in the section of its most urgent PR. Section counts
include only PRs that need your action, even when other stack members are
shown alongside them. Opening a draft does not remove it from that count.

**On wharf grounds.** A review item whose repo belongs to a grounds with a
wharf is that boat's to publish: before drafting, pick creates the round's
`review` document, with an id derived from the item and the round, so a
second boat that found the same round gets a 409, drafts nothing, and stages
nothing. The boat publishes every state change with the link that opens the
PR in the repo's review tool (no helm seat, and no wharf event, so no helm
wakes). The hosted glass has a Reviews tab whose cards open that link; its
one request is Dismiss, addressed to the publishing boat, which deletes the
pending draft with its own token and marks the request done or refused. The
wharf never calls GitHub.

Round states: `requested`, `drafting`, `drafted`, `stale`, `failed`,
`posted`, `returned`, `dismissed`, `withdrawn`. The Reviews tab is the inbox; it shows a count, and no review cards appear on deck or tend. Requests are silent. Only a completed draft (“Draft ready: #7 · request changes · 2 blocking”), an approve verdict needing the person, or an automatically published review notifies through `[hooks.notify]` and the pet. Notifications deep-link to the Reviews row; wharf notification delivery comes later. Generic review-job done notifications are suppressed to avoid duplicates. `lobstah reviews` lists open items; `--all` adds the rest.

## Merge loop

Opt-in, per repo, off by default. Merging is policy, not mechanics, so it ships
disabled and its config is explicit about who qualifies.

```toml
[pickup.github.merge]
enabled          = true
method           = "squash"
approvers        = ["alice"]        # the floor: always qualify, on every PR
assigneeApproves = true                # PR assignees also qualify…
restrictedLabels = ["risk:high"]       # …except on PRs carrying any of these labels
scope            = "own"               # only PRs authored by the configured identity
```

**Who qualifies is monotone by construction.** The qualifying set is
`approvers`, plus the PR's assignees when `assigneeApproves` is on and no
restricted label is present. A restricted label collapses the set to
`approvers` — labels revoke the assignee relaxation, they never grant, replace,
or subtract from the floor. Multiple restricted labels therefore compose
trivially (any one collapses), and no label combination can make a PR
unmergeable by everyone. If a label ever needs its own named approvers, that is
a future *additive* grant key, not a replacement — replacement is how a policy
locks itself out.

The loop's doctrine, in full:

- **Re-validate at the moment of merge, not at the poll tick.** State shifts
  between observation and action; the gate check runs against a fresh fetch
  immediately before the merge call. Any failure aborts and reports — never
  merge on stale data.
- **Trust the forge's merge-state rollup.** GitHub's `mergeStateStatus` already
  encodes required-check semantics — `BLOCKED` means a required check failed,
  `UNSTABLE` means only non-required checks failed and GitHub itself would
  allow the merge. Re-implementing check-pass logic client-side is how you
  drift from the forge's own rules.
- **Dedup by approval, not by PR.** A specific approval merges at most once.
  A push that changes the PR's own change invalidates it and the gate waits for
  a fresh one. The PR's own change is the `git patch-id --stable` of its diff
  from the merge base: a clean rebase or base merge that leaves it equal keeps
  the approval.
  When an approval no longer covers the head, pickup re-requests review from
  that approver once per push. A conflicting PR with a stale approval gets its
  rebase chore first, so review is asked for only once the PR is conflict-free.
- **Stacks merge into the default branch.** For ordinary branch stacks,
  pickup merges the bottom PR first. It then retargets the next PR to the
  default branch, merges that branch into the head with GitHub's
  `update-branch` API, and waits for current-head checks and approval.
  It never rebases or force-pushes this transition. A conflict or red check
  stops the stack and posts a `stack-stopped` notice.
- **GitHub-linked stacks use the asynchronous API.** Membership comes from
  GitHub's `stack` resource, not branch names. Once every open member passes
  the gate, pickup calls `PUT pulls/<top>/merge-async` and saves the request
  id. Later ticks poll the result; queued or pending does not mean merged.
  Missing, branching or out-of-scope members hold the stack.
  `method` remains per repo for both paths.
- **Transient stack failures retry.** Network errors, server errors, and
  409/422 merge conflicts get up to five attempts over about ten minutes.
  Each retry refreshes the PR and stack state before sending another request,
  because GitHub may have merged despite returning an error. Other client
  errors stop immediately. Retry deadlines survive pickup restarts.
- **`scope = "own"` is the safety default.** Pickup merges work it dispatched.
  Widening to human-authored PRs is a deliberate config change.

### Conflicts dispatch, cleanly-behind updates

A PR behind its base splits deterministically:

| Condition | Action |
|---|---|
| Behind, no conflict | Update the branch through the forge API, re-enter the gate next tick |
| Stack transition, conflict or red check | Stop and report; wait for a normal resolution push |
| Standalone PR, real conflict | Write a rebase chore, even when its approval is stale — resolve, push to the PR's branch, report `done` — then re-enter the gate, which re-requests stale review once per head |

Rebase chores go through the **chore lane** (`~/.lobstah/chores/`, defined in
the [design's queue contract](design.md#queue-contract)), never the primary queue. Same descriptor schema,
same daemon, same supervision — but their own directories and their own
concurrency budget, so machine-generated maintenance can't crowd the work
queue, and `lobstah ls` stays a list of things a human asked for.

Chores report to no tracker. The merge loop consumes the chore's status file
directly, holds its own PR-to-chore mapping, and bounds the attempt at one: a
failed rebase comments on the PR, applies the `needs-human` label, and stops.
A rebase chore reports `done` after its push, even on a reviewed PR; the gate
re-requests stale review once per head. Older chores parked on review are
treated as finished by the gate and finish their own wait when the PR merges
or closes. They hold no chore slot while parked. A reported push that leaves
the original head unchanged and still conflicting fails the one attempt,
whether the report was `done` or a legacy review pause.
A rebase chore's descriptor names its PR (`pr`): the runner pushes no branch
and opens no PR for it. The brief tells the worker to push to the PR's head
branch only and, on a non-fast-forward rejection, to fetch, rebase onto the
moved head, and push with `--force-with-lease` again, at most three times.
When it cannot push, the chore reports `failed` with the rejection text and
the moved head.
The doctrine stays whole — the deterministic program handles everything
mechanical, and the moment resolution requires judgment it becomes a
supervised dispatch. It just doesn't become *work*.

---

## Reconciliation loop

The daemon owns dead and wedged *processes*. It cannot own tracker drift — an
item that claims In Progress while nothing anywhere backs it is invisible to a
component that, by design, has no tracker knowledge. The classification rule
holds one layer up: absence of signal never means fine.

Every poll, diff both directions:

| Drift | Detection | Action |
|---|---|---|
| Orphaned item | In Progress, attributed to pickup, no live or completed UUID behind it | Comment, reset to the start state |
| Orphaned dispatch | UUID active for an item now closed, reassigned, or de-scoped | Cancel the dispatch, note it in evidence |
| Lost report | Dispatch `done`/`failed`, tracker never updated | Replay the report — the state file is the durable record, the tracker write is the retryable notification |

An orphan verdict requires a trustworthy mapping — see
[Pickup state](#pickup-state): a missing table entry is `unknown` and triggers
a rebuild, never a reset.

Linear reconciliation includes assigned/delegated issues in the claimed state
and terminal (`completed`/`canceled`) states, following every results page.
A failure report leaves an already closed Linear issue closed.

After an issue dispatch finalizes as `failed` and its tracker report succeeds,
pickup releases its key for another claim when the tracker offers it in the
start state. The ledger retains the last UUID and an attempt count across
restarts: one initial attempt plus `[limits].maxRestartAttempts` retries
(default two). Legacy entries count as one attempt. At the cap, the issue stays
in the start state for human attention; polling does not claim it again.
Successful dispatches and review-round keys remain deduplicated. A `done`
report alone is not a failure verdict, regardless of commit count.

**Residual, by honesty:** same-machine reconciliation cannot detect
whole-machine death — the reconciler dies with the laptop. The stale
`executor.json` heartbeat covers that case, but only for a remote reader — a
second machine's pickup, or a remote dispatcher. This is parity with the
cron-script fleets it replaces, whose watchers also died with their host.

---

## Merge view

The merge loop is already fetching the forge's view of every candidate PR each
tick — so it persists what it saw (`pickup/merge-view.json`): per open PR the
head sha, mergeable state, and gate verdict (`waiting-approval`, `stale-approval`,
`behind-updated`, `conflict-chore:<uuid>`, `rebase-failed`, `blocked`,
`draft`), and per PR that *left* the open set, its disposition — one extra
lookup answers whether it merged or closed, so "merged in the last 24h" is
complete even when a human pressed the button.

This is what lets a status view report PR state without its own forge calls:
`lobstah man tend` and any dashboard read the file, at most one poll interval
stale. Observational, not load-bearing — deleting it loses nothing but
history. It exists only where the merge loop runs (merge enabled).

---

## Pickup state

Pickup's own state — the tracker-item-to-UUID mapping the loops correlate
through, the merge loop's PR-to-chore table, per-source poll cursors — lives
under `~/.lobstah/pickup/`, written with the same atomic-rename discipline as
everything else on disk.

The mapping is load-bearing for all three loops, so it gets durability by
design rather than by trust:

- **Reconstructible.** Every report comment pickup writes to a tracker embeds
  the dispatch UUID. A lost table rebuilds from the tracker trail plus
  `state/` — the durable-record, retryable-notification rule applied to
  pickup's own memory.
- **Missing is `unknown`, never orphaned.** Reconciliation must not reset an
  In Progress item because the table lacks an entry for it. A missing mapping
  triggers a rebuild, and only a rebuilt table may declare an orphan. Losing a
  file must never cancel live work.
- **Shared, so owned.** Every source writes into one table. A loop that walks
  it acts only on the keys its source `owns()` — a Linear key handed to the
  GitHub source, or the reverse, is not an item that source can read. And no
  single entry may fail the walk: each is isolated, the rest still report, and
  the loop rejects afterwards so the cycle logs it. Dispatch, report, and
  reconcile are guarded separately, so a report that cannot land never takes
  reconciliation down with it.

---

## What pickup replaces

The typical hand-rolled fleet is a pile of cron/launchd scripts. One polls
the tracker and dispatches a headless agent. One watches PRs for review
feedback. One merges approved PRs. One hunts for issues marked in-progress
that nothing is working on. Each dispatch also re-arms its own cron check.
Pickup's three loops and the daemon absorb that whole layer:

| Fleet-script job | Fate |
|---|---|
| Poll tracker, dispatch assigned issues | Dispatch loop, issue rule |
| Watch PRs for review feedback | Dispatch loop, feedback rule |
| Per-dispatch outcome checks and cron re-arms | Daemon supervision + `report` |
| Merge approved PRs | Merge loop |
| Detect in-progress issues nothing backs | Dead/wedged half → daemon; tracker-drift half → reconciliation loop |
| Triage, escalation policy, answering humans | Not pickup's. Judgment stays agent-side |

---

## Non-goals

- No webhooks, no inbound listener, no tunnel — ever. Inbound networking is the
  category's tax; not paying it is the point.
- No LLM in any loop. The moment a loop needs judgment, it dispatches.
- No triage. Pickup acts on items already assigned and staged; deciding what
  deserves an agent is upstream of it.
- No cross-tracker abstraction leakage into core. Sources normalize at the
  pickup boundary; the queue contract stays tracker-free.
