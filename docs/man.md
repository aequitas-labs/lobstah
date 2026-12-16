# The lobstah man: a single-liaison session on lobstah

The pattern: you talk to **one** interactive agent — the lobstah man — and it
runs the fleet: dispatching work, supervising, escalating only real decisions.
Lobstah supplies the machinery for doing that locally without the liaison
burning tokens on supervision.

## The shape

```
you ⇄ liaison (interactive Claude Code / Codex session)
            │  lobstah dispatch / status / send / cancel   (CLI, TOON output)
            ▼
     lobstah daemon ── worktree-isolated dispatches, supervised for free
```

The liaison never watches the workers — the daemon does that with no model in
the loop. The liaison reads `lobstah status` when you ask, which is the
token-efficiency point: supervision is a filesystem read, not a conversation.
Headless runners preserve new-chain committed work on `origin` as HEAD moves
while the worker opens or adopts a PR and reports its URL. After the worker
stops, the runner allows up to 30 seconds after the last push for that report.
If no PR was reported, it checks every pushed branch for an open PR before
opening a fallback draft titled `lobstah <short id>` when `gh` is available.
A later report with the real PR closes the placeholder and moves its watch.
On a nonterminal stop, runners checkpoint eligible worktree files and push once more. A follow-up
whose chain already has a PR, and a dispatch that names a PR with `--pr`,
keeps that PR and its watch. It does not push or open a second PR
automatically; its worker pushes to the existing PR's head branch. The final status note names the saved branch, commit, and PR, so the
lobstah man can send a continuation without losing work.

**The helm is harness-agnostic: drive the fleet from whichever session you
prefer.** The contract is the CLI, not the harness — a Claude Code session,
a Codex session (hooks since v0.114), or anything with a terminal via the
foreground loop (`man wait` for the lobstah man, `soak --wait` for workers)
holds the same seat with the same verbs. Workers are equally mixed:
dispatches pick their harness per item (`--harness claude|codex`), so a
Codex helm can run Claude workers and the reverse. Sign-on records which
harness took the helm, and `swap` moves an in-flight dispatch across
harnesses mid-stream — the worktree, not the conversation, is the durable
layer.

## Set it up

1. Install lobstah, configure your repos, start the daemon
   ([README](../README.md#install)). To upgrade: `npm i -g lobstah`,
   `lobstah daemon restart`, `lobstah glass restart`, then the plugin update
   ([README](../README.md#upgrade)).
2. Start an interactive session anywhere and paste this into the project's
   agent instructions (`AGENTS.md` / `CLAUDE.md`), or just say it:

```markdown
You are my liaison for delegated coding work. For any task that should run in
the background, dispatch it with the `lobstah` CLI instead of doing it inline:

- `lobstah dispatch --repo <key> --brief-text "<full brief>"` — returns an id.
  Write briefs that stand alone; the worker has no other context. When the
  work belongs on an open PR, add `--pr <url|number>`: the worker pushes to
  that PR's branch and no new PR is opened. A brief that only mentions the PR
  is not enough (dispatch warns).
- `lobstah status [<id>]`, `lobstah ls` — check progress when I ask, not on a loop.
- `lobstah send <id> "<instruction>"` — steer a live dispatch, add to a queued
  dispatch's inbox, or wake a finished chain as a follow-up. Sending to any
  member of a finished chain follows up its newest member. To choose a new
  worker, harness, or model, use `lobstah dispatch --follow-up <id> --repo
  <key> --brief-text "<instruction>" --for <name> --harness <kind> --model <m>`.
- `lobstah cancel <id>` — stop one.
- A dispatch reporting `needs-decision` or `blocked`: when the brief or your
  context gives the answer, `lobstah send` it and tell me what you decided;
  when the choice is mine, frame it with `lobstah man ask <id>` for me to answer.
- `done` means brief fulfilled with a branch + commits; report the evidence
  (`~/.lobstah/state/<id>.evidence`) and never merge anything yourself.
```

That's the whole integration — the CLI is self-documenting (`lobstah help`)
and its TOON output is built to be read by agents.

## Daily goals

`lobstah goals` shows today's goals; `lobstah goals set "<line>" [...]`
replaces them, and `lobstah goals YYYY-MM-DD` reads a past day. Use
`lobstah goals add "<text>"` to append a goal at any time and
`lobstah goals rm <n>` to remove the numbered line shown by `lobstah goals`.
`lobstah goals done <n>` checks one off without removing it; `goals undo <n>`
unchecks it. Completion is stored as Markdown `- [x]` / `- [ ]` in the same
daily file and is retained in recap data. Old unmarked lines are not done.
These edit today's file without repeating the first-chat card. Use
`--grounds <name>` to choose grounds and `--session <id>` to identify the helm
for writes. Files are editable Markdown at
`~/.lobstah/goals/<grounds>/YYYY-MM-DD.md` (implicit `home` uses the permanent
`fleet` storage name). Each day starts at 04:00 in the system timezone;
`[helm].timezone` can choose an IANA timezone instead.

The first user prompt of a new day adds a non-blocking reminder to the helm:
handle that message, then put yesterday's recap and a draft of today's goals
on one card. A turn the harness injects when a background task finishes (a
`<task-notification>`, such as a quiet `man wait` ending) is not a user
prompt: it neither gets the reminder nor uses it up. Existing goals, a `Goals for YYYY-MM-DD` card, or an already
delivered reminder suppress another ask. The helm saves the answered goals
with `goals set`; the first reminder leaves a comment in that same daily file.
The helm uses them to order work and choose the next quiet step.

`lobstah goals recap-data [YYYY-MM-DD]` prints retained dispatch results, PR
open/merge times, answered cards and closed todos when their
optional store exists. Its default is yesterday. First observation is not
the forge's PR creation time (older records may have only that fallback);
missing/expired records are not reconstructed.
The helm matches those facts to the goals (done, moved, stuck, plus also done),
then saves the Markdown with `lobstah goals recap YYYY-MM-DD --file <md>`.
Today's lines are pinned above `man tend` and the glass; recaps stay in the
daily files. Goals are local files, not wharf-synced state.

## Taking over a worker

Every dispatch **is** a real harness session, running under the same CLI you
use by hand. So the crew is inspectable with tools you already have:

- `lobstah attach <id>` — opens the worker's own session, in its worktree:
  `claude --resume <sessionId>` or `codex resume <threadId>` under the hood.
  Full conversation context survives — ask it "what did you do?", redirect it,
  or keep working in the worktree yourself.
- `lobstah logs <id> --follow` — the normalized event stream, live.
- Session pickers in the harness's own tooling (`claude --resume` with no id,
  the Claude/Codex desktop apps' session lists) show dispatch sessions too —
  they're stored where the harness always stores them.

A follow-up (`lobstah dispatch --follow-up <id>`) resumes the origin's
conversation and, by default, its worktree too: it runs in the checkout of
the newest dispatch in its chain, on the branch and HEAD where that dispatch
stopped, without a second dependency install. It allocates a fresh worktree
instead when that checkout has uncommitted changes, is gone, or another
dispatch runs in it; its first status note says which (`reusing worktree of
<origin>` or `fresh worktree (<reason>)`). `lobstah catch` prints the
`worktree` a dispatch ran in, and `worktreeOf` when it reused one.
`[limits].reuseWorktree = false` turns reuse off. Normally, use
`lobstah send <id> "<instruction>"` for a continuation: it delivers to the
live or queued member of the chain, or creates a follow-up of the newest
finished member. If that member was last claimed by a trap still signed on,
the follow-up returns to that trap unless `--for` overrides it. Otherwise it
is unaddressed for a headless worker.

A send to a dispatch expects a reply. The worker's next note after the send
wakes `man wait`: a `working` or `paused` note arrives once as a `reply` event
with the note and the sent instruction's first line, and any other verb wakes
as itself. `--no-reply` sends without expecting a reply. An answer routed to
another member of the chain also settles the addressed dispatch’s question.

Cancel finalizes a trap-owned dispatch immediately when its claimant is no
longer signed on or has moved to another dispatch. The failed status records
the cancellation and the worktree is kept.

Attach refuses while a dispatch is `working` (two writers, one session);
follow the logs or `send` instead, or cancel and then attach.

`lobstah swap <id> [--harness codex] [--model ...]` hands an in-flight
dispatch to a fresh session: same worktree, same brief, plus an auto-generated
progress note with the commits so far and any uncommitted changes.
Conversations do not cross harnesses. The worktree is the durable layer, so
the handoff carries everything that matters. Use swap to move work between
subscriptions, escape a rate limit, or re-roll a session that went sideways.

## Tending the string

`lobstah man tend` is the whole-fleet pass — the lobstah man working every trap
in one sweep. It prints a verdict and the story of each piece of work, from a
pure disk read: no forge calls, no tokens.

The verdict distinguishes states that look identical from the outside:

| Verdict | Meaning |
| --- | --- |
| `daemon-down` | No fresh heartbeat — nothing is being supervised. |
| `stalled` | Work queued, capacity free, daemon alive, nothing claiming — actually broken. |
| `needs-attention` | An unanswered `needs-decision`/`blocked` is standing, with its age. |
| `working` | Dispatches active or queued, nothing waiting on a human. A free-space hold counts here, not as `stalled`. |
| `idle` | Everything drained; the quiet is real. |

Below the verdict: counts (queued, active, chores, done/failed last 24h), the
unanswered questions with how long they have waited, and one row per work
item — tracker key, its dispatch chain (original → swaps → review follow-ups),
its PR, the PR's merge-gate status, and any external source the chain is
watching (a ume review session, a CI run). Watches join the same way the
merge view does — from disk. A man-owned watch with unconsumed events counts
as `needs-attention` with its age; a dispatch-owned one annotates its story
(the wake is machinery's job, not the human's). Gate status comes from the [merge
view](pickup.md#merge-view) pickup persists each tick, so PR state is at most
one poll interval stale without tend making a single network call. `--json`
emits the full report for dashboards and scripts to render.

The work table's `activity` column shows what each live dispatch is doing
now, with its age: `Edit src/a.ts (12s ago)`. It comes from the runner's
event stream (headless) or the post-tool hook (a trap), never from the
worker's reports, so it stays current when the worker forgets to report.
Past `[limits].wedgeThresholdSecs` it reads `stale: … (14m ago)`. A long
silence is shown, not escalated: it raises no attention and no notice. The
worker's verb and note stay the primary line. `lobstah status <id>` prints
the same line as `activity:`, and `lobstah ls` has an `activity` column. See
[Activity](vocabulary.md#activity).

A worker that waits on something outside lobstah (a ume review, a
deploy) reports `paused "<note>" --waiting-on review --link <url>`
before it waits. A trap never parks on its own PR's CI or review: once the
PR is up it reports `done --pr <url>`, which frees it, and the PR's watch
starts the next round on review feedback, a failing check or a merge. A
trap's `paused --waiting-on pr|review` about its own PR is recorded as
`done --pr`. Tend, `status`, `ls`, and the glass then show
`paused: waiting on review` with the link and the time waited. It is a
state, not a question: nothing to answer, no attention, no pet. A review of
a document in its own tool (a link that isn't a PR) doesn't even wake the
helm: that tool shows it to the person and wakes the worker. A paused
headless worker is never counted as wedged and its wall clock stops.

A paused headless dispatch is **parked**. When the worker's turn ends on
`paused`, the runner ends the session, stops what the harness started,
and exits. The dispatch stays active and keeps its worktree lock, but it
holds no `maxConcurrent` slot and runs no process. It wakes into the same
session when an operator message reaches its inbox (`lobstah send <id>`)
or when its `--until` time passes, as soon as a slot is free; a waking
dispatch takes the slot before queued work. The first prompt of the woken
session says why it woke and carries the messages. A parked dispatch
counts in the status output, without a slot:

```
$ lobstah man tend
active: headless: 1 of 2; traps: 0; parked: 1 (no slot)
parked (no slot)[1]{id,waitingOn,for,link,note}:
  6a1f0c2e,review,80m,https://github.com/o/r/pull/7,waiting for approval
$ lobstah daemon status
slots: 1 of 2 work in use, 1 free
parked: 1
parkedOn: 6a1f0c2e waiting on review for 80m https://github.com/o/r/pull/7
```

`lobstah doctor`'s `daemon` row ends in `parked: 1, no slot (…)`, and the
glass header shows `parked: 1 (no slot)`. A worker that reported `done` or
`failed` holds no slot: its runner exits within `[limits].exitGraceSecs`,
and a restart of the daemon does not wait for it (see [status
verbs](vocabulary.md#status-verbs)). A parked dispatch has no runner, so a
restart does not wait for it either. A paused trap is kept out of the ghost
sweep until `--until` or `[soak].pausedTtlSecs` (24 hours). See [Waiting
on](vocabulary.md#waiting-on).

**A PR's end finishes the waits on it.** When the PR a dispatch waits on
with `paused --waiting-on pr` or `--waiting-on review` merges, the daemon
finishes that dispatch `done` with the note `the PR merged: <url>`. When
the PR closes without merge, it finishes it `failed` with `the PR closed
without merge: <url>`. The PR waited on is the `--link` when it names a
GitHub PR that is not one of the dispatch's own. Otherwise the dispatch
waits on all of its own PRs (its evidence, which `lobstah catch` shows),
else its chain's PR, else the PRs of the `pr:` watches it owns. A
dispatch with several PRs finishes only when every one of them has merged
or closed: `done` when at least one merged (`the PRs merged: <urls>`, or
`the PRs ended — merged: <urls>; closed without merge: <urls>`), `failed`
when all closed without merge. Every paused dispatch waiting on those PRs
is finished, in the whole chain. The daemon does this after it observes PR watches and before its
cull pass, so `[limits].releaseOnMerge` releases the chain's worktrees in
the same pass. `report paused --waiting-on pr|review` registers the watch
of the dispatch's own PR when it has none. The daemon also reads, at
`[pickup].pollSecs`, each waited-on PR that no live dispatch-owned watch
observes (a linked PR with no watch, or a helm-owned watch), so its merge
or close is seen without `lobstah pick`. When lobstah knows no PR for the
wait, the report prints a `warning` and a merge will not finish the
dispatch: report again with `--link <PR url>`.

### PR state after done

A dispatch reports its PR with `report <id> <verb> --pr <url>`, which
registers a `pr:` watch for the chain so the PR stays observed (see the
PR preset in [vocabulary.md](vocabulary.md#the-pr-preset); `--no-watch`
opts out). A trap's PR is tracked from its first push.

A dispatch can own several PRs. `--pr` is repeatable: each PR is recorded
and gets its own `pr:` watch. The first is the dispatch's `prUrl`; all of
them are its `prUrls`. When a reported PR is part of a stack, the other PRs
of the stack are recorded too:

- a gh stack: the `gh-stack` state in the dispatch's checkout (from
  `gh stack init` or `gh stack submit`) lists a stack that holds the PR;
- pushed branches: every branch recorded for the dispatch is checked for a
  PR, including separate PRs outside the stack;
- observed stacks: the normal PR watch discovers both directions of an
  owned branch chain and adds each member to the dispatch's evidence and
  watches at the same cadence, without a second polling loop.

Stack positions are saved with the evidence, so retargeting after a squash
does not erase their order. Tracker reports and live status comments list
every PR with its position, and update when new PRs are found even if the
dispatch's status verb has not changed.

The report prints `prs` with every PR it recorded. `lobstah catch` and
`lobstah status <id>` list each PR (`prs`), `man tend` lists each with its
state in the story's `pr` column, and the glass lists each in stack order with its state. Each
PR has its own record, so `pr:*` attention and the merged/closed notice are
per PR. `[limits].releaseOnMerge` keeps the worktree while another PR of
the dispatch is open. What you get depends on what runs:

- **Only the helm park or `man wait`** (no service): PR state badges in
  `man tend`, `lobstah catch`, and the glass (`merged`, `draft`, `review`,
  `checks 1/2 failed`, `conflicts`, `behind`, `green`), and a `pr-merged` / `pr-closed` notice
  when the PR lands. The inline poller observes at `[pickup].pollSecs`
  (default 45 s), one `gh pr view` per PR per cycle, and forks nothing.
- **With `lobstah pick`** (watch-only mode needs no tracker; `lobstah pick
  install` runs it as a service for a steady cadence): all of the above,
  plus CI-fix continuations — a failing check forks the chain with a brief
  naming the PR, the check, its details URL, and the head sha — and
  review-decision continuations for repos `[pickup.github]` doesn't cover.

`gh` must be on PATH and authenticated; if it isn't, the done report still
succeeds and the watch's check records `lastError`.

Which commands register a watch. Only these write points register one:

- `lobstah report <id> <verb> --pr <url> [--pr <url> ...]` registers the
  watch for each PR the worker opened, and for the other PRs of a stack
  that holds one of them. Any verb but `failed` does this. A PR already
  watched is not registered again.
- `lobstah report <id> paused --waiting-on pr|review` registers the watch
  for the dispatch's own PR. A `--link` to another PR registers nothing; the
  daemon reads that PR while the dispatch waits on it. Once the dispatch
  reports anything else or ends, nothing reads that PR, so its last state
  stops standing as attention. `lobstah watch rm <pr key>` on a PR with no
  watch removes its record when nothing waits on it.
- `lobstah soak beat` registers the watch for a trap's PR from its first
  push. At most once a minute, it reads the trap's branch. When the branch
  is not trunk, has an upstream, and its head commit is newer than the
  dispatch's claim, it asks `gh pr view <branch>` for the PR. A trap that
  takes new work on the branch of its last dispatch does not give that PR
  to the new dispatch until the new dispatch commits. It records a new PR in
  the dispatch's evidence, where `lobstah catch` and `lobstah status <id>`
  show it.
- `lobstah watch add <key>` registers the watch you name.
- `lobstah watch backfill --apply` registers watches for PRs in old dispatch
  history, and fetches the title of each PR record that has none (one
  `gh pr view --json title` per record). Without `--apply` it only lists
  them. Nothing runs it for you.

Read commands never register a watch: `catch`, `man tend`, `status`, `ls`,
`prs`, `attention`, and the glass. They read PR records and watches that
already exist. Use `watch check-pr <key>` to force one PR-watch refresh.

The first check of a new watch is a baseline:

- An open PR: the first observation records its checks and merge state, but
  starts no repair. Later observations may start a bounded repair on a PR
  lobstah owns.
- A merged or closed PR: the check records `MERGED` or `CLOSED` in the PR
  record and retires the watch. It forks nothing and raises no attention. A
  `pr-merged` / `pr-closed` notice is posted once only when the PR ended in
  the last 24 hours.

One watch cycle forks at most `[watch].maxForksPerCycle` continuations
(default 3). Generic watches over the cap are held and listed as `held` in
`man tend` and `lobstah watch`. PR repairs wait for the next cycle.
`lobstah watch release <key>` (or `--all`) releases held watches.

For a dispatch-owned PR, the watch repairs conflicts, failed current checks,
and requested review changes. It follows up the newest dispatch in the PR's
chain. A conflict brief names the PR's base branch, including a stacked
base. A check brief names each failed check and its details URL. The watch
records each attempt and stops at `[watch].maxRepairsPerPr` per head SHA.
After a feedback push, an older changes-requested review waits on its reviewer
without spending a repair attempt. A new review or unresolved reviewer comment
after the head commit starts another repair. Feedback rounds re-request the
reviewers whose requested changes the push addressed, unless a request is already open.
Each failing check gets at most one repair round per PR and head SHA; the
PR record's `repair.checks` lists the checks that had their round. The
same rule holds for CI-fix continuations from `lobstah pick`.

**Human gates.** A check that fails until a person approves the change is
a human gate. It gets no repair round and no CI-fix continuation on that
PR. Two sources name gates: `[repos.<key>].humanGateChecks` in the config,
and a worker's `lobstah report <id> <verb> --human-gate "<check>"` (once
per check). The report records the gate in the worker's evidence
(`humanGates`) and on the PR record (`humanGates`). A check brief lists
the failing gates and tells the worker to name a gate it finds. A PR whose
only failing checks are human gates shows `repair.status: waiting` with
`heldBy: human-gate`.
It does not repair a PR with a person's newer commits or uncertain commit
ownership, a terminal PR, or a PR whose chain already has queued or active
work. `[watch].autoRepair`, `conflicts`, and `checks` control this behavior.

Daemon repairs run in the `chore` lane and use `[limits].choreConcurrent`.
A repair for a trap-built PR is addressed to its owning live trap. If the
trap is busy, the chore waits for up to `[watch].repairTrapWaitSecs`
(default 600). It then runs headless in its own checkout of the PR branch.
A repair for a headless-built PR runs headless and reuses its origin
worktree when that checkout is clean and free. A headless chore never uses
a trap's worktree. Only daemon-created repair chores have this bounded
addressed fallback. Work addressed by a person stays addressed until the
person releases or redirects it. `man tend`, `daemon status`, `doctor`,
and the glass show the repair's PR, chore lane, worker, and trap wait.

**A repair waits** while any of these is true:

- A live worker holds the PR's head branch. A live worker is an active
  headless dispatch, or a trap with an open catch. It holds a branch when
  its worktree has the branch checked out, when its current branch tracks
  the branch on the remote, or when it pushed the branch during its current
  dispatch. It holds a PR when its evidence names the PR or its chain owns
  the PR.
- A live worker holds the head branch of an open PR below this PR in the
  same stack. The stack is the one the glass shows: a PR's parent is the
  PR whose head branch is its base branch.
- The PR's head, its base branch's head, or its failing checks changed less
  than `[watch].repairSettleSecs` ago (default 600).
- For a conflict repair: the PR was approved less than
  `[watch].repairSettleSecs` ago.
- For a checks repair: a fresh read of the latest run of each failing check
  shows that run in progress or passed.
- The PR's watch is held. `lobstah cancel` on a repair dispatch holds its
  PR's watch. `lobstah watch hold <key> [--for <id>]`
  holds one PR's watch; with `--for`, the hold ends when that dispatch
  ends. `lobstah watch release <key>` ends any hold.
- A repair of a PR below this one in the same stack is queued or running
  (`heldBy: stack`): that repair also updates this PR.

A waiting repair is recorded on the PR record as `repair.status: waiting`,
with `heldBy` (`wt:<trap>`, `dispatch:<id8>`, `helm`, `hold`, `settle`, `stack`,
`checks`, `human-gate`, `reviewer`, or `repaired`) and `reason`. `repaired` means each
failing check already had its round at this head; a new commit ends it.
Unlike the other waits, `repaired` also raises `pr:checks` attention with
its reason: the round did not fix the check. A wait is not an attempt: it does not count against
`[watch].maxRepairsPerPr`. It raises no attention item. `man tend` lists it
in the `repairs waiting` table, the PR badge ends in `repair waits: <heldBy>`,
the glass PR modal shows the reason, and `lobstah doctor` lists it. A `reviewer`
wait shows `waiting on <reviewer>` in the PR badge. When the wait ends, the normal rules apply again.

**Repairs stop** on a PR after `[watch].maxRepairsWithoutProgress`
(default 2) repairs in a row that each ended `done` while the PR stayed at
the head the repair pushed and did not merge. lobstah then queues no repair
for that PR, marks its repair `gave-up`, raises `pr:conflict` (or
`pr:checks`, `pr:review`) attention that names the cap, and posts one
`repair-stopped` notice. A PR comment alerts its requested reviewers, or its owner when no reviewer is requested, with the release command and the option to address it by hand. Failed comments retry on the next repair pass. The count resets on a new submitted request for changes or a new inline reviewer comment, when the PR merges or closes,
when a push that is not the repair's moves the head, and on
`lobstah watch release <key>`, which prints `repairsResumed` with the PRs it
resumed. Release also reports `repairsHeld` when a live or queued dispatch already holds the PR or branch. Automatic repairs wait for that dispatch to finish.

**A repair pushes** to its PR's head branch, and so does a rebase chore
from pickup's merge loop. The descriptor of each names its PR (`pr`), so
the runner pushes no branch and opens no PR for it. The brief gives the
worker the push rule: push only to the PR's head branch. A conflict
repair of a **standalone** PR (its base is the repo's `trunk`) merges the
base into the PR branch with a merge commit and pushes normally; on a
non-fast-forward rejection it fetches the moved head, merges it, and
pushes again, never with force. A conflict repair of a **stacked** PR (its
base is another PR's branch) rebases onto that base and pushes with
`--force-with-lease`; on a rejection it rebases onto the moved head again
and pushes with a lease on the head just fetched. A checks or review
repair follows the rebase rule on a rejection. Each retries at most three
times.

**A repair updates the PRs stacked on it.** When open PRs are stacked on
the repaired PR (lobstah's PR records show PRs whose base is its head
branch, and theirs), the brief names each one, in order, and the push rule
allows their branches. After pushing the repaired PR, the worker brings
each one up to date with its base:

- After a merge-based repair (a standalone PR, or any checks or review
  repair), it merges the updated base into each one and pushes normally,
  never with force.
- After a rebase-based repair (a conflict repair of a stacked PR), it
  rebases each one onto its updated base and pushes with
  `--force-with-lease`, with the same retries.

An update that conflicts is aborted and left as it was, with the PRs above
it. lobstah repairs that PR as its own conflict repair, under the same
rules (`repairSettleSecs`, the attempt limit, and the no-progress breaker).
The list stops below a PR that a live worker holds. A push hook that fails with a real test or
type error is not retried: the worker fixes the error and pushes again.
For code already on main, the repair keeps main's version and only this
PR's own changes. It does not change behavior. If a conflict resolution
would change behavior, the worker reports `needs-decision`.
When the worker cannot push, it reports
`failed "push rejected: <rejection text>; moved head <sha>"` and leaves the
PR as it was. That report marks the PR's repair `blocked` at the moved head
(no new repair starts on that head, nor on the head the repair started
from) and posts a `push-failed` notice. A repair never opens a branch or a
PR.

Lobstah records pushes it sees in the dispatch's evidence (`pushes`): the
runner's own pushes, a headless worker's `git push` commands, and a trap's
`git push` commands (from its post-tool beat). It does not read GitHub to
guess who pushed. A worker that is about to push to other PRs can hold them
first with `lobstah watch hold <key> --for <its dispatch id>`.

Watching a PR nobody dispatched — `lobstah watch add pr:<owner>/<repo>#<n>`
with no `--for` — is how a helm follows a human's PR, or one whose
dispatch chain was culled. Every observation lands in a PR record keyed by
the PR, so it shows in the glass PRs tab and stacks and in tend's `pr:*`
attention kinds exactly like a dispatched PR (its dispatch chain column is
empty). Each PR card, PRs tab row, and PR modal header shows the PR's title
after its number; a stack line shows numbers only, with each title on hover.
`lobstah prs` prints the title, cut to 60 characters. Every check reads the
title again, so a rename on GitHub shows on the next check and is never
attention. It stays quiet while it's fine: only a failing check or a changes
request surfaces as a watch event; a merge or close arrives as a notice.

Each poll applies the full watched PR snapshot before announcing stack readiness.
Ready stacks list only open PRs. If the whole stack merged between polls, one
`stack-merged` notice replaces the individual merge notices, and its ready card
and tend line clear. Readiness waits while a member's snapshot is unavailable.

**PR order.** Every PR list uses one order: the glass PRs tab, the On deck
PR stacks, `lobstah prs`, and the `stack #…` lines and the `work` table of
`man tend`. Open stacks come first, then finished ones. Within each group, the
stack whose newest PR was first seen last is on top. Within a stack, PRs are
in stack position. A PR sorts by its record's `firstSeenAt`, then by number.
A new observation does not change the order. The order changes when a PR
opens, merges, closes, or changes its base so that it joins or leaves a
stack. When two PRs share a head branch, the parent is the one first seen
last. The attention list is in standing order: the time each condition
started. `observedAt` is shown as the time of the last check.

**Merge when green.** Record a chat instruction or a decision answer on the PR:

```sh
lobstah pr merge-when-green owner/repo#12 --by chat
lobstah pr merge-when-green owner/repo#12 --by decision:deploy --method merge --note "After staging and production" --hold "Run DB steps"
lobstah pr merge-when-green owner/repo#12 --release-hold
lobstah pr merge-when-green --clear owner/repo#12
```

Running it again on a PR that already has merge when green changes only what
its flags change. It re-reads the PR's checks from GitHub at once and prints
what the merge waits on now.

On branches that require a merge queue, lobstah enqueues the PR and shows
`In merge queue` in tend and the glass. A failed or removed queue entry stops
the merge request; check the PR and request a merge again. Remove a queued PR
on GitHub to cancel it. Stack requests enqueue the bottom PR first and wait
for its merge before moving to the next PR. Repositories without a merge
queue keep their existing merge behavior. GitHub chooses the queue’s merge
method, which overrides lobstah’s configured method.

The CLI reads the repository's allowed methods with `gh repo view`. The
method defaults to the repo's configured `mergeMethod` (merge commits for
lobstah), then pickup's method, then squash. An explicit CLI authorization
can name any open PR. The glass's Merge when green button accepts your own
PRs and PRs opened by a dispatch.

Each pass reads the PR's current head from GitHub, with its checks, which of
them GitHub marks required, its reviews and its unresolved threads, and acts
only on that read. Results stored for an older head don't count, and a check
that passed on a re-run counts as passed. A repair that stopped holds the
merge only while what it was repairing is still there. A merge pins the head that passed. When GitHub only takes the merge
asynchronously, the PR shows Merging until GitHub confirms it.

When each PR's base is the branch of the PR below it, Merge when green on a PR
covers it and the PRs below it, never the ones above. Once every one of them is
green at its current head, lobstah merges them into the default branch one at
a time, bottom first. Before merging the next PR it moves that PR's base to the
default branch. If a merge or a base change fails, the stack merge stops at
that PR and says which one and why. Set Merge when green again to restart it.
The recorded authorization, including a `decision:<key>`, stays on the PR you
asked about.

`man tend`, PR cards, PR details, and matching Reviews rows show who gave
permission, when, the note, any hold, and the current status. Cancel merge
withdraws permission. A hold is a non-CI precondition; checks passing does
not release it.

A decision card asked with `--pr <pr-key>` closes when merge when green is set
on that PR while the card is open. This happens from the PR card (including
the one shown inside the decision card) or GitHub auto-merge seen by the PR
watch. `lobstah pr merge-when-green` never answers a card: its authorization
is the `--by` you give it. lobstah answers the card with its
"Merge when green" option when it has one, and says where, by whom and when
it was set, for example "Merge when green, set from GitHub auto-merge by
@dana at 2026-11-20T18:31:00Z." The answer wakes the helm like any other
answer. For a stack, this applies to the PR named in `--pr`.

Each PR-watch tick, the daemon merges a green, clean PR with no hold and no
open PR below it. GitHub's merge endpoint checks the recorded head SHA and
branch protection. The daemon never force-merges, bypasses protection, or
enables GitHub auto-merge. It records the merge SHA and tells the helm.
After the bottom PR merges, the daemon retargets the next PR to its base
and waits for fresh checks before continuing with that PR's authorization.

Failing checks and conflicts notify the helm and keep the merge waiting.
Existing PR repair can work those failures back to green. A refused merge
notifies the helm and can be tried again on the next tick. Drafts, unknown
checks, and running checks wait. A merged PR retains its authorization and
merge SHA; a PR closed without merging drops the request.

**Merge stack when green.** A stack card of several PRs, all yours or a
dispatch's, has Merge stack when green. Hovering names the merge (`Merges
#41, #42 and #43 into main in order, as a merge commit, once all are
green`). One tap stores one request for the whole stack on its bottom PR's
record, and the button then reads Cancel merge. The boat refuses a lone PR
and a stack with someone else's PR in it. Each PR-watch tick, the daemon
takes each stack request in turn:

- It waits until every open PR in the stack is green. A red check or a
  conflict on a PR no dispatch opened gets one repair dispatch per head, as a
  single PR's merge does.
- A plain branch stack is linked on GitHub first, with the REST call `gh stack
  submit` makes (`POST repos/<owner>/<repo>/stacks` with the PR numbers). No
  branch is checked out, rebased or pushed. A stack GitHub already links
  skips this.
- Then one `PUT repos/<owner>/<repo>/pulls/<top>/merge-async` asks GitHub
  to merge the top PR and everything under it, in order, the repo's way, on
  the head that was checked. `gh pr merge` refuses a PR in a linked stack.
- Once GitHub has taken it, the card reads Merging and it can't be cancelled.
  The request clears when every PR has merged. A refused merge, a stack
  GitHub won't link, or a PR closed unmerged gives the helm one
  `stack-stopped` notice and clears the request.

An observed PR joins tend's attention list by kind. `pr:ready` needs a
mergeable, non-draft PR with no failed, pending, or unknown current checks.
`pr:conflict` and `pr:checks` appear for an owned PR only when repair is off,
blocked, or exhausted; their notes say why. Requested review changes on an
owned PR follow the same repair rule. Unresolved review questions remain
`pr:review` attention. Drafts are not attention by default; users can add
`pr:draft` to `attentionKinds`. The glass and desktop pet use the same list.
See the [attention contract](vocabulary.md#attention-contract). A PR is
something to look at, not a stall: it never flips the verdict to
`needs-attention` and stays out of the digest.

A question is held while a helm is signed on for its grounds and has not
ended a turn since the question was filed. A held question is in `man tend`,
`man wait`, the park, and reminders, and `lobstah attention` and `man tend`
mark it `held`. It is not in `attention --json` (the pet), the glass, or
`[hooks.notify]`. The question walks when the helm ends a turn (`man haul`)
without answering it; the release is recorded in `releases/<key>.json`. With
no helm signed on, or a helm relieved or stale past `[helm].ttlSecs`, a
question walks at once.

### The spyglass

The lobstah man skill brings up the glass when it takes the helm.
`lobstah man helm` alone does not. `lobstah man relieve` leaves it running.
`lobstah glass stop` stops a detached glass. `lobstah glass install` runs it
as a user service. `lobstah glass restart` restarts the service, or a
detached glass (stop, then `--detach`).

`lobstah glass [--port <n>]` serves tend as a live web page on 127.0.0.1
(default port 4949): the fleet verdict, decision cards, every
dispatch with its full brief, status log, inbox, and evidence, each trap
with its lifecycle notices, message history, and catches, the notices
tail, the merge view, and watches — with filters, a table/cards toggle,
and the helm identified by name. Its tabs are On deck, Dispatches, Traps,
PRs, Reviews, Reports, Grants, Todos, Notices, Stats, and Settings, a read-only view of the
effective config with its secrets masked. The Stats tab shows catches per day as a
53-week heatmap, with today, this week, the total, and the top traps; it
reads `stats.json` from `GET /data/stats` and sends nothing. The Reports tab lists every report, unacked first,
then newest first, and the repo filter and the search box (title, author,
dispatch id, repo) apply to it. The Reviews tab lists the PRs that ask
for your review ([pickup.md](pickup.md), "Review requests"), the ones
waiting on you first, as a table or as cards. Rows and cards open the PR view: full draft findings, then the description
with its images, checks and reviews. The verdict action stays at the bottom;
Dismiss, Redraft and Mute PR are in its menu. Open draft goes to the pending
review to edit or send it there. Review and draft lobs, and the pet's review
and draft bubbles, open this view too. Opening a draft leaves it pending;
only an explicit action acknowledges it. The actions use the page-token-guarded
`/requests` endpoint. Legacy `#review-…` links still scroll the Reviews tab.
Dispatch and trap cards open detail views with their current work first.
A dispatch shows its PR and report cards, its Markdown brief and newest-first
activity; a trap shows its current dispatch and recent catches as the same
cards as their tabs. Lifecycle and session details stay folded. Under 700px
these views fill the screen, and Back returns to the card or tab you opened
them from.
Under 700px, Helm and Menu open as sheets: drag the header down, use Back or
press Escape to close them. A lightbox opens the images from the same card,
report or description; swipe sideways or use ← and → to step between them.
It shows a position count only when there is more than one image.
In card view, Skip and Mute PR are in the card's More actions menu; a muted
card keeps its Muted chip and Unmute action on the bar.
Reading the glass consumes no cursor. Each
live trap has a **↗ open** button at the end of its foot line. It asks the local server to focus
that trap's reported session link, iTerm2 session, Terminal tab, editor
worktree, or recorded app, in that order. The result names the step that
worked; app-only activation says the exact window is not known. On other
platforms, only a session link can open. A signed-off trap has no button; the
page shows its resume command as text to copy. The focus endpoint accepts
only a trap id in a same-origin, token-protected POST. The ⚙ popover's two
preferences — table or cards, and whether lobsters crawl the page — are
per-browser, kept in that browser's localStorage and never on disk.

On deck caps each list and links its section heading to the full list. A `+N more →` link opens the rest when a list has more rows than its cap. Decisions show the three newest; `#decisions` opens all open decisions and recent runs. Page and section headings use sentence case.

Each open glass page, and each report's page, reports its presence: every
poll, and every 30 s while its tab is hidden, it sends the server a random
page id and whether it is visible; the server reads the browser's user
agent from the request and forgets a page three minutes after it last
reported, or at once when the page closes. `lobstah glass show '<#hash>'`
asks the page most likely in front of you (the latest visible one, else the
latest seen) to show a tab (`#prs` or `#decisions`), a decision (`#decision/<key>`), or a
report (`#report/<key>`). The page applies each show once, on its next poll
or as soon as its tab is visible again. The command prints whether a page
was seen and in which app (`claude` for the Claude desktop app's Browser
pane, `chrome`, `safari`, `firefox`, `edge`, `electron`, or `other`);
`--json` prints the same as JSON for the desktop pet. `POST /api/show` is
local only: it needs the secret in `~/.lobstah/state/glass-show.secret`
(user-only, created by the first `glass show`), the glass's own Host, and no
`Origin` header, so no web page can send one.

On a card, the title and the badge share one line. The title shrinks first,
with an ellipsis, but always keeps its PR number or 8-character id. A badge of
12 characters or fewer always shows whole. A longer badge truncates only
after the title is at its minimum, never below 12 characters. The meta line
and the note show at most two lines. The full text of each is in its hover
title.

The On deck tab shows up to 8 traps. Signed-on traps come first, oldest
sign-on first, with name breaking ties. Traps stowed or ghosted in the last
hour follow, most recent sign-off first, with name breaking ties. A "+N more"
link opens the traps tab for the rest, in the same order. Both views show each
trap's current dispatch, last activity, or idle and waiting state. A dot leads
that state line on the deck, the traps tab cards, and the traps tab table. The
dot is green when the trap is working or idle and listening. It is amber when
the trap is parked. It is grey when the trap is not listening (its heartbeat is
stale) or signed off.

This is where "is the agent alive?" belongs: the helm's heartbeat age on a
page, not periodic proof-of-life turns in a transcript.

### Reports

A report is a markdown page of findings, with images, that a dispatch or
the helm files to keep.

- **Filing a worker report.** `lobstah report <id> done "<one-line note>"
  --report <file.md> [--attach <file> ...]` (also `failed`). The page is
  copied to the dispatch's state directory as `state/<id>/report.md`, beside
  `attachments/`. `--attach` copies each file into that `attachments/`. An
  image the page names by bare filename (`![tray](tray.png)`) resolves to
  that directory. The note stays one line.
- **Filing a helm report.** `lobstah man file <file.md> [--attach <file> ...]
  [--attach-dir <dir> ...] [--title <text>]`. It is stored under the helm's
  grounds, `reports/<grounds>/<rid>/`, with the same layout, and the author
  is `helm`. The helm files its own reports, plans, and step lists this way:
  a file left only in the chat does not reach the glass deck.
- **Images in folders.** A page may link an image by a path under its own
  directory (`![step 1](walkthrough-shots/01.jpg)`). `--attach` takes that
  path from the working directory, or else from the page's directory.
  `--attach-dir <dir>` attaches every image (`.png .jpg .jpeg .gif .webp`)
  directly in a folder. Attachments are stored flat, so the filed copy
  rewrites each such link to the image's stored name (`01.jpg`, or
  `01-2.jpg` when two folders hold an `01.jpg`). A path resolved from the
  page's directory must stay inside its tree: `..` out of it, and an
  `--attach-dir` outside it, are refused, and nothing is filed. A link that
  leaves the tree, or names an image that was not attached, is kept as it
  is; the glass does not load it, and the filing prints a `warning` that
  lists such links. Both `report --report` and `man file` take these flags.
- **The helm's todos.** Reminders the helm keeps for itself ("merge #2268
  once the API is in production") go in `lobstah todo add "<text>"`, not
  only in the conversation. The text is free: any detail, link, or PR goes
  in it.
  `lobstah todo done <id>` and `lobstah todo drop <id>` close one;
  `lobstah todo ls` (or bare `todo`) lists the open ones, and `--all` adds
  closed ones. `todo add "<text>" --at <time>` or `--in <duration>` gives one
  a time, and `todo snooze <id> --until <time|duration>` sets or moves it. A
  todo with a time is quiet and never stale until then. At its time, `man wait`
  and the Stop hook wake the helm once with a `todo-due` event, and it stays
  overdue until `done`, `snooze` or `drop`. Times read in `[helm].timezone`, in
  24-hour form: `fri 09:00`, `tomorrow 09:00`, `09:00`, `thu` (09:00 that day),
  `2026-11-06 09:00`, `2026-11-06T14:00Z`. A day name means a goal day, which
  runs from 04:00 to 04:00. So `fri 01:00` is the late end of Friday.
  `todo add "<text>" --every "daily 09:00"`, `"weekdays 09:00"` or
  `"weekly fri 09:00"` repeats one, and `--every` stands alone. `todo done`
  moves it to the next occurrence, `todo skip <id>` passes one without counting
  it as done, and `todo drop` ends it. Missed occurrences fire once when lobstah
  next checks, with no backfill. A done on a series counts in `goals recap-data`.
  `todo add "<text>" --when <trigger>` wakes on any of its triggers, and
  `--when-all` on all of them; mixing the two is refused. `--at` or `--in` beside
  either is a deadline backstop. The triggers are `card:<key>` (answered or
  withdrawn), `dispatch:<id> done|blocked|needs-decision|failed`,
  `pr:<owner>/<repo>#<n> merged|closed|green` and `trap:<name> free`. A `merged`
  wait also fires if the PR closes without merging, and the event names that
  outcome. A `dispatch:` trigger on a dispatch that is already done or failed
  is refused, since a follow-up runs under its own id; the refusal names the
  newest follow-up to wait on. A dispatch trigger fires when its requested verb
  is reported, or when the dispatch ends in `done` or `failed`; the event names
  the actual verb. Cancellation reports `failed`. Queuing, claiming, requeuing,
  and a missing dispatch record do not fire a dispatch trigger. A trigger
  lobstah can't observe is refused and not stored. A PR trigger with no watch
  registers one owned by the helm and says so; that watch also wakes the helm on
  failing checks and requested changes. Each daemon tick reads only the local
  record a trigger names, so it fires at most one interval late. A PR or trap
  trigger whose record is gone fires with what was lost. A todo waiting only on
  a trigger keeps the age rule; a snooze quiets it and its unmet triggers keep
  listening. They are stored per grounds in `todos/<grounds>.json` with
  created and updated times. `man tend`, `man report`, and the glass deck
  show the open ones, and `man brief` re-injects them beside the charter at
  every session start and after compaction. A todo marked done stays in
  `man tend` and the glass Todos checklist, with a green check and struck
  through, until the next day boundary (04:00 local, `[helm].timezone` or
  the system zone, as for daily goals); then it drops off. A dropped one
  leaves at once. Closed todos stay 30 days for `todo ls --all` and the
  recap either way. Open todos older than
  `[helm].todoStaleDays` (default 3) add one line to `man tend`, for
  example "3 todos older than 3 days: move to the issue tracker?". The helm
  decides whether to raise a card and files them with the user's tracker.
  A trap keeps no todos; with a claimed helm, only the helm writes them.
- **Title and author.** The title is `--title`, else the page's first `#`
  heading, else the dispatch's brief title. The author is the trap name, or
  `headless`, or `helm`. A file larger than `[limits].attachmentMaxBytes` is
  refused, and nothing is filed.
- **Finding one.** `lobstah reports` lists every report, newest first: key,
  title, author, the dispatch or helm grounds, when it was filed, and
  whether it is acked. `lobstah status <id>` and `lobstah catch <id>` print
  `report: <path>` when the dispatch has one.
- **In the glass.** The deck has a reports block after Landed: newest first,
  unacked first, up to 8, then "+N more", which opens the Reports tab. A
  report's card or row shows its title, then who filed it (a trap's name, a
  headless dispatch's id, nothing for the helm), its age, and `acked`. A
  report opens on its own page, `/report/<key>`, in a new tab: from its card
  or row, a lob, the desktop pet, or its dispatch's modal. The page renders
  once and does not refresh. Showing it acks the report (`by: glass`):
  state only, with no wake. Fetching it through the CLI or the API does not
  ack it.
  `#report/<key>` goes to that page. The page shows headings, lists,
  tables, fenced code, links (in a new tab), bold, italics, and images.
  Raw HTML in the markdown shows as text. The glass serves the markdown and
  the images read-only, and an image only by basename from that report's
  own attachments.
- **Images.** Every image in the glass (a decision card's, a report page's,
  and an attachment's in the dispatch and trap modals) opens in an in-page
  overlay: centered at up to 90% of the viewport over a dark backdrop, with
  a link to open the original file. Escape, a click on the backdrop, or the
  close button closes it. The glass serves a dispatch's and a trap's
  attachment images read-only, by basename, from their own attachments
  directories. Missing files, malformed names, and symlinks are not served.
- **Attention.** A filed report with no ack stands as the `report` attention
  kind. Add `report` to `attentionKinds` to walk it. The desktop pet shows
  the report's title; a pet click opens the item and acks it through
  `lobstah attention ack <key> --by pet`. The pet's Acknowledge menu entry
  acks without opening, and `lobstah attention ack <key>` acks a report
  whether or not `report` is in `attentionKinds`. Opening a report in the
  glass acks it, and `man tend`'s `viewed` column shows when; refiling it
  stands it again until it is opened again. A report filed by a follow-up dispatch acks the report
  of each dispatch before it in the chain.
- **Cull.** `lobstah cull` removes a dispatch's report with the rest of its
  state. A helm report is culled when it is older than the retention window,
  counted from when it was filed.

### Decisions

A decision is a question the helm puts to the human. Workers still ask in
prose (`report needs-decision "<note>"`). The helm decides first. When the
brief, the code, or its context gives the answer, it sends it with
`lobstah send <id> "<answer>"` and says what it decided in its next report.
When it lacks the context, or the choice is the human's (scope, product
behavior, money, releases, merges, anything outward-facing or hard to
undo), it frames a decision with `man ask`. The helm's own questions follow
the same rule.

- **Asking.** `lobstah man ask [<dispatch-id>] --title "<question>"
  [--detail <file.md>] [--option "<label>"]... [--attach <file>]...` stores a
  decision: its key (`decision:<rid>`), title, detail markdown (at most
  64 KiB), 0 to 6 option labels, attachments, the dispatch it is about (none
  for a question such as "cut 0.6.0?"), who asked (`helm`), and when. It is
  stored in `~/.lobstah/decisions/<rid>/`: `decision.json`, `detail.md`, and
  `attachments/`. The claimed helm alone may ask.
  Reusing the title of an unthreaded card on the same helm's grounds prints a
  note if the earlier card is open or was acked within 24 hours. The note
  suggests starting or reusing a thread and linking the earlier card with
  `man note <thread> --link decision:<key>`; the new card is still created.
- **Context cards.** Repeat `--report <report-key>` and `--pr <pr-key>` to embed
  up to 16 existing report and PR cards in argument order. They appear above
  the answer controls. Opening a report or PR retains the decision's draft;
  reading its context never answers the decision. Missing references remain
  visible while the answer controls stay usable. Each `--pr` also puts a tag
  with the PR's `owner/repo#N` beside the card's title, which opens that PR's
  card in the glass.
- **Checklists.** Task items (`- [ ] step` or `- [x] step`), including nested
  items, are tickable in decision details and filed reports. Ticks are saved
  with the document and shared between desktop and phone; ticking never
  answers a card. `lobstah man ask --show <card-or-report-key>` prints the
  checked count and every item's state. Answered and withdrawn cards retain
  read-only checklists at their existing glass links.
- **Standing.** A decision stands until it is answered or the helm withdraws
  it with `lobstah man ask --withdraw <key>`, which retains a read-only archive. A
  newer `man ask` on the same dispatch keeps the older decisions: each shows
  as its own card. `lobstah man ask ... --replace <key>` replaces that one
  standing decision, or acks an answered one (see **The ack**); any other key
  is refused. A helm-asked card stays visible
  if its worker reports `paused`, `working`, `done`, or `failed`, and can still
  be answered after the dispatch finishes. A worker's unanswered cards are withdrawn
  when its dispatch reports `done` or `failed`. Withdrawn cards show when and why
  they closed in their thread and open read-only, without an answer badge or count.
- **Attention.** A standing decision is attention of kind `decision`, in
  the default `attentionKinds`. It makes the verdict `needs-attention`. A
  worker's raw `needs-decision` or `blocked` stays a `question` until the
  helm frames it. While a decision on the same dispatch, asked at or after
  the question, is on disk, the `question` item is hidden: the decision
  replaces it. Withdrawing the decision shows the question again.
- **In the glass.** The attention section of On deck is a list of
  full-width decision cards, newest first. A card shows the title, the
  detail rendered as markdown, the attachments (images inline), the
  dispatch link and repo, and the age. The options are buttons. Below them
  is an empty text box that grows with its content, and an attach control
  for images and files (`.png .jpg .jpeg .gif .webp .pdf .txt .md .csv
  .json .log .diff .patch .yaml .yml .toml .zip`, each at most
  `[limits].attachmentMaxBytes`, at most 8). Click an option, write an
  answer, attach files, or any mix; one **Send** submits it. With no options,
  the text box is the whole answer. After sending, the card shows
  `answered · <what was chosen>`. It leaves on the next refresh, unless the
  answer awaits the helm's ack (see **The ack**). A raw
  `question` the helm has not framed shows as a plain card with the
  worker's note and the same text box. PR kinds stay in the PRs section.
  `#decision/<key>` opens the deck at that card. Pasting with Cmd-V or
  Ctrl-V in the text box adds each image on the clipboard as an attachment
  named `pasted-<time>.png` (the extension follows the image format), with
  the same size, type, and count checks as a picked file; pasted text stays
  text.
- **The answer is a request.** An answer is a glass request of kind
  `decision-answer`, stored as `~/.lobstah/requests/<id>.json` with its
  files in `~/.lobstah/requests/<id>/`. The payload is the decision `key`,
  `title`, `dispatch`, `lane`, `repo`, the `option`, the `text`, and the
  stored `attachments`. `answer.json` in the decision's directory marks it
  answered, names the request, and holds the answer too: the `option`, the
  `text` (also when no option was chosen), and the stored `attachments`.
- **The POST.** Send is a same-origin POST to `/requests` with the page's
  token (header `x-lobstah-token`), the guard the **↗ open** button uses.
  The body is `{ "kind": "decision-answer", "payload": { "key", "option",
  "text", "files": [{ "name", "data" }] } }`, with file data in base64. The
  server checks the kind, the key, that the option is one of the decision's
  labels, the text length (at most 20000 characters), and each file's size
  and type (an image must also start with its format's signature). It
  writes the request and runs nothing. Answering a raw question's key
  (`<lane>:<id>`) first stores it as a decision asked by `worker`.
- **The event.** Writing the request posts a `decision-answer` notice. It
  wakes the helm's `man wait` (and the Stop-hook park) once, as a
  `decision-answer` event: the request `id`, `key`, `dispatch`, `title`,
  `option`, `text`, `attachments` (the stored paths), `from`, and `at`. The
  helm acts on it, usually with `lobstah send <dispatch> "<instruction>"`.
  Answering does not message the worker. When the answer awaits the helm's
  ack, the event's `next` field says so.
  With text and no chosen option, `next` says the card has become a discussion:
  start `man thread new --title "<title>" --link decision:<key>` or reuse a
  thread, then ask the next card with `man ask --thread <id>`. If the card
  already belongs to a thread, it names that thread. The answered-cards block
  at Stop carries the same advice.
- **The ack.** An answered card stays `answered` until the helm acks it:
  `lobstah man ack decision:<key> ["<what I did>"]` moves it to `acked` and
  stores `ack.json` beside `answer.json`. The claimed helm alone acks, and
  only once. Until then, the glass shows the run card's spinner on the card
  and nothing more. The Stop hook lists the card under `answered-cards` with
  its answer and blocks every helm turn end on it. An open card is only
  counted at Stop and never blocks. `man tend` and `man report` list it too; neither acks it. Once
  acked, the card shows the run card's check for two minutes, then leaves the
  glass, as a finished run card does. The note stays in `ack.json` and the
  CLI; the glass doesn't show it. Three other moves also ack the card:
  `man ask --replace <key>` (note `Replaced by <new key>`), `man ask --withdraw
  <key>` (note `Withdrawn`), and `lobstah send <target> --for-decision <key>
  "<instruction>"` once the message is delivered (note `Sent to <id>: <first
  line>`).
- **Which answers await the ack.** Plain helm cards and run cards answered while a
  live helm holds its grounds (or its repo, or any grounds for a card with
  neither). With no helm, an answer behaves as before: the card leaves at
  once, and nothing blocks. Permission cards, permission
  proposals and app-start cards keep their own lifecycle. A card framing a
  worker's question (see **Attention** and the Stop block below) delivers
  its answer to that worker's inbox, so it needs no ack: the worker acts on
  it, and its next report wakes the helm.
- **From the terminal.** `lobstah man answer <key> [--option <label>]
  [--text <text>] [--attach <file>]...` answers the same way, with the same
  checks.
- **The pet.** The desktop pet shows a decision as its title only. A click
  brings up the live helm's session through the pet's focus ladder: the
  Claude desktop app for a desktop helm, the exact terminal tab for a terminal
  helm. With no live helm, it opens the glass at the card. Either way it acks
  the item for the pet (`lobstah attention ack <key> --by pet`). The card
  stays in the glass until the decision is answered or withdrawn.
- **Cull.** `lobstah cull` removes a decision once its answer is older than
  the retention window, with the `decision-answer` request and its files. A
  standing decision is never culled. Culling an answered card that was never
  acked clears it too.

### Run cards

When the human must run a command on this machine, save it in a script and
offer a run card. Use plain cards for steps the glass cannot run, such as
app clicks or phone sign-ins. For a package publish, save the commands in
`/tmp/publish.sh` and offer the script.

```sh
lobstah man ask --title "Publish the package" --run /tmp/publish.sh \
  --interactive --cwd /path/to/package --timeout 10m --output exit
```

Use `--input NAME:secret` for secrets (values via stdin, never in the script),
`--interactive` for logins/prompts, `--cwd` for the working folder,
`--timeout` for the time limit, and `--output scrubbed|exit` for the result.
The script runs under the interpreter its `#!` line names, such as
`#!/usr/bin/env python3`. A script without a `#!` line runs under bash.
`man ask --run` and `report needs-decision --run` refuse a script whose
interpreter isn't installed. A trap's proposal keeps its file name and extension.
The person reviews and runs the script from the glass. Scripts read declared
inputs from stdin, one line each in `--input` order. `scrubbed` returns
scrubbed output to the helm. `exit` returns only the exit code. The output
reads as a terminal showed it: redrawn lines, spinners and answered prompts
collapse to their final text, and no escape code remains. The card in the
glass keeps the colors, and the run's `output.log` keeps the raw stream.

A finished run answers its card with the run state, exit code and permitted
output, including failures, timeouts and stopped runs. Decline answers the
card too. The helm acts on the answer, then uses `man ack` to close the
handoff. A running command has no answer to ack. To run a command again,
offer a new card.

From the phone: a Mac that mirrors to a hosted glass runs its cards from
there too. In Configuration on the local glass, press **Pair a phone**, enter
the Mac password, and scan the QR code with the phone within 5 minutes.
Alternatively, press **Request pairing** on the hosted glass and approve the
request with the Mac password within 3 minutes. Only the requesting phone can
finish that pairing. A refused or expired request shows **Not approved**;
an account can request pairing three times per 15 minutes.
The CLI's `lobstah run passkey add --hosted` still prints a pairing link.
Make a passkey on the phone, then press Run on the card
on the hosted glass: the phone's passkey confirms it, and covers 15 minutes of
runs on that page. Secret inputs, and every line typed into an interactive
run, are sealed to the Mac, so the wharf can't read them. Only the page that
started an interactive run can type into it.

### The periodic report

`lobstah man tend` is the full picture on demand; `lobstah man report` is the
**delta** since the last acknowledged report — catches landed (with their
notes and PRs), attention newly arisen, what still waits, and the fleet
verdict. It advances a "reported through" cursor when it prints, so nothing
is ever reported twice, and it says
`no change` when the delta is empty rather than re-dumping state. Standing
unanswered questions appear under `still-waiting` without counting as
change — reminders (`remindSecs`) own re-firing those.

A catch is reported once the helm's `man wait` watcher delivers its event or
`man report` prints it. The glass's `unreported` badge means no helm received
that catch. A `man wait` timeout and `man wait --peek` only peek at the delta;
a digest lost with a dead background task re-surfaces on the next timeout.
A peek also leaves watches alone: it reports their pending events without
polling them, and the next real `man wait` (or the daemon) polls what is due.
The Stop-hook's standing-attention reminder does not mark a catch reported.

Every carrier shares the cursor (per grounds, for a helm):

- **The wait loop.** A delivered `man wait` event (exit 0) advances the helm's
  cursor through the event time. A wake's first line indexes its events by
  kind and id, such as `wake[3]: answer 7f277cd6, reply a89ad2ba, todo
  1510`, so a reader who stops early still sees what arrived. A timeout (exit 3) prints the delta when
  something changed without advancing the cursor — see the loop idiom below.
- **The blocking park.** A helm session's Stop-hook park delivers the digest as a wake
  at `[helm].reportSecs` cadence — including the landed-then-idle case, where
  the last catches finish and nothing is left in flight to wake for.
- **Direct call.** Anything with a clock — a gateway heartbeat, a cron — runs
  `lobstah man report` and forwards the output when it is not `no change`.
  Escalating a report to a human (a phone push) is the gateway layer's job,
  not lobstah's.

The loop idiom needs no harness scheduler, because the timer is lobstah's own
blocking wait:

```
lobstah man wait --timeout 900
# exit 0 → an event printed; handle it, then loop
# exit 3 → timeout; the delta digest printed above it when something changed
```

A session running this loop reports into its own transcript whether or not a
human is watching — come back later and the transcript is the report.

## Getting woken instead of asked

After `man helm`, run `lobstah man wait --session <id> --timeout 900` as a
background task and re-arm it after each completion. The wait registers a
heartbeating watcher for the session and exits with an event or a timeout
(exit 3). At turn end, `man haul` blocks with standing attention; in arm mode,
work in flight allows a stop with a live watcher and otherwise blocks with
the arm command. The hook first waits up to `[helm].armGraceSecs` (5 s) for a
watcher that is still starting, so arming and ending the turn at once is safe.
`man haul --park` or `[helm].park = "block"` makes the hook
wait for attention itself. Without a Stop hook, use the
[foreground loop below](#without-a-plugin).

Each plugin hook runs one CLI command, `lobstah hook <event>`:

| Hook | Command | What it does |
| ---- | ------- | ------------ |
| SessionStart | `lobstah hook session-start` | Announces the session id and a one-line fleet state; for the helm, its charter; for a trap, its worktree. A session with neither role gets its id and the sign-on commands. |
| Stop | `lobstah hook stop` | Parks the helm or a trap: blocks with standing attention, asks for a watcher in arm mode, or waits in the hook with `--park` (`--timeout <secs>`). Inert for a session with neither role. |
| PostToolUse | `lobstah hook post-tool-use` | A trap's beat: liveness, activity, pushes, and its PR. Inert for a session with neither role. |
| SessionEnd | `lobstah hook session-end` | Signs a trap off and keeps its worktree. Inert for a session with neither role. |

Each command detects the session's role: the helm (a helm registration, or a
session opted in with `LOBSTAH_MAN=1` or `.lobstah-man`), a trap (a soaking
registration), or neither. The older commands stay as aliases and do the same:
`lobstah man brief`, `lobstah man haul`, `lobstah soak beat`, and
`lobstah stow --quiet`. Install the Stop hook from the project you'll run the
lobstah man in:

```bash
# Easiest: the plugin ships the hooks + the man and trap skills, no settings
# edits — install steps per harness in docs/harness/claude-code.md and
# docs/harness/codex.md. Or wire the Claude hook by hand:
lobstah man init            # merges the Stop hook into .claude/settings.local.json
lobstah man init --shared   # …or the committed .claude/settings.json
lobstah man init --global   # …or once into ~/.claude/settings.json — any
                            # directory with a .lobstah-man file then uses the hook
lobstah man init --marker   # also touch .lobstah-man (per-directory gate)
```

Idempotent, and it only appends to `hooks.Stop` — existing hooks and settings
are preserved verbatim. What it writes:

```json
{ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "lobstah hook stop", "timeout": 14400 }] }] } }
```

**A trap's park renews.** When a trap parks in the Stop hook (park mode:
`--park`, `[helm].park = "block"`, or the default for a Codex trap) and the
park reaches its `--timeout` with nothing to act on, the hook blocks the stop
with one instruction: park again, by ending the turn. The next Stop hook
parks again. Both harnesses take this as a Stop hook's
`{"decision":"block","reason":…}` output. The hook stops renewing:

- when the trap is stowed or its registration is gone (silently);
- when the daemon is unreachable (no heartbeat in the last 90 s);
- after 3 parks in a row that each returned within 5 seconds.

In the last two cases it prints a `systemMessage` that says why and how to
park again. A trap in arm mode (the Claude Code default) needs no renewal:
its background `soak --wait` is re-armed at each turn end.

A Stop hook that runs `lobstah man haul` already counts as installed.
The Stop hook applies to a signed-on helm or trap, or a session opted in with
`LOBSTAH_MAN=1` or `.lobstah-man`. Queued dispatches count as work in flight.

**Delivery guarantee.** Attention wakes are at-least-once with backoff. An
unanswered question is reported immediately. While it still stands, it
re-fires as a reminder every `remindSecs` (top-level config, default 900). So
a wake consumed by a session that died mid-handling resurfaces on its own.
Answering ends the reminders: a message to the dispatch newer than its
question — `lobstah send`, a forwarded tracker comment, anything written
through the inbox with provenance — means the question no longer stands, even
before the worker reads it; `man tend` then shows the dispatch as
`needs-decision (answered <n>m ago)` instead of listing it under attention.
A newer `needs-decision` from the worker stands again. Set `remindSecs = 0`
for pure at-most-once.

The helm's Stop block lists standing items that need action and one-line trap
state changes since the previous block. It also counts the grounds' open cards
and open threads in one line, such as
`open: 2 cards, 1 thread — details: lobstah man tend`, and leaves the line out
when both are 0. The same line appears at a turn end that does not block. Open
cards and threads never block a Stop alone; an answered card waiting for the
helm's ack does. `man tend` lists each open card and thread. A paused dispatch is reported once, then again every `remindSecs` while
it remains paused. A question covered by an unanswered card, through its
dispatch id or the question’s `--link` to the card, wakes the helm once.
After that, tend shows `waiting on human · card <key>`, and neither tend nor
Stop blocks on that question or reminds the helm to answer it. A new worker
question still wakes, and a card answer wakes as usual. Withdrawing the card
restores question reminders. Use `lobstah man tend` for the full trap roster.

A send still waiting on its reply is listed in the `man haul` block as
`sent · <id> · <first line> · <age>`. Alone, it blocks a stop only when no
watcher is live, beside the arm command. It is listed once, then every
`remindSecs` until the worker's next note answers it. `man tend` shows it on
the dispatch as `awaiting reply · <age>`, and the glass dispatch modal shows
it under the inbox. A send stranded after a dispatch finished stops waiting
when a later follow-up reports `done` or `failed`. Sending to finished work,
including failed work, starts a follow-up and prints its id.

**Acknowledging, display-only.** Clicking a desktop pet opens its target and
runs `lobstah attention ack <item-key> --by pet`, so that pet stops walking
the item until its state changes (a new status entry, head, failed check, or
thread count; a ready PR changes only by becoming ready again after it was
not). The pet also hides the clicked item itself until its state changes, so
an ack that times out does not leave it walking. The ack changes only what the pet and the glass lobs display:
`man tend --json` still lists the item (marked `acked`), and `man wait`, the
park, and reminders ignore acks entirely — a human having seen a question
must never hide it from the orchestrator that has to answer it. Clicking a
glass lob acknowledges its item the same way, through the page's guarded
`attention-ack` request (`by: glass`), so it stops walking on the pet and on
every glass. It names the item's key and the `stateHash` the page showed, so
it acks nothing newer. That browser also hides the lob at once. A review
notification is acknowledged on its review. An item of a grounds on a wharf
is acknowledged on that wharf, so every boat agrees. On the hosted glass, a
click on a boat's row is relayed to that boat, and a click on the wharf's own
grounds acks it on the wharf.

**The pet's read.** Every six seconds the pet runs `lobstah attention --json`.
It prints `{ "attention": [...] }`: the same items, with the same fields, that
`man tend --json` puts under `attention`, and nothing else. On a Mac that
mirrors to a wharf with the `attention` grant
(`lobstah wharf login --wharf <name> --mirror --attention`), it also lists
every other mirror boat's items, as the hosted glass shows them. Each one's
key is `@<boat id>/<its own key>` and its note starts with `[<boat name>]`. A
click opens it on the hosted glass, and its ack goes through the wharf to the
boat that owns it. The daemon puts this boat's list on the wharf when an item
changes, on its 30 s mirror pass. It reads the others when the wharf says one
changed, and every 5 minutes. Another boat's item reaches this pet within
about 30 seconds. A PR or stack that two boats watch walks once. If that command
fails (an older CLI exits 2 on the unknown flag), the pet runs
`man tend --json` instead. The pet reads the child's output while the child
runs, so a report of any size works. Each read may take 10 seconds; then the
pet stops the child and keeps its current windows. After three failed reads in
a row it writes one line with the reason to `~/.lobstah/logs/pet.log`, and one
more line when reads work again. After every read it writes
`~/.lobstah/pet/state.json`. `lobstah doctor` reads that file for its `pet`
row: installed or not, running or not, and whether the last read worked:

```
pet  ok    installed; running (pid 812); last read worked 4s ago (`lobstah attention --json`, 3 walking)
pet  warn  installed; running (pid 812); last read failed 2s ago, 3 in a row: `lobstah attention --json` timed out; `lobstah man tend --json` timed out; last worked 5m ago
```

**Wrapper loop.** An outer loop blocking on `wait` can spawn one fresh
headless turn per event:

```sh
while out=$(lobstah man wait); do
  codex exec "A dispatch needs attention: $out — handle it with the lobstah CLI."
done
```

Zero tokens between events and works anywhere a shell does; the cost is that
each event gets a fresh context rather than a continuing liaison
conversation.

### Without a plugin

Run the CLI sequence directly:

```bash
lobstah man helm --session <id>
lobstah man wait --session <id> --timeout 900
lobstah dispatch --repo myapp --brief ./brief.md
lobstah man tend
lobstah glass
lobstah man relieve --session <id>
```

Without a hook, run `man wait` in the foreground and loop on it after each
event or timeout.

## The helm: signing on as the orchestrator

Soak enlists workers; `lobstah man helm` enlists the one who dispatches to
them. Sign-on prints the **charter** — the persona and scope fences, written
in Standard Technical English: triage and dispatch but never do the work,
leave running catches to the daemon, judge the catch not the keystrokes, stay
inside your grounds, report deltas not dumps. `man brief` re-injects the
charter at every session start, so it survives restarts and compaction
without anyone re-running anything. A helm registration enables the
Stop hook by itself — no `.lobstah-man` marker, no env var — and
gates the digest above.

The lobstah man skill prints the glass URL. `[glass].port` sets the port;
`LOBSTAH_GLASS_PORT` takes precedence.

**Compare chat detail at runtime.** `lobstah man chat brief` asks the helm to
point at a card in one line when it already carries the detail, keep wakes
with nothing new quiet, and answer direct questions directly. `lobstah man
chat full` restores normal output. Use `--grounds <name>` when needed. A
person at a terminal or that grounds' helm may toggle it; glass Settings
has the same switch per helm. `man tend` and the glass helm chip show the
current mode. The seat stores the override through re-sign and takeover;
relieving removes it. `[helm].chat` supplies the default (`"full"`). The
next prompt, `man wait`, or Stop-hook wake carries the change, including
a one-time full-mode notice to retire an earlier brief instruction.

**One helm per grounds, enforced.** A **grounds** is a named territory: the
subset of configured repos one orchestrator oversees (`[grounds.*]`; with
none configured, one implicit `home` grounds covers every repo). A repo
belongs to at most one grounds, so two orchestrators can never dispatch into
the same territory. The registration is one file per grounds — the data model
cannot hold two:

- Sign-on against a **live** foreign holder refuses with guidance;
  `--take` is the only force path, and it is deliberate: the displaced
  session finds a stand-down notice at its next park and stops orchestrating.
- A **stale** holder (heartbeat past `[helm].ttlSecs`) is claimable outright —
  a dead orchestrator holds nothing.
- `lobstah man relieve` steps down; a relieved session never re-takes on its
  own.
- The rule is strict: once a helm is claimed, `man wait` and `man report`
  are reserved for the helm session (identified by `--session`, else hook
  stdin, else `$CLAUDE_CODE_SESSION_ID` — inside Claude Code no flag is
  needed; a refusal names the id it resolved and from where), and no
  other session parks as a lobstah man — those verbs consume the helm's
  wakes and cursor. A grounds-scoped call is stricter still: it belongs to
  that grounds' own helm, never a neighboring one. `man tend`/`man brief`
  stay open to everyone; a stale helm reserves nothing. Workers never run
  `man` verbs at all — their hookless park is `soak --wait`.
- An identified `man wait` heartbeats the helm while it waits (waiting is
  liveness) and defaults its digest to the helm's own grounds.
- Consumption is grounds-partitioned: a helm's `man wait` and park consume
  only events and notices for its own grounds' repos (events whose repo is
  unknowable stay visible to all helms). Two helms never eat each other's
  wakes.
- The wake cursor starts at sign-on. When `man helm` signs on and the
  grounds has no live helm, notices and watch events recorded before the
  sign-on are not wakes: they were delivered to nobody, and they are not
  news. `man tend` and the glass Notices tab still list them. Standing
  attention still wakes: an unanswered `needs-decision` or `blocked`, a
  free-space hold on queued dispatches, a failing watch. The `man report`
  digest also starts at the sign-on. A `--take` from a live helm keeps that
  helm's cursor, so nothing in flight is dropped.

**One helm per grounds, including on a mirrored Mac.** When `[glass].mirror`
names a wharf, the local helm also holds that grounds' lease on the wharf.
Taking or renewing another grounds never displaces it, even when both grounds
share a wharf account or repo. Unaddressed Slack DMs follow the latest sign-on
or mirror renewal on the wharf; they queue if that lease has expired.
`man helm` takes the wharf's helm seat for its session and
grounds. A seat another session holds for those grounds, on another Mac,
this Mac or in the cloud, refuses the sign-on and names that session and its
boat; `--take` takes it over. The daemon's mirror then renews the seat on its socket each
minute while the local helm is live (the park's heartbeat), so a Mac that
sleeps loses it within two minutes and later DMs queue on the wharf. If
another helm takes the seat, the local helm stands down at the next renewal,
and its next park says so. With the wharf away at sign-on, the sign-on stands and the
daemon takes the seat when the wharf answers. A Mac with no mirror never
calls the wharf, and keeps one helm per grounds.

## Soaking: a live session volunteers as a worker

Workers are usually traps lobstah sets itself — fresh headless sessions in
fresh worktrees. A **soaking** session is the inverse: an interactive thread
already in the water volunteers to take bait, keeping its warm context, its
visible terminal, and whatever authenticated tooling a headless spawn can't
get.

```bash
lobstah soak                    # in a linked worktree: sign it on; in a
                                # repo's primary checkout: create a linked
                                # worktree and sign that on
                                # (the id: --session, else hook stdin, else
                                # $CLAUDE_CODE_SESSION_ID)
lobstah soak --repo <key>       # outside any configured repo: create a
                                # worktree for <key> and sign it on
lobstah soak --wait             # hookless sessions: listen in the foreground
                                # (re-runs need no flags — identity is the
                                # worktree, else the session id); exit 3 =
                                # quiet, run it again
lobstah soak --link <url>       # store this session's link for the glass's ↗ open button
lobstah focus <trap>           # focus a live trap from the CLI
lobstah stow                    # sign off; an open catch requeues, unread
                                # messages wait [soak].signOffGraceSecs for a
                                # re-soak, then bounce back to the helm;
                                # keeps the worktree
lobstah stow --remove           # sign off and remove the worktree soak created
lobstah soak --name amber-gull  # choose or change this trap's two-word name
```

`--link` accepts a Claude desktop session URL under `claude://claude.ai/`,
a VS Code extension URL of the form
`vscode://anthropic.claude-code/open?session=<id>`, or a Codex task URL of
the form `codex://threads/<task-id>`. It rejects all other schemes and
malformed links. A link must also fit the session's surface, taken from
Claude Code's `CLAUDE_CODE_ENTRYPOINT` and the recorded window: a `vscode://`
link only in the VS Code extension (`claude-vscode`), a `claude://` link only
in the Claude desktop app's Code tab, a `codex://` link only in the Codex app.
A CLI session in a terminal, including the Claude desktop app's terminal
panel, has no link: soak ignores one and prints `link: ignored — <why>`. The
glass and `lobstah focus` skip a stored link that contradicts the trap's
window and focus the window instead. The glass checks a stored link again
before rendering it.
`lobstah focus <trap>` accepts the trap id with or without `wt:` and reports
the focus step or why it could not focus. It does not revive a signed-off trap.

**Soak can create the worktree.** From a repo's primary checkout, or with
`--repo <key>` from outside any configured repo, soak creates a linked
worktree the same way a dispatch does. It fetches trunk, adds
`~/.lobstah/worktrees/soak-<trap>` on a new branch `lobstah/soak-<trap>`
from `origin/<trunk>`, and runs the repo's `setup` commands. Without
`--repo`, soak run outside a configured repo fails with an error that names
`--repo`. In a linked worktree, `--repo` must match that worktree's repo.
Soak prints `worktree: <path>`, `created: true`, and `branch:`. When the
session is not inside the worktree, it also prints
`instruction: cd <path> and work in that directory from now on`, and its
help lines carry `--session <id>`. The session changes into that directory
before it takes work. If creation fails (setup fails, the
`[limits].minFreeGB` check fails, or trunk cannot be fetched), soak signs
nothing on, removes the partial worktree and its branch, and prints the
cause. The address is `wt:<trap>`. The registration records
`createdWorktree: true`, and `.lobstah-trap` records `createdBy: "soak"`,
the session id, the repo, and the branch.

Soak is idempotent. A session that already mans a trap re-uses it when it
runs `soak` or `soak --wait` outside a linked worktree: the trap is resolved
from the session id, and no second worktree is created. A worktree that soak
created for the same session and repo is also re-used after a ghost sweep.
From outside the worktree, `soak --wait`, `report`, and `stow` find the
trap by session id (`--session <id>`, or `$CLAUDE_CODE_SESSION_ID`), and
`send session:<id>` addresses it. With `--session`, or from inside the worktree, `report done` records the
worktree's HEAD commit and branch in evidence.

`stow` keeps the worktree by default: it prints `worktree: kept` and
`reason: stow keeps the worktree; --remove removes it`, and a later
`man throw` brings the trap back in it. `stow --remove` removes a worktree
only when soak created it and nothing in it exists elsewhere. It keeps the
worktree and prints `worktree: kept` and a `reason:` when soak did not create
the worktree, or when the worktree has uncommitted changes, untracked files
that are not ignored, commits its upstream lacks, or no upstream. Ignored
files do not block removal. `stow --remove --force` explicitly allows removal
of unsaved checkout files; `--force` alone refuses. `--keep` is accepted and
changes nothing.
Stow runs the removal from the primary checkout, so it works from inside
the worktree. On removal it prints `worktree: removed`, `path:`, and
`returnTo: <primary checkout>`, with a help line `cd <primary>`. Before
removal, the checkout's HEAD goes to the trap's protected ref. It
deletes the branch only when every commit on it is on its upstream (with no
upstream: on some remote branch);
otherwise it prints `branchKept: <branch> (<reason>)`. A deleted branch
prints as `branchDeleted:`. `stow --wt <id>` follows the same rules. The
SessionEnd hook (`lobstah stow --quiet`) signs off and keeps the worktree.

**Only the trap's own session signs it off from a hook.** `lobstah hook
session-end` (and `stow --quiet`) stows a trap only when the ending session
is the one registered as the trap. Another session in the same worktree (a
second window, a child session) ending leaves the trap signed on. The
PostToolUse and SessionStart hooks never beat or adopt a trap for a session
that is not the trap's.

**A sign-off holds the address for a while.** A session that restarts or
compacts can end (SessionEnd stows it) and sign on again a minute later.
SessionEnd cannot tell that from an exit: Claude Code's `reason` is `clear`,
`resume`, `logout`, `prompt_input_exit`, or `other`, and Codex's is always
`other`. So for `[soak].signOffGraceSecs` (default 600) after any sign-off:

- unread messages stay in the trap's inbox, and `send wt:<trap>` queues
  more with a warning instead of refusing;
- work addressed to the trap raises no `bait-orphaned` notice;
- a re-soak of the same worktree releases the hold, and the messages deliver
  at its next park.

After the grace, the daemon bounces the held messages to the helm
(`message-bounced`), and `bait-orphaned` is raised as before. A stow that
removes the worktree, or a grace of `0`, bounces at once.
Releasing a claim whose last report is `done` or `failed` moves it to `done/`;
only an unfinished catch requeues (a cancelled catch finalizes as failed).

**Identity is the worktree.** Sign-on anchors a short trap id and two-word
name in `.lobstah-trap` and prints both, such as `amber-gull (wt:c32a245d)`; the address
survives session restarts — a new session in the same worktree resumes the
same trap (a *live* foreign session is refused: the session lock). The
name is reserved across all traps known to this lobstah home, including
stowed and swept traps. `--name` sets or changes it; malformed and taken
names are refused. The bare name, `wt:<name>`, and `wt:<id>` all address the
same live trap in `dispatch --for`, `send`, and `stow --wt`. Unknown names
list known names and never turn addressed bait into headless work. The id
remains the key in dispatch and claim records.

A dispatch shows its trap by name wherever it names the trap that claimed
it, ran it, or is addressed to it, including notes such as
`claimed by crisp-heron`. The name comes from the live registration, else
from the name registry, so a signed-off trap keeps its name. A trap with no
known name shows as `wt:<id>`. `lobstah status <id>` and `lobstah catch <id>`
print `trap: crisp-heron (wt:68c5da5f)` and write notes the same way.
`man tend`'s tables print the name alone. In the glass, the name carries
`wt:<id>` as its hover text, and a click opens that trap's modal.

The session id (from the plugin's session-start brief) lives inside the
registration as the liveness principal. The harness (claude or codex) is
inferred — from `CLAUDE*` / `CODEX*` in the environment, and when both are
set (one harness launched inside the other) from the session id's format:
Codex thread ids are UUIDv7, Claude Code session ids UUIDv4 — and
`--harness` overrides; an undecidable case refuses rather than guessing.
Once soaking, the same Stop hook
that parks a lobstah man parks the worker: at turn end it delivers messages
first, then claims bait and wakes with the brief. While it works a catch,
the park wakes it for `lobstah send` messages and cancels instead.

Routing follows ownership, and **addressed work is sticky**:
`dispatch --for wt:<trap>` waits for that trap and never falls back to a
headless spawn — if the trap ghosts, the orphan surfaces as a helm notice
(re-address, release, or cancel; `cancel` finalizes unclaimed queue items
with an audit record). Delivery stamps a receipt into evidence. Unaddressed
bait for a matching repo prefers a parked trap for `[soak].deferSecs`, then
the daemon spawns headless. Conversational steering goes through
`send wt:<trap> "..."` — a message, not bait: no branch, no catch, sender
stamped, bounced to the helm when undeliverable.

A soaking session proves it is alive three ways: its park heartbeat, its
reports, and its **beat**. The plugin's post-tool hook runs
`lobstah soak beat` after tool calls: at most once per 30 seconds it
refreshes the trap's beat and writes the claimed catch's activity. The hook
resolves the trap from the working directory, else from the session id. A
trap that works for an hour without reporting is not swept while it beats.
`[soak].beat = false` turns the hook off.

`lobstah soak` prints `title: <trap name>` at sign-on. When `soak --wait`
delivers work, it prints `title: <name> · <short first brief line>`.
`report done` and `report failed` print `title: <trap name>` again. The
brief text has control and terminal escape sequences removed and is capped
at 40 characters. A trap skill sets an available session-title tool to each
printed title, without retrying a refusal. Stow leaves the current title
in place.

Liveness has two failure shapes with two remedies: a registration that
parked before and went quiet (no park, report, or beat) past `[soak].ttlSecs` is a **ghost trap** —
swept and noticed. An unfinished catch requeues; a `done` or `failed` catch
finalizes in `done/`, never becoming orphaned bait. A soak-created worktree
is removed only when Git verifies a clean checkout with no commits absent
from its upstream. Dirty, unpushed, no-upstream, or unreadable checkouts stay.
The ghost notice includes the path, branch, modified-file count and
unpushed-commit count (or `unknown` when inspection fails). Other worktrees
stay in place. After the daemon's own tick gap exceeds `[soak].ttlSecs`,
it grants a full TTL after resume before sweeping traps with unknown process state, allowing
sessions to renew their heartbeats. One that **never parked** is a **defective
enlistment** — noticed with its diagnosis (usually a missing Stop hook →
`soak --wait`) and left standing so the address keeps protecting its work.
A confirmed dead session is released after two quiet minutes (or the configured
TTL, when shorter), even during resume grace or if it never parked. A fresh
report or heartbeat still protects it during that interval. A recorded process
identity, or Claude's local session records, supplies the process check; missing
process evidence keeps the normal TTL rules. The checkout stays in place.
`man throw <trap>` also performs this check before launching, and resumes the
saved session in that checkout. `cancel` immediately finalizes an active catch
when its registered trap's process is confirmed dead; live or unknown claimants
still receive a cancellation request.

Nobody is conscripted: only a worktree whose session ran `soak` ever
receives work.

### Starting a new trap

```bash
lobstah man throw --new --repo <key> [--count N] [--harness claude|codex]
                                        # start N fresh traps; wait until each listens
lobstah man throw --new --repo <key> --count 3 --dry-run
                                        # what would start; launches nothing
lobstah soak --ticket <ticket>          # what the new session runs: sign on as the reserved trap
lobstah stow --wt amber-gull            # withdraw a reservation no session has redeemed
```

`man throw --new` (the helm's) picks a two-word name and a `wt:` id for each
fresh trap before any session exists and writes a **starting** reservation
(`soaking/<id>.starting`) with a deadline (`--timeout`; Codex defaults to
`[soak].codexStartSecs`, 600 seconds, and other harnesses to 180 seconds).
`dispatch --for <name>` works on it at once: the work waits, as it does for
any addressed trap. `man tend` and the glass show the trap as `starting`.

The harness comes from `--harness`, else `[repos.<key>.harness].default`,
else `[harness].default`; the model and effort from the same tables. The
terminal is `[soak].terminal`, else Terminal.app. Throw opens the start
command in a new tab in the repo's primary checkout:

```bash
cd <repo> && CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1 claude '/lobstah:trap soak --ticket <ticket>'
cd <repo> && codex -c 'tui.terminal_title=[]' '$lobstah:trap soak --ticket <ticket>'
```

The session's soak redeems the ticket, from `--ticket` or from the
`LOBSTAH_TRAP_TICKET` environment variable. It creates a worktree named after
the reserved id, signs on under the reserved name and id, and deletes the
reservation. The ticket then redeems nothing. A spent ticket left in
`LOBSTAH_TRAP_TICKET` is ignored; a spent `--ticket` is refused, except in
the session that redeemed it. A session that already mans a trap cannot
redeem a ticket.

A Codex throw that sees no sign-on by its deadline keeps its ticket valid
and fences a second launch. Check its terminal or withdraw it before retrying.
Other harnesses withdraw the reservation and post `trap-start-failed`. The
daemon marks an unredeemed reservation past its deadline as **failed**
while retaining its ticket for late sign-on: the glass
shows the trap as `start failed` with the reason, and work addressed to it
stays queued. `lobstah stow --wt <name>` withdraws a reservation; its
addressed work is then orphaned bait and the helm gets a `bait-orphaned`
notice.

### Asking for a trap from the glass

The Traps tab and the deck's traps block have a **+ New trap** button. It
opens a small form: a repo (from the configured repo keys) and a harness
(`claude` or `codex`). Submitting it files a **trap request**: the glass POSTs
`{ kind: "trap-request", payload: { repo, harness } }` to `/requests` with
the same same-origin and page token guard as the open-window button. The
server checks the repo and harness, writes `~/.lobstah/requests/<id>.json`
(kind `trap-request`), and runs nothing. `/requests` refuses a body larger
than eight attachments (`[limits].attachmentMaxBytes` each, as base64) plus
room for text, with 413. After it reads the kind, it refuses a `trap-request`
larger than 4 KB with 413.

A request wakes the helm's `man wait` (and the Stop-hook park) as a
`trap-request` event with the request's id, repo, and harness. An open
request also wakes a helm that signs on later. The glass shows it at once as a
greyed card: `requested · <repo> · <harness> · waiting for the helm`, or
`waiting for a helm` when no helm is signed on.

```bash
lobstah man throw --new --request <id>   # start what the request asks for, and close it
```

`man throw --new --request <id>` takes the repo and harness from the request
(flags may repeat them, never contradict them), records the request on the
reservation, and closes the request with the result. The card becomes the
starting card, then the live trap when the session signs on.

Every starting card shows a start command with a copy button: paste it into a
terminal to start the session by hand if the throw's terminal could not open.
The ticket in it is kept in `soaking/<id>.ticket` (mode 0600) until the
reservation is redeemed or withdrawn. The glass sends it only to a page on
this machine's own glass address, only on the starting card, and no notice or
log carries it.

### The roster, and what a throw would do

Every trap that signs on gets a **roster** record
(`~/.lobstah/roster/<trapId>.json`). A registration lasts while a session
mans the trap, and the signed-off hold lasts for the mail grace. The roster
record stays through stow, the end of the grace, a ghost sweep, and `cull`.
It keeps the trap's name, repo, worktree, branch and HEAD, harness, session,
the registration's model and config, and why the trap left. Its name is the
trap's name: a trap that signs on again in its worktree keeps it, from any
session.

Before stow, a ghost sweep, or `cull` removes a trap's checkout, lobstah
writes the checkout's HEAD to the **protected ref**
`refs/lobstah/traps/<trapId>` in the repository. It is not a branch:
removing the worktree or deleting its branch leaves the ref and its commit in
place.

When a trap reports `done` on its catch, lobstah also refreshes the protected
ref and records its current branch and HEAD.

Before a sweep or cull removes a checkout with changes, it saves an archive in
`<git-common-dir>/lobstah/archives/<trap-or-dispatch-id>/<timestamp>-<uuid>/`.
This also saves changes ignored by cleanup policy. If saving fails, the checkout
stays. A standalone clone stays too: its Git directory, and therefore its archive,
would be removed with the checkout. Dirty trap checkouts stay even after a
successful archive.

Each archive contains `files/` (working files, including untracked files),
`git/` (the index and merge/rebase state), `index-info` (all index stages),
`objects.pack` (HEAD, index blobs and merge tips), and `manifest.json` (HEAD and
file inventory, including deleted paths). To recover into a new empty repository,
run `git init`, import `objects.pack` with `git index-pack --stdin`, copy `files/`
into the repository and `git/` into its Git directory, then write the manifest's
HEAD hash to `.git/HEAD` to detach at the saved commit. The original staged and
unstaged changes and unresolved merge stages are then available. Use a fresh
recovery directory so deleted paths stay deleted. Archives remain until removed
by hand.


```bash
lobstah man roster                                  # every trap the roster keeps
lobstah man roster set <trap> --harness codex --model <m> --terminal iterm --config effort=high
                                                    # save how a throw starts it; `default` or `key=` clears
lobstah man throw <trap> [--timeout <secs>]         # bring one trap back; wait until it listens
lobstah man throw <trap> --bypass                   # a person, at a terminal: this start skips permission checks
lobstah man throw <trap> --remote-control           # this start can be driven from a phone: Claude's Remote Control, or Codex's shared server
lobstah man throw <trap> --stop-stale               # a leftover Codex process still holds the trap's thread: stop it, then throw
lobstah man throw --all                             # every eligible trap in your grounds, at once
lobstah man throw --repo <key>                      # every eligible trap of one repo
lobstah man throw --new --repo <key> --count N      # N fresh traps (see "Starting a new trap")
lobstah man throw --dry-run <trap>... | --all | --repo <key> | --new ...
                                                    # what a throw would do; launches nothing (--plan too)
lobstah man roster forget <trap> [--force]          # remove a stowed trap's record, worktree, and ref
lobstah man tidy-panes [--apply]                    # dead panes and duplicate or leftover Codex panes on lobstah's tmux server
```

Codex lets one process write a thread. Another Codex on the same thread
shows "This conversation is open in another app" and never takes a turn.
When a throw finds a leftover Codex process holding the trap's thread, it
names the process and refuses; `--stop-stale` stops it first. Only processes
holding that thread's writer lock are stopped, and never one a signed-on trap
runs in. When the daemon sweeps a ghosted Codex trap, it stops the trap's own
Codex process too, once it confirms the process still holds the thread.

`man tidy-panes` lists what it would tidy on lobstah's tmux server; `--apply`
does it. Each trap keeps one Codex pane: the one it recorded at sign-on.
- A dead pane closes.
- Another Codex pane named for a live trap is a duplicate: its Codex stops
  and the pane closes.
- A Codex pane named for a trap that is no longer signed on is a leftover,
  and is tidied the same way.
- A pane whose Codex holds the writer lock of a live trap's thread stays,
  whatever its title says.
- Panes running anything but Codex are left alone.

The daemon archives a departed trap's last 200 terminal lines in `~/.lobstah/logs/traps/<trap-id>.log` before closing its dead pane, and sweeps unowned dead panes at startup and every five minutes (unknown owners use `pane-<pane-id>.log`).

`man throw --remote-control` makes one start reachable from a phone, new
(`--new`) or returning. A Codex trap attaches to Codex's shared app-server, so its
pane and a paired phone drive one thread. Other traps are unchanged unless
`[soak].codexRemoteControl = true`, which covers every Codex start, including
scheduled and batch throws. It saves hook and folder trust in
`~/.codex/config.toml`. Pair the phone once with `codex remote-control pair` at your
own terminal, which grants the whole host. See
[Codex's shared server](harness/codex.md#on-codexs-shared-server) for what changes.

`man throw --dry-run` (or `--plan`) launches nothing and writes nothing. Each
row says what a throw would do and why:

- `resume`: the harness reopens the saved session (`claude --resume`, `codex
  resume`) in the trap's checkout.
- `cold`: a new session under the same name, id, and checkout. The reason is
  one of: no saved history for the session, a session that ran in an app (the
  Claude desktop app's Code tab, the VS Code extension, the Codex app), or a
  saved profile whose harness is not the one that wrote the session.
- `skip`: the trap is live or starting (reserved).
- `unresolved`: a throw would refuse. The repo is no longer configured or now
  points at another repository, the record is incomplete, the checkout is
  gone and no protected ref keeps its revision, or the path now anchors
  another trap. A trap stowed before the roster existed is listed here until
  a session soaks in its worktree once.

`checkout` is `kept` (the checkout is adopted as it is) or `recreate` (it is
added back at the protected revision). Before a kept checkout runs the repo's
setup, the throw checks it for missing tracked files. When nothing else
changed, it restores them and posts a `worktree-repaired` notice. When the
checkout has other changes too, the throw stops with
`worktree lost <n> tracked files and has other changes`. The harness, model, config, and
terminal come from the saved profile, else from the trap's last sign-on. The
terminal is the profile's, else `[soak].terminal`, else the app the trap last
signed on from, else Terminal.app. `--all` and `--repo` stay inside the
grounds: `--grounds`, else the caller's helm grounds, else every repo.

`man throw <trap>` does what its plan row says, for one trap (the helm's
verb). A `skip` refuses: a trap that is live, or already starting, is never
launched twice. Otherwise:

1. It reserves the trap under its **own** id and name, in its own worktree.
   The reservation is created exclusively, so a second throw refuses until
   the first returns or times out. `--for <name>` keeps working throughout.
2. A `recreate` checkout is added back at `refs/lobstah/traps/<id>` on the
   trap's recorded branch, with the repo's `setup`. An existing branch is
   used when it contains that revision or Git confirms that every recorded
   patch is present after a rewrite. A rewrite posts a notice and moves the
   protected ref to the branch tip; missing patches refuse with both revisions.
   If another checkout holds the branch, a throw releases it only when it is a
   finished dispatch worktree, clean, at its upstream, and published on a remote
   branch. A holder whose folder is gone is pruned. Otherwise the trap starts
   on its soak branch, `lobstah/soak-<id>`, at the protected ref, and a
   `trap-branch-held` notice names the holder; the holder is left as it is.
   It refuses with the holder's path and dispatch id only when the soak branch
   is held too or has commits that the protected ref lacks. A kept checkout is
   used as it is, dirty or not.
3. It opens the start command in the terminal (Terminal.app or iTerm2,
   through AppleScript, macOS only). `resume` reopens the saved session from
   the directory its history is keyed by (Claude keys transcripts by the
   directory the session started in); `cold` starts a new session in the
   worktree. The profile's model and config become harness flags (`--model`,
   `--effort`, `--permission-mode` for Claude; `-m`, `model_reasoning_effort`
   for Codex); a setting with no flag is named as not applied. The first
   prompt redeems the ticket, so the session signs on as the same trap.
   Every start names its permission mode (see **Permission mode** below).
4. It returns when the trap has signed on and parked, and prints whether it
   resumed or started cold, and why. Codex uses `[soak].codexStartSecs`
   (default 600 seconds); other harnesses use 180 seconds. `--timeout`
   overrides either. The wait counts from when the terminal opens, so
   fetching and the repo's `setup` don't use it up, and time the machine
   spends asleep doesn't count. A Codex timeout keeps its ticket and reservation for
   late sign-on; other harnesses withdraw the reservation and post
   `trap-start-failed`. Late first park announces the trap as available.

**Permission mode.** A thrown trap starts in auto mode, cold or resumed,
fresh or rostered:

- Claude Code: `--permission-mode auto`.
- Codex:
  `--sandbox danger-full-access --ask-for-approval on-request -c approvals_reviewer="auto_review"`.
  There is no OS sandbox. Codex asks for approval on request and routes each
  request to its automatic reviewer. This is the nearest Codex has to Claude
  Code's auto mode. The execpolicy rules in `$CODEX_HOME/rules` still apply:
  `prompt` goes to the reviewer and `forbidden` is refused.

A headless Codex dispatch is not a thrown trap and keeps the workspace-write
sandbox. `heavy/` under lobstah's home is added as a writable directory, so its
heavy commands can join the line.

The mode is set, first match wins, by:

1. `lobstah man throw <trap> --bypass`: this throw only.
2. The trap's roster profile: `man roster set <trap> --config
   permissionMode=<mode>`, or `lobstah trap bypass <trap> on|off`.
3. `permissionMode` under `[repos.<key>.harness]`, then under `[harness]`,
   in `config.toml`, for every throw of that repo's traps, rostered or
   fresh (`--new`), and for every restart.
4. `auto`.

A mode is `auto`, `bypass` (also spelled `bypassPermissions`), or another
Claude Code mode (`default`, `acceptEdits`, `plan`, `dontAsk`). For Codex,
`default` starts Codex in its own default; another mode has no Codex flag
and is named as not applied. The mode a trap was last seen in is not carried
to its next start.

Bypass is a person's choice, made at a terminal. `man throw --bypass`,
`trap bypass on`, and `man roster set --config permissionMode=bypass` (or
`bypass=true`) each refuse inside an agent session (the helm's too) or
without a terminal, and each prints the bypass warning. The config file is a
person's to edit. A `--dry-run` with `--bypass` launches nothing, so it is
allowed.

Bypass is Claude Code `--dangerously-skip-permissions` and Codex
`--dangerously-bypass-approvals-and-sandbox`. The throw prints the mode it
started with, and `--dry-run` shows it in a `mode` column. `man roster` shows
the mode each trap's next throw starts in. `man tend` and `lobstah traps`
show it in the worker column, for example `codex · gpt-6.1-sol · auto`. For a
live Claude trap, that is the mode its hooks last reported, since a person
can change it mid-session. Codex reports `default` whatever its approvals,
so a live Codex trap shows the mode its throw started it in.

**Batches.** `man throw --all` throws every eligible trap in the grounds
(`--grounds`, else the caller's helm grounds, else every repo); `--repo`
narrows to one repo; `--new --count N` starts N fresh ones. Every launch runs
at once, with no limit, and the batch waits for all of them. It prints one
row per trap: `resumed`, `cold`, or `new` (with why), `starting` (a Codex
timeout still awaiting sign-on or first park), `skipped` (live,
starting, or unresolved, with why), or `failed` (with why). One trap failing
does not stop the others, and the command exits 1 when any failed.

**Notices.** A listening trap wakes the helm with `trap-available` once per
free period: after an idle start or after its work finishes or is released.
Active claims and queued work addressed to the trap keep it busy. Parking,
re-signing, and restarting do not repeat the notice while it stays free.
Its reservation (`trap-starting`), sign-on
(`trap-signed-on`), and sign-off (`trap-stowed`) are quiet: tend, the
digest's `traps` table, and the glass show them. A ghost sweep of an idle
trap is quiet the same way; a ghost sweep of a trap that held a catch wakes.
Timely arrivals in a batch post no individual `trap-available`: when every
throw has settled it posts one `trap-batch` notice with the counts and the
names that failed. A late first park posts its own `trap-available`. A
trap that failed to start (`trap-start-failed`) and work addressed to a trap
that is gone (`bait-orphaned`) still wake.

**Forget.** `man roster forget <trap>` (the helm's) takes a stowed trap off
the roster for good. It refuses a live or starting trap. It also refuses, and
names the work, when the trap holds anything that exists nowhere else:
modified or untracked files in its checkout, or commits (in the protected
ref, the checkout, or its branch) that are on no remote branch and not merged
to trunk. `--force` forgets anyway. Otherwise it removes the worktree soak
created (one it did not create stays, minus its anchor), deletes
`refs/lobstah/traps/<id>`, bounces held messages, and frees the name. A
branch that still holds commits on no remote is kept even with `--force`.

### The sign-on title

Sign-on asks the session to apply a title: `lobstah soak` prints
`step: Apply this title: <title>` (the trap's name). The session applies it
with its harness's title tool when there is one (`set_session_title` in the
Claude desktop Code tab, `set_thread_title` in the Codex app) and skips that
part when it has none. Then it runs `lobstah soak title-set` (`--session
<id>` from outside the worktree), which prints `signOn: complete`.
`lobstah trap title-set` does the same, but Claude Code's worktree isolation
refuses any command line with the word `trap` in it (it reads it as the
shell builtin), so a trap runs `soak title-set`.

Until then, sign-on is not complete. The SessionStart hook adds the
reminder to the session brief, and the Stop hook blocks the stop once per
turn with it: `lobstah: sign-on is not complete. Apply this title: <title>
(skip this if you have no tool that sets the session title). Then run
\`lobstah soak title-set\`.` A turn the Stop hook already continued
(`stop_hook_active`) is not reminded again. After three reminders (the
third says it is the last), both hooks stop asking; `soak title-set` still
completes sign-on later. A session that signs on again keeps a title it
confirmed.

### The terminal tab name

At sign-on, soak names the session's terminal tab after the trap. It finds the
tab by the tty recorded in the registration's window: a Terminal.app tab gets
the name as its custom title, an iTerm2 session gets it as its session name.
Other terminals are left alone. `lobstah stow` clears the name.
`LOBSTAH_TERMINAL_TITLE=0` turns naming off.

Claude Code writes its own title to the tab, and in Terminal.app that title
replaces the custom title. `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` on the
command that starts Claude Code stops that for that one process; the start
command `man throw` opens sets it. Codex also sets the terminal title.

### Warm worktree pools

Bursty work (a tracker's issues, CodeClaw's delegations) wants a fresh
conversation per issue but not a cold start. A pool
([`[pools.<name>]`](configuration.md#poolsname--warm-worktrees-for-headless-dispatches))
is a set of worktrees for one repo that the daemon keeps checked out and
installed, with no session attached:

```
lobstah dispatch --pool codeclaw --brief-text "<full brief>"
```

The runner takes a free pool worktree, resets it to `lobstah/<id>` from trunk
(untracked files go, except dependency installs, build caches and local env
files; production env files always go), runs the repo's `setup`, and starts a
new headless session there. The first status note names it: `pool worktree
codeclaw/2`. When the pool is full, `overflow = "headless"` runs the dispatch
in a cold worktree (`pool codeclaw full: cold worktree`) and `overflow =
"queue"` leaves it queued until a pool worktree frees up. Pool work counts
against `maxConcurrent`, and no trap ever takes it.

A reset never discards work. A pool worktree with uncommitted changes or
commits on no remote is taken out of rotation, and a `pool-out` notice names
it (`pool worktree codeclaw/2 (~/.lobstah/pools/codeclaw/2) is out of
rotation: 1 commit(s) on no remote branch`). Push or discard the work there;
the daemon's next warm-up returns it.

Follow-ups keep the usual rule: `lobstah send <id>` to finished pool work
continues the same conversation in the same pool worktree while no pool
dispatch has reset it since. Once one has, the follow-up starts as it does
when its origin's worktree is gone: a fresh worktree, a cold session with a
progress note, and a first note that says `fresh worktree (origin pool
worktree codeclaw/2 was reused by <id>)`.

`man tend` and `lobstah status` list each pool:

```
pools[1]{pool,repo,size,free,overflow,claimed,out,warming}:
  codeclaw,homebase,3,1,headless,1: 6a1f0c2e,2: 1 commit(s) on no remote branch (after 9b3d0a11),
```

### Culling and disk space

Worktrees are 1 to 8 GB each. `lobstah cull` removes finished or orphaned
worktrees older than `--older-than <days>` (default 14). Independently, it
archives finished dispatch entries, stale state, merged or closed PR records,
answered cards, reports and orphaned acks after `[limits].recordRetentionDays`
(default 30). It never touches queued or active work, and
`git worktree remove` keeps each dispatch's branch. A worktree that soak
created counts as in use while a trap registration anchors it. After that,
the cull and the daemon's retention and free-space culls can remove it only
when the same clean-and-pushed safety check passes; unsaved soak checkouts
remain protected even without a registration. A worktree that follow-ups
reused is one worktree shared by the chain: it stays while any dispatch in
the chain is queued or active, and it ages from the newest dispatch that
used it. Pool worktrees (`~/.lobstah/pools/`) are never culled, by `lobstah
cull` or by the daemon: a pool keeps its worktrees, and the dispatch records
that used them age out as usual.

A worktree with no dispatch record ages from its directory's modification
time. Retention leaves it inside the window. Both retention and the
free-space cull keep it unless Git can verify that it is clean and every
commit is on a remote-tracking branch.

Cleanup ignores untracked `.lobstah-trap`, `.ume/`, `.temp*` and
`.playwright-cli/` paths at the worktree root. Tracked changes there still
protect the checkout. Add regenerated files or directories to the repo's
[`ignoreDirty`](configuration.md#reposkey--workspace-definitions) list to
allow cleanup to discard their tracked or untracked changes too. Other
edits and unpublished commits still protect the worktree.

Without `--apply` it is a dry run: it measures each target and prints the
sizes. A worktree is measured with one `du -sk`; where `du` is missing
(Windows) a file walk measures it instead. `--apply` measures nothing. It
removes old worktrees and archives expired records, then prints the count and
the change in free space on the worktrees volume.

```
$ lobstah cull
cull[2]{kind,id,ageDays,bytes}:
  done,6a1f…,31,4120
  worktree,6a1f…,31,3221225472
totalBytes: 3221229592
total: 3 GB
dry run — pass --apply to remove
```

The daemon can do this on its own. Two `[limits]` keys turn it on
([configuration](configuration.md#limits)); both are off by default:

- `retentionDays` — once an hour at most, the daemon starts a background
  worker that removes finished worktrees older than this, without a count
  limit. A dispatch whose PR is still open is kept. Claims continue during removal.
  Records stay online for `recordRetentionDays` (30 by default), then move to
  compressed archives. See [archive recovery](configuration.md#read-or-restore-archived-records).
- `minFreeGB` — before it claims work (each claim creates a worktree), the
  daemon reads free space on the worktrees volume. Below the limit it schedules
  the background worker to remove finished worktrees, oldest first, until the limit is met. If space is still
  short, the work stays queued. `man tend` shows it as
  `held (3.2 GB free, needs 10 GB)`, the glass shows the same reason in the
  note column, and one `disk-held` notice reaches the helm. When space
  returns, one `disk-cleared` notice follows and claiming resumes.

Review chores release their own checkout on done or failed, when clean and
published. Their reports, records, done entries and branches stay. Unsaved,
shared and managed checkouts are kept, with the reason logged.

A third key, `releaseOnMerge`, frees a worktree as soon as its PR merges
instead of waiting out `retentionDays`. When a PR watch records `merged`, the
next cull pass removes the worktree of the dispatch that owns the PR and of
every dispatch in its follow-up chain that ran on that PR. It checks first:
every dispatch in the chain is finished, the worktree is clean, and its HEAD
is on the remote or is a head the merged PR had. A squash merge that deleted
the branch still counts. A worktree with commits past the PR head is kept and
listed as `kept: unpushed work`. A PR closed without merge releases nothing,
and a trap's worktree is never released. Branches and the dispatch record
stay; `lobstah catch` says `worktree: released on merge (<time>)`. One
`worktree-released` notice per pass lists what went.

Every cull removes a worktree in one step: it moves the folder to
`~/.lobstah/worktrees/.trash`, clears git's record of it, and deletes the
trash in the background. The daemon clears leftover trash when it starts. A
worktree the cull could not remove stays whole, and `logs/cull.log` gets
`cull: kept worktree <id> (<reason>)`. If the failed removal left tracked
files missing, the cull restores them and posts a `worktree-repaired` notice
naming the worktree.

A rebase or repair chore that ends `done` can leave a local merge commit that
is on no remote. Cleanup frees that chore's worktree anyway when it pushed
nothing or when its PR merged or closed. Before cleanup frees any worktree
whose HEAD is on no remote, it writes `refs/lobstah/released/<worktree>` in
the repo's main clone, so the commits stay recoverable with
`git checkout refs/lobstah/released/<worktree>`. Cleanup deletes the ref after
`[cull].releasedRefDays` (default 14).

`lobstah cull` lists each worktree with whether it would be freed or kept and
why: `merged-pr-head`, `on-remote`, `chore-no-push`, `chore-pr-merged`,
`chore-pr-closed` or `finished-dispatch` for freed ones; `live-trap`,
`active-dispatch`, `open-pr`, `within-retention`, `configured-folder`,
`dirty`, `unpushed-work`, `no-upstream` or `unknown-git-state` for kept ones.

Under `minFreeGB` or `cacheMinFreeGB` pressure, cleanup first clears
configured `cacheDirs` in finished checkouts whose PRs only await review,
then in idle traps. If space remains short, clean, fully pushed review-wait
checkouts may be removed. PR and dispatch records and branches stay; the
next round allocates a checkout if the old one is gone. Clearing a reused
checkout's caches makes its next round run setup again. Dirty work, unpushed
commits, live traps, and queued or active chains stay protected.

Doctor and cull previews group retained worktrees by reason and show their
sizes, such as `5 kept for open PRs, 35 GB; 2 dirty, 4 GB`. A disk hold wakes
the helm with elapsed wait time when it starts and every thirty minutes
until space returns.

`lobstah doctor` prints a `disk` row: free space on the worktrees volume, the
limits, the count and age of the worktrees a cull could remove, and any
merged PR's worktree that `releaseOnMerge` kept, with the reason:

```
disk  warn  412.3 GB free on ~/.lobstah/worktrees; minFreeGB 10; retentionDays 14; 3 cullable worktree(s), oldest 9d; releaseOnMerge on; kept: unpushed work (1 worktree(s) of merged PRs: 6a1f0c2e HEAD is not on the remote)
```

## What the daemon gives your liaison for free

- Parallel work that can't collide — worktree per dispatch.
- A crew that survives crashes: dead runners respawn (bounded), wedged ones
  are killed and forked with a nudge, and everything reconciles from disk
  after a reboot.
- An honest six-verb status contract, validated at the write path, so the
  liaison never has to parse prose to know where things stand.

## Configured repo-less traps

Declare one `[traps.<name>]` profile per grounds with `harness`, `surface`
(`claude-desktop` or `terminal`), and `grounds`. `cwd` is an optional existing
plain folder; `maxInstances` defaults to 1. See the configuration reference.
A configured session joins with `lobstah soak --trap <name> --session <own-id>
--wait`. Its identity, inbox, park, stow and ghost history survive without a
git worktree. Forget frees an idle instance and keeps its folder and history.

Route a bounded app or browser step with:

```sh
lobstah dispatch --for trap:desk --grounds fleet --assist <original-id> --brief /tmp/inspection.md
```

The catch stays queued for that profile. The original worker keeps repo and
PR ownership; a terminal child report returns its findings and attachments
to the original dispatch once. Results arriving after the parent ends stay
filed and notify the helm. Configured catches accept `--report` and
`--attach`, rather than PR evidence. Tool approval remains with the harness
Auto reviewer.

`lobstah man throw trap:desk` files one app-start card for an absent Claude
Desktop profile. Open its prefilled Code link on the Mac, confirm the folder
if Claude asks, and send the sign-on instruction. The catch stays queued
until that session signs on and parks. Returning sessions use their saved
app link when available; they are never cold-started in a terminal. Opening
a card is not sign-on. Roster, status, tend and glass show the profile,
grounds, surface, capacity, queued catches and current state. Desk catches
share one host UI lease across grounds; the person's keyboard remains free.

### Conversations with the helm

Glass messages start untriaged and wake `man wait` with `event: thread`, the
conversation id, grounds and text. `man threads [<id>] --grounds <name>` lists
summaries or reads the notes, rounds and referenced cards. Polls carry summaries;
rounds and listed attachments load only when opened. `man ask --report` accepts
both a full key such as `report:helm:fleet:<id>` and its bare form
`helm:fleet:<id>`; work and chore report keys accept the same shorthand.

The helm uses `man triage <id> --as bait|thread`, then keeps `man note <id>
--decided <line> --open <line>` current. Repeat either flag to replace that set of
notes; an empty line clears it. `--link dispatched:<id>|report:<key>|planned:<https-url>|pr:<url>`
adds context; `--link decision:<key>` attaches an existing card. `man ask --thread
<id>` asks on a card; its answer stays on the card and the answer event names the
conversation. `man ask --replace <key>` keeps the replaced card's conversation.
Bait always goes through the helm.

The helm can start a conversation too: `man thread new --title "<title>"
[--detail <summary.md>] [--link <kind:ref>]...` prints its id and glass URL. Use
it for a discussion that spans more than one card or will come back, including
one from chat, with `--detail` summarizing the discussion so far. `--link` takes
the kinds `man note` does. The conversation is unread for the person and waits on
no one. `dispatch --thread <id>` and `send --thread <id>` link the dispatch that
does the work; its card and live state show in the conversation.

`man say <id> "<text>" [--attach <file>]...` writes to the person in the
conversation. The message joins the current round after what the person said
last, marks the conversation unread in the glass, and stops its reminder. The
person's next message wakes `man wait` as before. Use a card when you need an
answer; use `man say` for everything else you would tell the person.

A Slack message arrives the same way while this machine's helm holds the
wharf's seat, through the wharf it mirrors to (`[glass].mirror`), on the
grounds the helm signed on for. A message sent while no helm held the seat
waited on the wharf, for up to 7 days, and arrives when the helm signs on.
Its event says `via: slack`. What the person adds in that Slack thread joins the conversation, and
reopens it if it was resolved. Your words stay in the glass: Slack shows the
person only a link. Each helm response (triage, notes, a card, the outcome)
posts **Updated** with **Open in glass** in the Slack thread, and a dispatch
you link to the conversation posts **Dispatch started** with its link.

Record a chat that remains open with `man discuss "<title>" --said "<exchange>"`,
or append it with `man discuss <id> --said "<exchange>"`. Tell the person it was
recorded. Quick answers in chat need no thread; quick glass answers go on a card
to read. Consider a report or plan at six rounds; further messages stop at 100.

`man resolve <id> --outcome dispatched:<id>|planned:<https-url>|answered|dropped
--note "<outcome>"` closes it. The person can reopen it.

If failed dispatches were replaced, add
`--superseded-by dispatched:<id>|pr:<url>|decision:<key>`. This marks every
currently failed dispatch linked to the thread as superseded, retains its
history, and links the replacement. The thread tracks the replacement and any
other unfinished work; superseded failures no longer hold it open or hand it
back. The dispatch's own failed status stays unchanged. A replacement dispatch
must exist and cannot be one of those failures. This flag runs on the boat that
tracks the thread.

A resolved thread whose linked work is unfinished moves to tracking instead. Its
links are the dispatches it names (`--link dispatched:<id>` or a dispatched
outcome), its cards, its PRs (`man note <id> --link pr:<url>`) and any todo added
with `lobstah todo add "<text>" --thread <id>`, which stays in the todo list.
Tracking threads leave the person's open list for a collapsed Tracking section,
and the thread shows each link read-only: its kind's icon, its title, and its
live state as an icon in a right-hand column, named with its status.
Moving to tracking is quiet: it raises no unread. `man wait` resolves a
tracking thread with a one-line system message once every link is done (a
dispatch done, a card answered or withdrawn, a PR merged, a todo closed). It
returns the thread to the open list, unread, when a link stalls: a dispatch
failed, blocked or waiting on a decision, a PR closed without merging, or an
overdue or stale todo. A message from the person also reopens it. Each new person
message or explicit reopen wakes the helm once. Linking a card never adds a thread
wake: cards keep their own open-cards listing in `man tend` and their dispatch-question reminders.
`man tend` lists every open thread under `open-threads`, after the open
cards, with its short id, title, time since its last update and glass link.
Card answers use their own `decision-answer` event. Discussion threads with no new
message for seven days and no standing card close as dropped; bait and standing
questions remain open. Reads never run this maintenance; the helm wait does.

An open thread quiet for 24 hours, with no unfinished linked dispatch, card, PR
or todo, raises a `thread-stale` notice. `man wait`, `man report` and the Stop
hook deliver it once per quiet spell, naming the thread, its quiet age and the
exact `man resolve` command. A new person or helm activity (including a card
answer) starts a new spell. A pending notice stops applying if the conversation
resumes, closes or gains unfinished work. `man report --peek` leaves it pending.

A conversation reads as one continuous chat: the helm's notes pinned on top
(decided lines with a check, open lines with a question mark), then every
message in order, with the person's messages on the right and the helm's beside
its wheel on the left. Rounds stay in the stored conversation for the helm but
are not shown. Cards, links and triage show inline; the outcome and Reopen sit
at the end. A standing card takes its answer in the conversation, with the same
options, text and files as its modal; opening it shows the modal, with previous
and next over the open cards. A card replaced before it was answered drops out. A conversation opens at its newest message and stays there as
messages arrive, unless you have scrolled up to read.

The glass's Threads page shows one list of conversations as compact decision cards.
Unread responses use the decision highlight; a state icon distinguishes messages
waiting for the helm from conversations waiting for you. A conversation the helm
started says so beside the helm's wheel. Resolved conversations
sit in a collapsed section below. A conversation opens in a full-page sheet over
the list, as a report does; Back returns to Threads. The orange wheel button on
Threads and On deck opens one message composer; the helm classifies
the message. Cards and conversation replies use the same text and attachment
controls. A card from a thread shows that thread's notes above its question.
Phone navigation is On deck, Reviews, Threads, Search and Menu; PRs remain in Menu
with their attention count. Message the helm on a dispatch supplies that dispatch
as context to the same composer. Desktop header navigation keeps PRs visible.
Conversation notes are a compact checklist: open items are unchecked and decided
items are checked. Linked dispatches, reports and known PRs use their usual cards.
Each linked item, cards and plans included, sits beside the icon its kind has
in the glass views.

Wharf grounds support the same conversation commands. The wharf stores phone
attachments as account files and emits the conversation in `man wait` over the
existing wake socket. Thread reads and glass polls write no rows; the wharf's
alarm repeats unanswered messages and closes idle discussions.

Unread helm responses count once per conversation on Threads. Only a helm
message (`man say`) or a new card is a response; triage, notes, links and
resolving update the conversation without one. Opening a conversation or its
card records only the response sequence shown. A later response remains
unread, and a standing card still needs its answer. A resolved conversation is
never unread and sends no notice.

`GET /thread-notices` on a boat and `GET /api/glass/threads/notices` on the wharf
expose one pending subscriber notice per conversation and person, with the latest
response sequence and its link. A new response updates that durable notice.
`thread-seen` and `thread-notice-dismiss` take `id` and `through` on the boat's
requests route; native wharf actions are `threads/<id>/seen` and
`threads/<id>/dismiss-notice`. A read clears notices through that sequence;
dismissing a notice leaves the response unread. Neither action answers a card.
