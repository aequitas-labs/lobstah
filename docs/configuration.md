# Configuration reference

One file: `$LOBSTAH_HOME/config.toml` (default `~/.lobstah/config.toml`),
created with commented examples by `lobstah init`. Pickup reads its own
`[pickup.*]` sections from the same file.

**The one TOML gotcha:** top-level keys (`attentionKinds`, `remindSecs`, …)
must appear **before** the first `[section]` header, or they silently become
keys of that section.

## Top level

| Key | Default | Meaning |
|---|---|---|
| `attentionKinds` | `["question", "decision", "pr:ready", "pr:review", "pr:conflict", "pr:checks"]` | Which kinds `man tend`, the glass, and the desktop pet show. `decision` is a question the helm put to the human with `lobstah man ask`; the glass shows it as a card to answer, and it hides the raw `question` it frames. Without `decision`, framed decisions do not show and raw questions do. `pr:draft`, `landed`, `report`, `review`, `review:rereview`, `published`, and `dispatch-progress` are valid opt-in kinds. Enabling reviews defaults to `review`, `review:rereview`, and `published`. Omit `review:rereview` from an explicit list to silence re-review-only notices on the pet, tend, glass attention and the notify hook; the Reviews page keeps its status and unread marker. Draft and held-decision notices use `review`; posted-review hook events use `published`. `dispatch-progress` (queued too long, stalled, idle while working) always reaches the helm; named here, it also walks on the pet and shows on the glass. An explicit list is used unchanged. Unknown kinds are errors. See the [attention contract](vocabulary.md#attention-contract). |
| `remindSecs` | `900` | An unanswered `needs-decision`/`blocked` re-fires to `man wait`/`man haul` on this interval until answered. A question covered by an unanswered card wakes once; the card holds the human wait. A new worker question still wakes. `0` = report once only. |
| `readySettleSecs` | `600` | `pr:ready` stands after continuously meeting the ready conditions on the same head for this many seconds. Any not-ready observation or new head resets the timer. Each attention read re-evaluates expiry from the persisted start, even without a new forge event. `0` restores immediate ready attention; other `pr:*` kinds are unchanged. |

## `[traps.<name>]` — repo-less workers

A named profile serves exactly one grounds, without git, repo setup or a
worktree. Profiles are separate per grounds. `soak --trap <name> --session
<id>` signs on the current session; `dispatch --for trap:<name>` queues
sticky work for that profile. Configured catches accept reports and files,
not PR evidence. Tool approval stays with the harness Auto reviewer.

```toml
[traps.desk]
harness = "claude"
surface = "claude-desktop"
grounds = "fleet"              # implicit grounds: fleet or its display name home
maxInstances = 1              # live, stowed, ghosted and pending instances
# cwd = "~/Desktop/desk"      # optional existing plain folder, no git required

[traps.ops]
harness = "codex"
surface = "terminal"
terminal = "tmux"             # optional: terminal, iterm or tmux
maxInstances = 1
grounds = "fleet"
```

`harness`, `surface` and `grounds` are required. `claude-desktop` requires
Claude; `terminal` supports Claude and Codex. `maxInstances` defaults to 1
and must be a positive integer. `terminal` is valid only for a terminal
surface. `cwd` must be an existing absolute directory (`~/` expands);
omitting it creates a private folder under
`$LOBSTAH_HOME/trap-workspaces/<grounds>/<profile>/<instance>`. A folder
inside a repo still remains a plain folder for this profile. Unknown keys,
grounds, harnesses and surfaces are config errors naming the key.

Stow and ghost keep the instance and folder. Returning reuses a slot;
`man roster forget` frees an idle instance without deleting its folder,
app session, configuration or catch history. Queued and active work prevent
forgetting. Removing configuration leaves existing catches and identities
intact and prevents new claims. Roster, tend and the glass show each
profile's grounds, surface, capacity and state.

## `[repos.<key>]` — workspace definitions

The descriptor's `repo` field resolves here; the key is what dispatchers name.

| Key | Required | Meaning |
|---|---|---|
| `path` | yes | The git clone worktrees are allocated from (`~/` expands). |
| `trunk` | yes (default `main`) | Branch dispatches start from (`origin/<trunk>`). |
| `origin` | no | Enables clone-on-first-use when `path` doesn't exist. |
| `mergeMethod` | no (`[pickup.github.merge].method`, else `squash`) | How the glass's Merge when green merges this repo's PRs: `merge`, `squash` or `rebase`. A request keeps the method it was asked with. |
| `reviewTool` | no (`"github"`) | Destination for PR links in the glass and PR pet clicks, independent of `[pet].open`: `github`, `graphite`, `linear` (browser: `https://linear.review/{owner}/{repo}/pull/{number}`), `linear-app` (Linear desktop app: `linear://review/{owner}/{repo}/pull/{number}`), or an HTTPS template containing `{owner}`, `{repo}`, and `{number}`. Example: `"https://review.example/{owner}/{repo}/{number}"`. The configured `origin` (else the checkout's git origin) identifies the repo; canonical GitHub URLs remain the watch identity. Linear reviews require its GitHub integration; `linear-app` also requires the installed app. Custom templates remain HTTPS-only. |
| `setup` | no | Commands run in each fresh worktree, in order (e.g. `["pnpm install"]`). A follow-up that reuses its origin's worktree does not run them again unless a lockfile at the worktree root (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `Cargo.lock`, `go.sum`, and others) or the commands changed since they last ran there. |
| `caches` | no | Cache limits, e.g. `[{ path = ".turbo/cache", maxGB = 10, maxDays = 7 }]`. Each path is a repo-relative folder without `..`, globs or Git metadata. Applies separately to the main checkout and every lobstah worktree. Once a day, remove files older than `maxDays` by access time, then the least recently accessed files until usage is at most `maxGB` (GiB). Both limits must be positive numbers. Symlinks are preserved. Checkouts with running processes are skipped; cleanup also skips when process inspection is unavailable. Probe failures are logged once per change and shown in `lobstah doctor`. `cull` previews bytes per repo, `cull --apply` trims immediately, and `doctor` reports caches over either limit. |
| `cacheDirs` | no | Disposable cache-directory globs relative to linked worktrees, e.g. `["apps/*/.next/cache", ".temp/*DerivedData*"]`. No absolute paths or `..`; symlinks, Git metadata and matches containing tracked files are preserved. Cleared on sign-off or terminal dispatch reports, and in idle traps or finished PR checkouts waiting only for review under disk pressure. Omit to disable. |
| `scratch` | no | Repo-relative paths (e.g. `["tmp", ".cache"]`) whose untracked files do not count as uncommitted changes when a follow-up decides whether to reuse its origin's worktree. Tracked changes anywhere, and untracked files elsewhere, still do. |
| `ignoreDirty` | no | Regenerated files or directories whose tracked and untracked changes do not prevent cull or disk cleanup, e.g. `["apps/design/generated.ts", "build/"]`. Exact repo-relative paths, using `/`; a directory includes its descendants. No globs, absolute paths, `..` or Git metadata. Changes at these paths can be discarded when a worktree is removed. Other edits and unpublished commits still protect the checkout. This does not change follow-up reuse. |
| `generated` | no | Globs for regenerated tracked files, e.g. `["apps/design/lib/*.generated.ts", "apps/design/public/prototypes/**/*.html"]`. `*` matches within one path segment and `**` across segments. When a worktree's only changes are tracked files matching these globs, `lobstah cull` treats it as clean, so age, open PRs and unpushed commits decide whether it goes. Before removing it, cull saves only the diff, as `changes.patch` in an archive under `<git common dir>/lobstah/archives/`. Untracked files still protect the worktree. |
| `rebuildDirs` | no (`["node_modules", ".next", ".turbo", "dist", ".gradle", "*DerivedData"]`) | Names of rebuildable output directories that `lobstah cull` strips from idle worktrees it keeps. A name may use `*`, but not `/`. Only Git-ignored directories are stripped. A worktree is idle when no running process has its working directory inside it and no live trap or queued or active dispatch owns it. The dry run shows the bytes it would free; `--apply` removes the directories, keeps the worktree, and makes the next reuse run `setup` again. `[]` turns stripping off for this repo. |
| `env` | no | Environment merged into every dispatch for this repo. |
| `pickup` | no (`false`) | Opt this repo into `[pickup.github]` multi-repo mode. Explicit per repo — nothing becomes pickable by being configured. |
| `pushEarly`, `draftPr`, `checkpointOnStop` | no (inherit `[limits]`) | Override remote preservation for this repo's headless dispatches. |
| `poolKeep` | no | Extra gitignore-style patterns a pool reset keeps (e.g. `["apps/ios/DerivedData/"]`), on top of the built-in keep list. See [`[pools.<name>]`](#poolsname--warm-worktrees-for-headless-dispatches). |
| `traps` | unlimited | Non-negative whole number: maximum traps in use for this repo: signed on and listening, free or busy, plus those starting. Stowed and ghosted traps don't count; `man tend`, the status roster line and the glass's Settings show them beside the count as `+K stowed/ghosted`, and name a ghosted trap whose session is still open so you can end it. `dispatch --trap-any` reuses a free live trap, then, below the cap, brings a safely returnable stowed or ghosted trap back or creates one; at the cap it queues for the first suitable free trap, never headless. The helm's dispatches with no `--for` act as `--trap-any`; `--headless` runs a one-off on a headless worker instead. A trap coming back takes a slot like a new one: `man throw <trap>` and `man throw --new` refuse at the cap, and `--new` requires `--reason` when reusable traps exist, including `--dry-run`. Lowering the cap never stows or forgets traps: `man tend` shows in use against the cap, and stowing a trap frees its slot. |
| `humanGateChecks` | no | Check names that fail until a person approves the change (e.g. `["owner approval"]`). `*` matches any run of characters. On a PR of a dispatch in this repo, a failed human gate never starts a PR repair or a CI-fix continuation. A PR whose only failing checks are human gates shows `repair.status: waiting` with `heldBy: human-gate`. A worker adds gates for one PR with `lobstah report --human-gate <check>`. |

`[repos.<key>.harness]` — per-repo harness defaults: `default` (`claude` \|
`codex`), `model`, `effort`, `permissionMode`.

`permissionMode` is the mode a thrown trap starts in, cold, resumed, or
fresh: `auto` (the default when unset), `bypass` (also `bypassPermissions`),
or another Claude Code mode (`default`, `acceptEdits`, `plan`, `dontAsk`).
Set it in `[harness]` or `[repos.<key>.harness]` for either harness, or in
`[harness.codex]`, `[harness.claude]`, `[repos.<key>.harness.codex]` or
`[repos.<key>.harness.claude]` for one harness. Precedence, highest first:
`man throw --bypass`, roster profile `permissionMode`, repo + harness, repo,
global + harness, global, then `auto`. A roster harness override selects
that harness's defaults. Auto is Claude Code `--permission-mode auto` and
Codex `--approve-for-me`; bypass is Claude Code
`--dangerously-skip-permissions` and Codex
`--dangerously-bypass-approvals-and-sandbox`. Any other value is a config
error, including in a harness-specific table.

```toml
[harness]
permissionMode = "auto"       # fallback for every repo and harness

[harness.codex]
permissionMode = "bypass"

[harness.claude]
permissionMode = "auto"

[repos.web.harness]
permissionMode = "default"    # web overrides both global harness defaults

[repos.web.harness.codex]
permissionMode = "auto"       # web's Codex traps override the repo default
```

`effort` reaches both harnesses: Claude as its effort level (`low`, `medium`,
`high`, `xhigh`, `max`), Codex as `model_reasoning_effort`. Set it for Claude
rather than relying on the default — left unset, a Claude session takes
`effortLevel` from the host's settings files, including the user's own
`~/.claude/settings.json`.

`[repos.<key>.hooks.brief]` — this repo's brief hooks: markdown appended
after the global [`[hooks.brief]`](#hooks--notify-commands-and-brief-hooks)
text, with the same keys.

```toml
[repos.web.hooks.brief]
all = "Before you report done, run the repo's PR refresh (`/pr-refresh`)."
checks = "Run `pnpm test:ci` before you push."
prReview = "Check that every migration is reversible."
```

`lobstah repos add <path> [--pickup]` detects and appends a block (origin,
default branch from `origin/HEAD`, setup from the lockfile); `lobstah init
--scan <dir>...` does the same for every git repo found under the given
roots. Both append text — hand-written comments survive.

## `[hooks]` — notify commands and brief hooks

What lobstah runs, and what it appends to the briefs it writes. No old key
is read: each refuses to load and names its new place (see the CHANGELOG).

`[hooks.notify]` — the daemon's notifier.

| Key | Default | Meaning |
|---|---|---|
| `command` | — | Exec'd by the daemon on wake-worthy status transitions with `LOBSTAH_ID`, `LOBSTAH_LANE`, `LOBSTAH_VERB`, `LOBSTAH_NOTE`, `LOBSTAH_AT` in the environment. Fire-and-forget; point it at ntfy, a Slack helper, anything. |
| `verbs` | `["needs-decision", "blocked", "paused", "done", "failed"]` | Which verbs fire `command`. |

`[hooks.pickupNotify]` — pick's notifier: `command`, exec'd on
tracker-report transitions with `LOBSTAH_KEY`, `LOBSTAH_UUID`,
`LOBSTAH_VERB`, `LOBSTAH_NOTE`, `LOBSTAH_PR_URL`.

`[hooks.brief]` — markdown appended to every brief lobstah writes, per kind,
for every repo. A repo's `[repos.<key>.hooks.brief]` text comes after it.
Each value is a string; lobstah appends it as written and does not read it.
In each brief: the global kind's text, the global `all`, then the repo's
kind and `all`.

| Key | Appended to |
|---|---|
| `issue` | A Linear or GitHub issue job. |
| `conflict` | A daemon repair of a PR with a merge conflict. |
| `checks` | A daemon repair of a PR with failing checks. |
| `review` | A daemon repair of a PR with requested changes, and a pickup review-feedback round. |
| `ciFix` | A CI-fix continuation a PR watch forks. |
| `rebase` | A rebase chore from pickup's merge loop. |
| `prReview` | A review-request draft job ([pickup.md](pickup.md), "Review requests"): your own review rules go here. |
| `all` | Every kind above, after that kind's own text. |

```toml
[hooks.notify]
command = 'ntfy pub my-topic "$LOBSTAH_VERB $LOBSTAH_ID: $LOBSTAH_NOTE"'

[hooks.brief]
prReview = """
Flag any change without a test.
Call out migrations that are not reversible.
"""
```

## `[harness]` — global harness defaults

Same four keys as the per-repo block. Precedence for every harness setting:
**descriptor > repo > global > adapter default.**

### `[harness.codex]` — headless Codex

These settings affect SDK and `codex exec` jobs only. Interactive traps keep
using their existing model and permission settings. These settings also work in
`[repos.<key>.harness.codex]`; repo settings override global settings.

| Key | Default | Meaning |
|---|---|---|
| `headless_sandbox` | `"workspace-write"` | `"workspace-write"` allows the checkout and lobstah reporting directory. `"danger-full-access"` disables the sandbox and approval prompts, allowing network access and writes outside the checkout, including tool caches and `~/.ume`. |
| `headless_model` | unset | Model for headless Codex jobs. An explicit dispatch model wins, then the repo headless model, global headless model, and ordinary repo/global model defaults. Must be a non-empty string. |
| `cli_path` | `which codex` | Executable path for headless Codex jobs, including SDK runs. A repo value overrides the global value. Relative paths resolve from the job's working directory. If unset and no Codex is on PATH, lobstah warns and uses the bundled CLI, which may support fewer models. An invalid explicit path fails the job. |

```toml
[harness.codex]
headless_sandbox = "danger-full-access"
headless_model = "gpt-6.1-sol"
```

Headless Codex uses a lobstah-managed `CODEX_HOME` with inherited auth and
an isolated config. Interactive MCP servers and session/Stop hooks are not
loaded; the runner handles reports, waits, and job completion.

## `[limits]`

| Key | Default | Meaning |
|---|---|---|
| `maxConcurrent` | `2` | Headless work-lane runners the daemon may run at once. Trap-claimed catches use their own sessions and do not spend these slots. A dispatch whose worker reported `done` or `failed` does not spend a slot, even while its runner is still exiting. A dispatch whose worker reported `paused`, or whose unanswered question reached `questionWaitSecs`, is parked: its runner ends the session and exits, and it spends no slot. An operator message, or the time given with `--until`, wakes it into the same session when a slot is free; a waking dispatch takes the slot before queued work. `man tend`, `daemon status`, `doctor`, and the glass list parked dispatches. |
| `choreConcurrent` | `1` | Headless chore-lane runner ceiling (rebases and other machine-originated runs). |
| `wedgeThresholdSecs` | `600` | No tool activity for this long while alive = wedged → killed and forked with a nudge. Also the age past which `status`, `ls`, `man tend`, and the glass show a dispatch's activity line as stale. |
| `maxRestartAttempts` | `2` | Bounded restart ladder for dead and wedged runners. |
| `wallClockSecs` | `3600` | Initial active-work window. Progress extends it, up to `maxWallClockSecs`; time paused with `report paused --waiting-on`, or waiting on an unanswered `needs-decision` / `blocked` report, does not count. A terminal send, glass answer, or matched human PR reply starts the clock again. |
| `questionWaitSecs` | `86400` | An unanswered `needs-decision` or `blocked` report parks after this many seconds. The question stays visible as `parked: no answer in 24h`; no failure is recorded. The headless session remains resumable and holds no slot. A trap releases its claim. A late answer resumes the same dispatch when its runner slot or trap is free. `0` parks immediately. |
| `slotMaxAgeSecs` | `2700` | A headless work or chore runner that has held its slot this long, with its process alive and no note, tool activity or runner event in that time, wakes the helm once. The notice names the dispatch, its age, and `lobstah status` / `lobstah cancel` as the remedy. Queued work behind a healthy runner stays quiet. `0` disables. |
| `maxWallClockSecs` | `4 × wallClockSecs` | Hard active-work ceiling across restarts. |
| `pushEarly` | `true` | For a new chain, push each new committed HEAD to its non-trunk branch on `origin` within 10 seconds. A rejected push is noted and retried only after HEAD moves. A follow-up whose chain already has a PR, and a dispatch whose descriptor names a PR (a repair, a rebase chore, or `lobstah dispatch --pr <url|number>`), does not push automatically; its worker pushes to the existing PR's head branch. A brief that only mentions a PR in prose does not name it: dispatch with `--pr` (`dispatch` warns when the brief names a PR of the repo without it). |
| `draftPr` | `true` | For a new chain, wait until the worker stops and allow up to 30 seconds after the last push for its PR report. If no PR was reported, adopt an open PR from any pushed branch before opening a fallback draft titled `lobstah <short id>` when `gh` is available. A later report with the real PR closes the placeholder and moves its watch. A follow-up with a chain PR, and a dispatch whose descriptor names a PR (`--pr`), keeps that PR and its watch; it does not open another. |
| `checkpointOnStop` | `true` | Before a nonterminal stop, checkpoint eligible tracked and untracked files. A new chain then pushes; a follow-up with a chain PR leaves the checkpoint local for its worker to push. Ignored files and secret/build denylist paths are excluded. Set all three switches to `false` for prior runner behavior. |

A runner extends its active-work window when a fresh activity event or new HEAD
shows progress at the boundary. The elapsed budget and current window are
persisted across restarts; a pause with `--waiting-on` does not spend active
time. At the hard ceiling, the status verb remains `failed` for compatibility,
but its note starts `budget:` and tells the man what work was saved and to
send a continuation.
| `backgroundWaitSecs` | `1800` | A turn that ends without a report is held open this long while background work the worker started is still running (a push behind a slow pre-push gate); the harness wakes the worker when it settles. Heartbeats keep the wedge detector off the wait. Keep it below `wallClockSecs`, which still ends the run. |
| `exitGraceSecs` | `30` | After the worker reports `done` or `failed` at the end of a turn, the runner ends the session and waits this long for the harness to close its event stream. If the stream is still open, the runner kills the harness, then stops every process the runner started (its process group on Linux and macOS, its process tree on Windows), and finishes. The report stands: the status stays `done` or `failed`, and evidence records `harnessStopped` with how many seconds after the report the harness was stopped. When the stream closes in time, the runner stops any background processes the harness left running on its way out. |
| `choreRetentionDays` | `7` (deprecated) | Accepted for compatibility. Completed chores use `recordRetentionDays`; this setting no longer removes their history. Review chores still release a clean, published checkout when they finish. |
| `runRetentionDays` | `14` (deprecated) | Accepted for compatibility. Run cards, output, state and proposed scripts use `recordRetentionDays`. |
| `attachmentMaxBytes` | `26214400` (25 MiB) | Maximum size of each file supplied with repeatable `dispatch --attach`, `send --attach`, or a decision answer. Picked files and images pasted into a glass answer box use this limit. |
| `retentionDays` | `0` (off) | Remove finished worktrees older than this many days, keeping branches and records. Open PRs, queued and active work, configured folders and live traps are kept. Orphaned worktrees require Git proof that they are clean and published. At most hourly, a detached worker drains the backlog, oldest first; claims continue during cleanup. `lobstah cull --older-than` also changes only the worktree window. |
| `recordRetentionDays` | `30` | Keep finished dispatches, chore records, state (including notes and attachments), answered or withdrawn cards, run history, reports, closed PR records, orphaned acks and question releases online for this many days. `0` keeps records online indefinitely. After the window, cleanup saves and verifies a compressed archive before removing the online files. Queued or active work, open PR dispatches and unanswered cards stay online. Archives have no automatic expiry. |
| `releaseOnMerge` | `false` (off) | When a PR watch records `merged` for a PR, the daemon's next cull pass removes the worktree of the dispatch that owns the PR, and of every dispatch in its follow-up chain that ran on that PR (its own worktree or a shared one). It uses the retention cull's removal path and detached worker, with the same hourly throttle and no count limit, and runs even when `retentionDays` is `0`. It releases a worktree only when every dispatch in the chain is finished (done or failed) and none is queued or active, `git status --porcelain` is empty, and HEAD is on a remote branch after a fetch or is a head the merged PR had (a squash merge that deleted the branch still counts). A finished chore's worktree is released even with commits on no remote when the chore pushed nothing or its PR merged or closed; those commits stay under `refs/lobstah/released/<worktree>` for `[cull].releasedRefDays`. Otherwise it keeps the worktree, records why, and `lobstah doctor`'s `disk` row shows `kept: unpushed work`; the next pass checks again. Uncommitted changes and unpushed commits are never deleted. A PR closed without merge releases nothing. A trap's worktree is never released. Branches (local and remote), `done/` entries, state, and evidence are kept; `lobstah catch` prints `worktree: released on merge (<time>)`. One `worktree-released` notice per pass lists what was released. |
| `reuseWorktree` | `true` | A follow-up (`--follow-up <id>`) runs in the worktree of the newest dispatch in its chain whose worktree still exists, on the branch and HEAD where that dispatch stopped. Trunk is fetched; `setup` runs again if a lockfile changed or disk-pressure cleanup cleared its caches. It reuses only when the worktree is clean (untracked files under the repo's `scratch` paths excepted), belongs to the same repo, and no other dispatch runs in it; otherwise it allocates a fresh worktree as usual. A dirty worktree is never cleaned or reset. The first status note says which: `reusing worktree of <origin>` or `fresh worktree (<reason>)`. A lock file in the worktree's git dir (`lobstah.lock`) keeps a second runner out; a lock whose dispatch has finished is stale. A shared worktree is kept by the cull and the free-space guard while any dispatch in the chain is queued or active, and it ages from the newest dispatch that used it. `false` allocates a fresh worktree for every dispatch. Headless dispatches only: a trap works in its own worktree. |
| `minFreeGB` | `0` (off) | Free space the worktrees volume (`~/.lobstah/worktrees`) must have before the daemon claims work, because each claim creates a worktree (1 to 8 GB). Below the limit, the daemon schedules its background cull worker to remove finished worktrees, oldest first, until the limit is met or none are left (this runs even when `retentionDays` is `0`; live worktrees and PRs needing work are kept; a clean, fully pushed checkout waiting only for review can be removed after its caches; branches and dispatch records stay). If space is still short, the work stays in the queue and is not failed: `man tend` and the glass show it as `held: 3.2 GB free, needs 10 GB`. The daemon checks again on every tick. A `disk-held` notice wakes the helm with elapsed hold time at the start and every thirty minutes; one `disk-cleared` notice marks its end. Suggested: `10`. |
| `cacheMinFreeGB` | `50` | Below this free space, first clear opted-in `cacheDirs` in finished checkouts whose PRs only await review, then idle traps, biggest first in each group. If space is still short, remove clean, fully pushed review-wait checkouts; records and branches stay for the next round. Uses at least `minFreeGB`; `0` disables the cache threshold but `minFreeGB` still applies. Pressure cleanup clears each trap at most once per hour unless free space is below `minFreeGB`. It posts a notice only when it recovers at least 1 GB or free space is below `minFreeGB` before or after cleanup; smaller recoveries are logged only. Working traps are preserved; paused traps qualify. `lobstah cull` previews clearable cache space. Doctor and cull previews group retained worktrees by reason and show their sizes. Disk holds wake the helm with elapsed wait time when they start and every thirty minutes until cleared. |

### Read or restore archived records

Cleanup saves standard `.tar.gz` bundles under `~/.lobstah/archive/` (or
`$LOBSTAH_HOME/archive/`). Small JSON receipts in `archive/index/` list each
record's key, bundle filename, paths and archive time. Glass threads show the
work's kind and **Archived**; a record removed before archival was available
shows **Removed**. Worktrees and their caches are not archived.

Find a receipt by its key, then list or read its bundle without restoring:

```sh
rg -l 'work:<dispatch-id>' ~/.lobstah/archive/index/
cat ~/.lobstah/archive/index/<receipt>.json
tar -tzf ~/.lobstah/archive/<bundle>.tar.gz
tar -xOzf ~/.lobstah/archive/<bundle>.tar.gz done/<dispatch-id>/descriptor.json
```

To restore, stop the daemon, extract into an empty staging directory, and copy
the needed paths back into `~/.lobstah/`. Preserve existing files: a bundle can
hold several records, and run attempts may have been archived in earlier bundles.
Use each receipt's path list to find those bundles. Start the daemon after the
copy; increase `recordRetentionDays` first if the restored records should stay
online. Archives remain available after restoration. An archive failure keeps
the online records and is reported in the cleanup log.

```sh
mkdir /tmp/lobstah-restore
tar -xzf ~/.lobstah/archive/<bundle>.tar.gz -C /tmp/lobstah-restore
```

## `[soak]` — soaking sessions (`lobstah soak`)

| Key | Default | Meaning |
|---|---|---|
| `codexStartSecs` | `600` | Seconds a Codex throw waits for sign-on and first park, counted from when its terminal opens and not while the machine sleeps. Positive whole number; `man throw --timeout` overrides it. Other harnesses default to 180 seconds. A Codex timeout keeps its ticket valid for late sign-on and fences a duplicate launch; `stow --wt <trap>` withdraws it before retrying. |
| `swapOnLimit` | `false` | Automatically move a limited repo trap's current catch to the other available harness in the same worktree, preserving its brief, progress and unread inbox. The old writer must stop first. Without this setting, use `lobstah swap <id> --harness codex` or wait for the provider's reset. |
| `idleStowMins` | `60` | After this many minutes parked with no dispatch or messages, sign off normally, keep the worktree, and end the harness session. Paused dispatches keep their session. Quiet soak deadlines renew without waking the model. `0` disables auto-stow. Nonnegative whole number. |
| `deferSecs` | `90` | A soaking session whose park heartbeat is this fresh holds unaddressed matching bait — the daemon waits instead of spawning. Addressed bait (`--for session:<id>`) waits regardless, until the registration is gone. |
| `claimIdleNoticeSecs` | `180` | Grace period after a trap claims a dispatch before the daemon raises a `trap-claim-idle` notice if the worker has not reported. Fresh park or tool heartbeats do not acknowledge delivery. The notice does not release the claim; the original brief is re-delivered at the trap's next park, including after it resumes under a new session id. |
| `codexClaimWakeSecs` | `120` | After a Codex trap claims a dispatch and hasn't reported, the daemon wakes its session once: a turn on Codex's shared server, or a prompt typed into its tmux pane when that pane shows Codex's idle prompt. It tells the trap to run `soak --wait` in the foreground to receive the brief. A Codex session that ended its turn while its listener ran in the background never sees the brief otherwise. A cancel requested before the first report finalizes the dispatch at once. Positive whole number. |
| `codexClaimReleaseSecs` | `600` | How long after that wake a still-silent Codex trap keeps the claim. Then the dispatch goes back to the queue and the helm gets one `trap-claim-released` notice. Positive whole number. |
| `acceptWharfStarts` | `false` | Opt this boat into helm-authorized trap start requests from the hosted glass. The daemon starts only its configured harness in a configured repo, refuses unknown repos, and never starts an expired request. Manual hosted `soak` and `man throw --new --repo` also use the daemon broker; traps receive only dispatch-scoped tokens. |
| `ttlSecs` | `1800` | Heartbeat age past which a registration is a ghost trap: the sweep removes it and requeues an unfinished catch, finalizes done/failed in `done/`, or finalizes a cancelled catch as failed. A fresh `lobstah report` or beat counts as liveness. If the daemon's own tick gap exceeds this TTL, it grants a full TTL after resume before sweeping any traps. |
| `beat` | `true` | The post-tool hook (`lobstah soak beat`) refreshes a soaking session's liveness and writes its catch's activity, at most once per 30 seconds per trap. With `false` the hook does nothing, and a trap's liveness comes from its reports and its park only. |
| `signOffGraceSecs` | `600` | After a trap signs off, its address is held this long: messages to it wait for a re-soak of the same worktree instead of bouncing, `send` to it queues with a warning, and work addressed to it raises no `bait-orphaned` notice. After the grace the daemon bounces the held messages. `0` bounces at sign-off. |
| `codexRemoteControl` | `false` | Start every Codex trap on Codex's shared app-server, so a paired phone can drive it, as `man throw --remote-control` does for one. It covers scheduled and batch throws, and saves hook and folder trust in `~/.codex/config.toml`. See [Codex](harness/codex.md). |
| `codexPluginHooks` | `"skip"` | What a Codex trap does when Codex stops it at **Hooks need review** for another plugin's new or changed hooks. `"skip"` presses Esc there in tmux, so the trap starts without those hooks. `"ask"` leaves the review to you. `"trust"` trusts them at their current hash. With `"skip"` and `"ask"`, the helm gets a notice that names the plugin. See [Codex](harness/codex.md#another-plugins-hooks). |
| `terminal` | unset | The terminal app a thrown trap opens in: `terminal` (Terminal.app) or `iterm` (iTerm2). A trap's roster profile (`man roster set <trap> --terminal`) overrides it. Unset, `man throw` uses the app the trap last signed on from, else Terminal.app. `man throw` opens the trap's session there through AppleScript (macOS only); the app needs Automation permission for the terminal that runs `man throw`. |
| `pausedTtlSecs` | `86400` (24 hours) | A trap whose catch last reported `paused` is kept out of the ghost sweep this long after the report. `report paused --until <iso|duration>` sets the expiry instead. After it, the sweep removes the trap as usual, and the notice says the pause expired. |

## `[codex]` — lobstah's Codex plugin

| Key | Default | Meaning |
| --- | --- | --- |
| `trustHooksOnUpgrade` | unset | `true` trusts lobstah's own Codex hooks again after its Codex plugin changes. The daemon updates only lobstah's entries in `~/.codex/config.toml`, after a backup beside it, and re-throws Codex traps in their own terminal: idle ones at once, busy ones when their catch ends. `false` leaves trust to you and sends the `codex-hooks-stale` notice. Unset, `lobstah init`, `lobstah upgrade` and `lobstah daemon restart` ask once in a terminal. With it on, `lobstah upgrade` does this at once. Daily automatic upgrades leave running traps on their loaded plugin until their next session start. See [Codex](harness/codex.md). |

## `[heavy]` — the machine's line for heavy commands (`lobstah heavy`)

Wrap full suites, builds and pushes in `lobstah heavy -- <command>`;
lobstah decides when they run. It admits a command when host CPU busy over the
last 30 seconds is below the configured threshold and memory pressure is normal.
If the memory probe fails, commands can still start under the running cap, CPU
threshold and spacing rules. `lobstah doctor` shows the probe failure and reason.
Starts are at least 30 seconds apart. One line covers every repo on the machine.
Each process manages its own place in `~/.lobstah/heavy/`, so the line doesn't
depend on the daemon. A cold start collects 30 seconds of CPU samples first.
With no command, `lobstah heavy` shows the line. `lobstah heavy --history` shows
30 days of wait, duration and host CPU measurements; add `--json` for data.

| Key | Default | Meaning |
|---|---|---|
| `cpuBusyPercent` | `70` | Host CPU busy threshold, measured from CPU ticks across all cores over 30 seconds. Admission waits while busy is at or above this percentage. |
| `maxRunning` | `8` | Safety cap on commands still running, including commands past their time limit. |
| `workers` | `"auto"` | Test workers per run, set as `VITEST_MAX_WORKERS`, `VITEST_MAX_FORKS` and `VITEST_MAX_THREADS` unless already set. `auto` is a third of the cores, at least 2. |
| `holdLimitMins` | `45` | Active minutes before a command raises an over-limit notice. It keeps running and counts against `maxRunning` until it ends. Sleep doesn't count. |
| `lineNoticeMins` | `30` | How long the oldest waiter waits before a quiet notice. |

Soak, worktree creation and pool warm-up set a linked worktree's `core.hooksPath`
to a shim in `~/.lobstah/heavy/hooks`, which runs the repo's real hook unchanged. Its
`pre-push` waits for admission first, but only in a lobstah worktree, in an agent
session, and when the repo has a real hook. A push already wrapped in
`lobstah heavy` reuses its admission. A person's push never waits. This
isn't applied on Windows.

`[heavy.repos.<key>]` names pushes the repo's hook handles cheaply, so its shim
can run them without waiting for admission. The hook still runs in full, so a
wrong setting costs only some load.

```toml
[heavy.repos.homebase]
lightRefs = ["refs/heads/pr-evidence"]  # remote refs
lightPaths = ["apps/design/"]           # every changed file is under one of these
reminders = ["pnpm test:e2e"]           # this repo's own heavy commands
```

A trap or worker on a dispatch that runs a known heavy command outside the line
gets one line of context, once per dispatch for each command. It approves
nothing and blocks nothing, and that run isn't queued.

`lobstah heavy`, `man tend` and the glass show the line. The CLI shows CPU busy
and memory pressure. Waiting doesn't count as needing attention. A long line is
one quiet notice, `heavy-line-long`, once until the line empties. A command over its limit
is one `heavy-over-limit` notice per ticket, which wakes the helm because
something may be stuck. Joining, starting and finishing post nothing.

The line never kills or fails a command. If the line itself fails, the command
runs without admission and prints one line. A waiter removed from the line because
its trap or dispatch stopped exits 75 having run nothing. `--bg` returns at once
and posts the exit code, log path and last lines to the dispatch's inbox.

## `[helm]` — the orchestrator seat (`lobstah man helm`)

| Key | Default | Meaning |
|---|---|---|
| `ttlSecs` | `1800` | Heartbeat age past which a helm registration is stale: the next `man helm` claims it without `--take`. The park and `man brief` heartbeat it. |
| `reportSecs` | `900` | Minimum seconds between park-delivered digests for a helm session. The digest is also change-gated — quiet grounds deliver nothing regardless of cadence. |
| `timezone` | system timezone | IANA timezone (e.g. `America/New_York`) for daily goals, for reading todo times, and for when a done todo leaves `man tend` and the glass. A day starts at 04:00 local. |
| `queuedNoticeSecs` | `180` | Queued age before a dispatch-progress notice wakes the helm when nothing is running in that lane. Work addressed to a busy signed-on trap waits quietly; work addressed to an absent trap still raises attention. `man tend` and `status <id>` show running capacity and the number ahead while a dispatch waits its turn. Active workers keep their own stalled notices. The pet and the glass show it only when `attentionKinds` names `dispatch-progress`. `0` disables. Reminders back off at 15, 45, 105… minutes after the threshold; claim clears the condition. |
| `choreQueuedNoticeSecs` | `1800` | Legacy setting, accepted for compatibility. Queued chores stay quiet while a chore is running, regardless of queue age. |
| `stalledNoticeSecs` | `1200` | Silence since both a claimed dispatch's last activity and note before dispatch-progress attention. The same reminder backoff applies; activity or a note clears it. Paused, needs-decision and blocked workers use their existing paths. `0` disables. |
| `idleWorkingNoticeSecs` | `60` | Explicitly idle trap whose last report is working: wake the helm with its full note. A live session-owned background wait exempts it. Tool activity or a new report clears it; reminders use the same backoff. `0` disables. |
| `armGraceSecs` | `5` | Arm mode: when work is in flight and no live watcher is registered, the Stop hook polls this long for one before blocking — a `man wait` (or `soak --wait`) backgrounded just before the turn ended is usually still starting. A stale registration gets the same window. |
| `todoStaleDays` | `3` | Open helm todos with no due time and older than this many days are stale and require a todo/goals pass. `0` disables staleness. |
| `passIntervalSecs` | `7200` | Maximum seconds between delivered todo/goals passes. `0` disables only this interval; a new goals day or newly stale todo still makes a pass due. |
| `briefTodoLimit` | `5` | Maximum unscheduled open todos in the session-start brief, oldest first; the remainder is counted. `0` shows only their count. Overdue todos always show and use up the limit. Future and snoozed todos always stay listed with their due times, outside the limit. |
| `goalsNudgeSecs` | `7200` | Minimum seconds between capped goals lines on `man wait` timeout digests, per helm session; resets at the goals-day boundary. `0` disables. |
| `chat` | `"full"` | Default chat detail: `"full"` or `"brief"`. Brief mode points at cards instead of repeating detail and keeps routine wakes quiet. `lobstah man chat brief\|full [--grounds <name>]` or glass Settings overrides it for that grounds' signed-on helm, effective next turn, without a restart or config edit. The override stays with the seat on re-sign/takeover and ends when relieved. |

A todo/goals pass is due on the first helm sign-on or wait of a goals day
(04:00 local), after the interval, or when a todo becomes stale. When due,
sign-on, the Stop hook, and quiet `man wait` timeouts print the full open todo
list (stale first) and today's goals with their done states, using the same
renderers as `lobstah todo ls` and `lobstah goals`. Showing those details records
the pass automatically; there is no extra command. The Stop hook blocks once to
deliver the details. Previews (`man wait --peek`), `todo ls`, and `goals` stay
read-only. A delivery acknowledges current stale todo versions; new stale
versions stand again. Glass shows the last pass age beside goals and todos.

## `[wait]` — quiet helm and trap waiters

| Key | Default | Meaning |
|-----|---------|---------|
| `baseTimeoutSecs` | `900` | Initial idle timeout for `man wait`, `soak --wait` and Stop-hook parks, local or on a wharf. A positive `--timeout` overrides the base for that invocation, not the adaptive backoff. |
| `baseRepeats` | `3` | Consecutive empty timeouts at the base before doubling on each subsequent wait. |
| `maxTimeoutSecs` | `14400` | Idle timeout cap (4 hours), at least the base. All three settings are positive whole numbers. |

The defaults wait 900, 900, 900, 1800, 3600, 7200, then 14400 seconds.
History is stored per session across re-arms. An event or user prompt resets
that session; routine writes and unchanged reminders do not. A prompt the
harness injects when a background task finishes (a `<task-notification>`,
which is how a backgrounded `man wait` or `soak --wait` ending quietly comes
back) is not a user prompt and does not reset. Already-armed
waiters adopt a fresh base deadline on their next poll. Polling and liveness
heartbeats keep their usual cadence, so events still wake immediately.
`--peek` and zero-time trap probes do not advance the backoff.
For a cap longer than four hours, use a foreground waiter or increase the
harness's blocking Stop-hook timeout too.

## `[glass]` — the spyglass

| Key | Default | Meaning |
|---|---|---|
| `port` | `4949` | Localhost port for the glass. `LOBSTAH_GLASS_PORT` takes precedence. |
| `mirror` | unset | A wharf in `[wharves]` that shows this machine's glass on its hosted glass. The fleet stays on its local grounds. The daemon keeps one socket open to it and sends the glass snapshot (never the page token) within two seconds of a change while a hosted glass is open, and nothing while none is. It carries out on this glass, over loopback, the reads and writes a person makes there, except ↗ Open. It also tells the wharf this machine's local grounds, so a Slack message for one of them opens a helm thread here (see [man.md](man.md)). It restates those grounds' standing cards on the same socket, so they reach Slack, and applies the answers given there, including a drafted review a person confirms in Slack (with `[reviews]` on); `remoteAnswers = false` on the wharf keeps Allow and review posts to this glass. A card it has not restated for 7 days leaves Slack and the hosted glass. Enroll with `lobstah wharf login --wharf <name> --mirror` (mirror and read access only), or add `--attention` so this Mac's pet also walks every other mirror boat's items, then `lobstah daemon restart`; `lobstah wharf whoami --wharf <name>` and `lobstah doctor` show whether the mirror is running and connected. Unset, nothing is sent. |

## `[pet]` — report and decision clicks

| Key | Default | Meaning |
|---|---|---|
| `open` | `"tab"` | `tab` opens the item in a new browser tab; `helm` focuses the helm through its existing focus ladder (falls back to the item's page). `app` tries an installed Chrome glass at the exact local address, then `glass show`; absent, hidden or unresponsive apps fall back to a tab. Native launch/delivery remains unverified; Safari currently takes the fallback. Applies only to reports and decisions, never PR links. Existing presence expiry windows are unchanged. |

## `[watch]` — watch delivery

| Key | Default | Meaning |
|---|---|---|
| `maxForksPerCycle` | `3` | The most continuation (CI-fix) dispatches one watch cycle of `lobstah pick` may fork. Each watch over the cap is held: its events stay buffered, `man tend` and `lobstah watch` list it as `held`, one `watch-held` notice names the held watches, and it forks nothing until `lobstah watch release <key>` (or `--all`). A held PR watch also queues no repair; see [the man page](man.md) for `watch hold` and cancelled repairs. |
| `autoRepair` | `true` | On a dispatch-owned PR, queue a repair chore for a conflict, failed current check, or requested review changes. `false` leaves check-event delivery and attention as before. |
| `conflicts` | `true` | Repair conflicts when `autoRepair` is on. Set `false` to show conflict attention without a repair. |
| `checks` | `true` | Repair failed current checks when `autoRepair` is on. Set `false` to show check attention without a repair. |
| `reviews` | `true` | Repair submitted requests for changes and unresolved inline reviewer comments on dispatch-owned PRs when `autoRepair` is on. Set `false` to leave review feedback for the helm. An active merge-when-green request repairs review feedback even when `reviews` or `autoRepair` is off. |
| `maxRepairsPerPr` | `2` | Maximum repair follow-ups for one PR head SHA. New submitted requests for changes and inline reviewer comments reset this budget once per new input. When the limit is reached and the issue remains, `pr:conflict`, `pr:checks`, or `pr:review` attention names the limit. A repair that waits is not an attempt. Below this limit, each failing check gets at most one repair round per PR and head SHA: a check that had its round and still fails on the same head waits for a new commit, with `repair.status: waiting` and `heldBy: repaired`, and raises `pr:checks` attention. A CI-fix continuation from `lobstah pick` (`autoRepair = false`) follows the same rule. Human gates (`[repos.<key>].humanGateChecks`, `report --human-gate`) get no round. |
| `repairSettleSecs` | `600` | A repair is queued only after the PR's head, its base branch's head, and its failing checks have been unchanged for this many seconds. A conflict repair also waits this many seconds after the PR's latest approval. Until then the PR record shows `repair.status: waiting` with `heldBy: settle` and `until`. |
| `stallSecs` | `300` | Seconds without a park poll, report or tool use before the helm receives a `trap-stalled` notice for a live trap that should be listening. Sleep starts a fresh grace period; `0` disables the notice. |
| `repairCooldownSecs` | `0` (off) | Minimum seconds between daemon repairs of the same PR, measured from the end of its last repair (conflict, checks or review), across head changes. During the window the PR record and tend show `repair waits: cooldown until <time>`; no attention wake is raised. `lobstah watch release <key>` (or `--all`) also skips the remaining cooldown once, while still resetting stopped repairs; settle time and repair caps still apply. A repair the helm dispatches by hand is never delayed by this setting. |
| `maxRepairsWithoutProgress` | `2` | Maximum repairs in a row on one PR that end `done` while the PR stays at the head the repair pushed and does not merge. Past the cap, lobstah stops repairing that PR: the PR record shows `repair.status: gave-up`, `pr:conflict` (or `pr:checks`, `pr:review`) attention names the cap, one `repair-stopped` notice is posted, and a PR comment alerts the requested reviewers or owner with the release command or the option to address it by hand. The count resets on a new submitted request for changes or inline reviewer comment, when the PR merges or closes, when a push that is not the repair's moves the head, and on `lobstah watch release <key>` (or `--all`). |
| `repairTrapWaitSecs` | `600` | A daemon repair chore addressed to the PR-owning trap waits this many seconds for that trap. If still queued, it becomes headless. A person's addressed work never falls back. |

For conflicts and review feedback, merge-when-green PRs use `[repairs].mergeWhenGreenSettleSecs` instead of `repairSettleSecs` and skip `repairCooldownSecs`. Checks keep the normal waits. Clearing the merge-when-green request restores the normal waits.

## `[repairs]` — merge-when-green repair waits

| Key | Default | Meaning |
|---|---|---|
| `mergeWhenGreenSettleSecs` | `120` | Seconds that a merge-when-green PR's head and base head must stay unchanged before a conflict or review repair. Conflict repairs also settle after the latest approval; review repairs settle after new requested changes or inline reviewer comments. Repair limits, worker and review drafting holds, and conflict/check settings still apply. |

## `[grounds.*]` — helm territories

One helm per grounds; a repo belongs to at most one grounds (`man helm`
refuses on overlap or an unknown repo key). With no `[grounds.*]` configured
there is one implicit `home` grounds covering every repo — the partition
only exists when asked for.

```toml
[grounds.base]
repos = ["homebase", "matcha"]

[grounds.aequitas]
repos = ["lobstah", "lavish"]
```

## `[pools.<name>]` — warm worktrees for headless dispatches

A pool is a set of worktrees for one repo that the daemon keeps warm (checked
out, dependencies installed), with no session attached. A dispatch that names
the pool takes a free one, and lobstah resets it and starts a fresh headless
session there: a new conversation without the cold start (new worktree, full
install, first build). Pools are separate from traps; a trap never takes pool
work, and pool work is never addressed to one.

```toml
[pools.codeclaw]
repo = "homebase"
size = 3
overflow = "headless"   # or "queue"
```

| Key | Default | Meaning |
|---|---|---|
| `repo` | — (required) | The `[repos.<key>]` the pool's worktrees check out. |
| `size` | `1` | How many worktrees the daemon keeps. Slots live at `~/.lobstah/pools/<name>/1` … `/<size>`. Lowering it leaves the extra slots on disk, unused. |
| `overflow` | `"headless"` | When every pool worktree is taken: `"headless"` runs the dispatch in a normal cold worktree (`worktrees/<id>`); `"queue"` leaves it queued until a pool worktree is free (`man tend` shows `queued work waits: no free worktree in pool <name>`). |

**Dispatching.** `lobstah dispatch --pool <name> --brief …` (`--repo` defaults
to the pool's repo and must match it if given). The OpenClaw
`lobstah_dispatch` tool takes `pool`, and `[pickup].pools` routes tracker
issues to a pool. The descriptor field is `pool`. A pool dispatch counts
against `[limits].maxConcurrent` like any headless dispatch.

**Claim and reset.** The runner takes the first free slot (its worktree lock,
the same lock every headless dispatch holds) and resets it: fetch trunk,
check out `lobstah/<id>` from `origin/<trunk>` (a daemon repair starts from
its PR's head instead), remove untracked and ignored files except the keep
list, remove production env files, then run the repo's `setup` commands. The
first status note says `pool worktree <name>/<slot>`, or `pool <name> full:
cold worktree`. Evidence records `pool: <name>/<slot>`.

The keep list (gitignore-style, matched at any depth unless anchored) is
dependency installs, build caches and local env files:
`node_modules/`, `.pnpm-store/`, `.venv/`, `vendor/bundle/`, `Pods/`,
`.turbo/`, `.next/cache/`, `.nx/cache/`, `.cache/`, `*.tsbuildinfo`,
`target/`, `.gradle/`, `.build/`, `.env*`, `.dev.vars`, plus the repo's
`poolKeep`. Any `.env*` file whose name contains `prod` is removed even so: a
production env file is never left in a pool worktree.

**Safety.** A reset never discards work. A slot with uncommitted changes
(tracked edits, or untracked files git does not ignore, outside `scratch`
paths) or commits on no remote branch is taken out of rotation instead, a
`pool-out` helm notice names it and its path, and the dispatch is served per
`overflow`. Commit and push (or discard) the work there; the next warm-up
pass finds it clean and pushed and returns it (a quiet `pool-returned`
notice).

**Release.** A slot returns to the pool when its dispatch finishes (done,
failed or cancelled): the lock is released, and the runner has pushed the
branch (`pushEarly`/`checkpointOnStop`). The warm-up then checks it; one left
with unpushed or uncommitted work goes out of rotation as above.

**Follow-ups** keep `[limits].reuseWorktree`: a follow-up of a pool dispatch
continues in the same pool worktree, same branch and HEAD, while it is free
and no pool dispatch has claimed it since. Once a pool dispatch has reset it,
the follow-up falls back exactly as when the origin's worktree is gone (a
fresh worktree from trunk, cold session with a progress note) and its first
status note says `fresh worktree (origin pool worktree <name>/<slot> was
reused by <id>)`. A follow-up dispatched with `--pool` takes that fresh
worktree from the pool; one without stays out of it.

**Warm-up.** Each tick the daemon starts a warm-up process for a pool with
something due (at most one per pool, at most once per 30s): it creates
missing slots (a detached checkout of trunk, then `setup`) while the
worktrees volume has `[limits].minFreeGB` free, fetches trunk every 10
minutes, checks slots whose dispatch has finished, and re-checks
out-of-rotation slots every 5 minutes. It takes a slot's lock before it
looks at it, so a claimed slot is never touched. Its log is
`~/.lobstah/pools/<name>/warm.log`.

**Visibility and cleanup.** `lobstah man tend` and `lobstah status` list each
pool: size, free, which dispatch holds each claimed slot, which slots are out
of rotation and why, and which are still being made. Pool worktrees live
outside `~/.lobstah/worktrees`: `lobstah cull`, the retention cull,
`releaseOnMerge` and the free-space guard never remove them.

## `[devices]` — the machine's simulator and emulator pool (`lobstah device`)

```toml
[devices.ios]
"iPhone 17 Pro" = "iPhone 17 Pro, iOS 26.3"

[devices.android]
"bao_test" = "Pixel 5, API 35"
```

Each group maps a device name to a short description of what it covers.
`[devices.ios]` names iPhone and watchOS simulators as `xcrun simctl list
devices` shows them; `[devices.android]` names phone and Wear AVDs. Unset, the
pool is empty.

`lobstah device ls` shows each device, who holds it, whether it is booted, and
whether it exists on this machine; the glass shows the same list under Traps.
`lobstah device claim <name>` leases an iOS simulator to the calling trap
(`~/.lobstah/devices/<name>.lease`), erases it and boots it, and prints its
UDID; another trap's claim is refused until it is released. An Android claim
takes no lease: it prints an `emulator -avd <name> -read-only` command and its
adb serial, so several traps can share one AVD. `lobstah device release
[<name>]` shuts the simulator down by UDID and drops the lease. A trap's
`done`, `failed`, `paused` or `needs-decision` report, and `stow`, release its
devices.

`lobstah cull` lists simulators and AVDs that are not in the pool, older than
48 hours, and not booted; `--apply` deletes them.

## `[pickup]` — tracker loops (`lobstah pick`)

| Key | Default | Meaning |
|---|---|---|
| `pollSecs` | `45` | Poll cadence. Outbound only — no webhooks, ever. |
| `watches` | off for reviews-only; on otherwise | Poll registered watches and their follow-up jobs. Reviews-only setups do not start unrelated watch work; explicit `true` opts in. |
| `liveComment` | `true` | Keep one editable, marked status comment per dispatch. Routine edits are capped at once per minute; human-needed and terminal transitions still post a fresh notification comment. Falls back to transition comments if editing is unavailable. |
| `pools` | `[]` | Pool names (`["codeclaw"]`). An issue dispatch for repo R runs in the first listed `[pools.<name>]` whose `repo` is R. Review rounds are follow-ups and keep their chain's worktree rule. |

### Token sources (both trackers)

Exactly one of, in precedence order — the config carries a reference, never a
secret:

| Key | Behavior |
|---|---|
| `tokenCommand` | Exec'd, output cached ~5 min. The fit for hourly-expiring GitHub App installation tokens (`gh-app-token.sh`-style minting scripts). |
| `tokenFile` | Read per call — rotation just works. |
| `tokenEnv` | Read per call, so a wrapper can refresh it. Defaults: `GITHUB_TOKEN` / `LINEAR_TOKEN`. |

### `[pickup.linear]`

| Key | Default | Meaning |
|---|---|---|
| `assignField` | `assignee` | Which Linear field marks work as ours: `assignee` for a user token, `delegate` for an agent token (Linear's UI assigns agents through the delegate field). |
| `startState` | `Todo` | Assigned + this state → dispatch. Claiming moves the issue to `claimedState` — the cross-machine mutex. Also the reset target for `failed` and orphans. |
| `startStateTypes` | — | Optional: poll by state *type* instead of the `startState` name, e.g. `["backlog", "unstarted"]` — a delegated issue is meant to be done even while it sits in Backlog. |
| `claimedState` | `In Progress` | |
| `doneState` | `In Review` | Where `done` reports land. `failed` returns to `startState`. |
| `route` | — | Team key → repo key, e.g. `{ ENG = "myapp" }`. |

### `[pickup.github]`

Two modes. **Single-repo**: name the forge repo explicitly. **Multi-repo**:
omit `repo`/`key` and the `[repos.*]` table becomes the source of truth —
every repo with `pickup = true` and a GitHub `origin` is polled, its lobstah
key reused as the routing key. Opt-in is per repo, never implied. With no repo opted in, the identity/token can still serve reviews; no tracker pickup runs.

| Key | Default | Meaning |
|---|---|---|
| `publish` | `false` (`true` for auto-review) | The glass draft/publish toggle, including on-demand jobs. Switching it changes auto-draft ↔ auto-review. Posting requires both the current mode and the job’s original publishing permission; lowering the mode applies to jobs already running. |
| `identity` | required | The bot login work is assigned to / authored by. |
| `repo` | single-repo mode | `owner/name`. Omit for multi-repo mode. |
| `key` | single-repo mode | Lobstah repo key for dispatches and rebase chores. |
| `startLabel` | `lobstah` | Label + assignee + open = pickup. |
| `claimedLabel` | `lobstah:claimed` | Applied on claim. |
| `issues`, `feedback` | explicit opt-ins | Enable issue or PR-feedback pickup independently. Setting either makes unspecified loops off. Legacy configs with neither retain both loops on, with a doctor/pre-install warning. `prFeedback` remains an alias for `feedback`. |

`[pickup.github.overrides.<key>]` — multi-repo per-repo overrides:
`startLabel`, `claimedLabel`, `issues`, `feedback`, and a nested `merge` table layered over
`[pickup.github.merge]`.

### `[pickup.github.merge]` — off by default

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | |
| `method` | `squash` | |
| `approvers` | `[]` | The floor — always qualify, on every PR. |
| `assigneeApproves` | `true` | PR assignees also qualify… |
| `restrictedLabels` | `[]` | …except on PRs carrying any of these — the set collapses to the floor. Labels revoke, never grant. |
| `scope` | `own` | Merge only PRs authored by `identity`. |

See [pickup.md](pickup.md) for the loop semantics these keys drive.

## `[reviews]` — review requests (`lobstah pick`), off by default

Run `lobstah setup reviews` (optional `--identity <login>`) to derive the GitHub login, write a self-contained notify configuration, enable review notifications, and install pick. It refuses to install reviews-only polling while issue/feedback pickup is also enabled.

When someone asks `[reviews].identity` for a review, `lobstah pick`
files a review item ([pickup.md](pickup.md), "Review requests"). It searches
as that identity, with its token source, independently of `[pickup.github]`. Identity defaults to `gh api user`; the token source defaults to `gh auth token`. Existing pickup credentials remain a fallback. Mode, per-verdict auto-post choices, cost bounds, and skip rules can be overridden per repo under `[repos.<key>.reviews]`; those overrides win over `[reviews]`. The glass Reviews page shows the effective choices for the selected repo.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Opt-in. Off means no search call at all. |
| `repos` | `"configured"` | `"configured"`: only PRs in a `[repos.*]` origin. `"any"`: every repo the token can see. |
| `mode` | `"notify"` | `"notify"`: requests appear in Reviews; `"on-demand"`: only the glass Review action starts a round; `"auto-draft"` and `"auto-review"`: new requests get automatic drafts. The per-verdict settings below decide whether a completed review posts automatically. |
| `publish` | `false` (`true` for auto-review) | The glass draft/publish toggle, including on-demand jobs. Switching it changes auto-draft ↔ auto-review. Each job remembers whether publishing was enabled when it started. |
| `autoReapproveBaseOnly` | `true` for repo keys `homebase` and `lobstah`; `false` elsewhere | Under `[repos.<key>.reviews]`, re-approve the configured identity’s latest approval after a verified base merge or rebase, including stacked changes now in base. Requires an open, non-draft PR in configured grounds, unchanged PR content, and no newer feedback. Other pushes show “re-review needed” in Reviews. Set `false` to require re-review for all pushes. |
| `autoPostApprove` | `"ask"` | `"ask"`: wait for a person to post an approve draft; `"auto-post"`: post it automatically when the configured reviewer identity matches the GitHub token. |
| `autoPostRequestChanges` | `"ask"` | `"ask"`: wait for a person to post a request-changes draft; `"auto-post"`: post it automatically when the configured reviewer identity matches the GitHub token. |
| `autoPostComment` | `"ask"` | `"ask"`: wait for a person to post a comment draft; `"auto-post"`: post it automatically when the configured reviewer identity matches the GitHub token. |
| `identity` | `gh api user` | The reviewer login. |
| `reviewRequestedIdentity` | `identity` | The login, or GitHub team as `"org/team-slug"`, whose review request opts a PR in. A PR stays in scope while that login or team is still requested, and `identity` still reads and posts the review. Use it when the reviewer can't be asked for a review itself, such as a GitHub App: `identity = "acme-review[bot]"` with `reviewRequestedIdentity = "acme/reviewers"` reviews every PR that asks the `acme/reviewers` team. Can be set per repo under `[repos.<key>.reviews]`. |
| `tokenCommand`, `tokenFile`, `tokenEnv` | `gh auth token` | Token sources, using the same precedence as pickup. |
| `work` | `"headless"` for drafts | `"off"` maps to on-demand, `"trap"`/`"headless"` map to auto-draft; explicit mode wins. Drafts run as fresh headless jobs by default. `"trap"` keeps the existing free-trap path for automatic and manual drafts. |
| `post` | legacy | `"draft"` stages pending; `"auto"` maps to auto-review. Explicit mode/publish wins. Legacy publishing does not enable either per-verdict auto-post setting. Comments-only drafts always wait for a person. All posting refuses stale drafts. |
| `harness`, `model`, `effort` | `harness = "codex"`; model/effort inherit | The review job's worker. Headless Codex uses `[harness.codex].headless_sandbox` and `headless_model`; an explicit review model wins. |
| `wallClockSecs`, `maxTurns`, `maxBudgetUsd` | `900`, `40`, unset | Cost bounds for one review job. |
| `testCommandSecs` | `180` | The longest one test command may run in a review job. Review jobs run targeted tests with `lobstah review-test`, never full suites; a command that runs past this is stopped and the review notes "Tests did not finish in N min". |
| `draftReserveSecs` | `180` | The end of the review job's window kept for drafting. A test still running when the job's time left falls to this is stopped, so the draft still lands. |
| `maxRetries` | `3` | Automatic retries after a failed review job. `0` disables retries. |
| `retryBackoffSecs` | `120` | Delay before the second retry, in seconds; later waits double. The first retry starts immediately. |
| `trapWaitSecs` | `600` | With `work = "trap"`: how long a job waits for a free trap. |
| `maxPerDay` | `20` | Review jobs lobstah starts on its own per day (UTC). Past it, automatic rounds file with no job and say how to start one by hand. A review you ask for (Draft on the glass, or a redraft) always runs, and counts toward the day's total. |
| `requestedAfter` | `"enabled"` | Requests before reviews were enabled or the repo switched to automatic mode stay in Reviews without a job. Set a quoted ISO timestamp to choose a different cutoff; repo overrides are supported. |
| `skipAuthors`, `skipLabels` | `[]` | Requests on PRs by these authors or with these labels file an item but start no job. |

Each draft or re-draft starts a fresh session without follow-up chat. Headless drafts use the chore runner slots (`[limits].choreConcurrent`), so several can run at once when that limit is greater than one. The daily cap still bounds automatic starts.

Setup records the activation time when settings change. For hand-edited settings, the next poll records the transition. Older requests remain available for an explicit Review action. Cancelling a review dispatch fails its round and stops the trap at its next tool hook; cancelled rounds cannot publish.

Requests land silently in the Reviews inbox with a tab count, never on deck or tend. Review notifications use `[hooks.notify]` with `LOBSTAH_KEY`, `LOBSTAH_NOTE`, `LOBSTAH_VERB` (`draft-ready`, `needs-you`, `needs-decision`, `published`), `LOBSTAH_PR_URL` (the GitHub PR), and `LOBSTAH_GLASS_URL` (the Reviews row). `LOBSTAH_URL` links to the row for drafts and decisions, or the posted GitHub review for `published`. Every successful automatic or manual post emits `published` once per round when `attentionKinds` includes `published`. Draft and decision events require `review`, and re-review-only events require `review:rereview`.

A held decision emits `needs-decision` once per decision generation, with `LOBSTAH_PR_AUTHOR`, `LOBSTAH_REQUESTED_BY`, and `LOBSTAH_DECISIONS`: JSON `[{"id":"…","question":"…","options":[{"id":"…","label":"…","consequence":"…","recommended":true}]}]`. Hooks can answer with `lobstah reviews answer <key> <id> --option <option-id>` or `--text <answer>`. The PR author or an eligible approver can also reply to the held-decision PR comment. The first answer from the glass, CLI, or PR wins. Opening a draft marks it seen; a row action clears its notification and needs-you marker. Wharf notification delivery is deferred.

Dismiss closes only that review round. A later commit, review request or re-request, or reopening can create a fresh round. **Mute this PR** suppresses future rounds until you choose **Unmute**; muted PRs remain visible in Reviews. Posted reviews show their posting time and link.

## `[permissions]` — the Claude Code auto-mode profile

Traps and the helm run Claude Code in auto mode. `lobstah permissions apply`
merges lobstah's profile into your Claude Code user settings
(`$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`). That is
the only file Claude Code reads `autoMode.environment` from, apart from managed
settings and `--settings`.

The base profile only adds context for Claude Code's classifier, never a
restriction; the classifier keeps its own safety policy:
- lobstah's worktrees are your development checkouts;
- the helm doing what you asked in its chat is not a bypass;
- an answer you give on a glass card is your own, like a chat message.

It also allows `Read` and `Edit` on `<lobstah home>/worktrees/**`, permission
proposals, `lobstah dispatch` / `lobstah send` relays, and trap coordination
commands such as `report`, `todo`, `status`, `inbox`, `soak`, and `stow`. Applying the profile
adds missing allow rules, preserving existing rule order and backing up settings
before writing. Doctor warns when the profile needs applying.
`[permissions]` adds to it:

```toml
[permissions]
environment = ["**Trusted GitHub orgs**: acme and acme-labs are the user's own orgs."]
allow = ["Bash(wrangler dev *)"]
deny  = ["Bash(vercel env pull *)"]

[permissions.codex]
forbidden = [["vercel", "env", "pull"]]
allow     = [["wrangler", "dev"]]
```

| Key | Meaning |
|---|---|
| `environment` | Prose entries added to `autoMode.environment`, e.g. trusted orgs, cloud accounts, or env-pull policy. |
| `allow`, `deny` | Claude Code permission rules (`Tool` or `Tool(specifier)`) added to `permissions.allow` / `permissions.deny`. These are resolved before the classifier. |
| `codex.forbidden`, `codex.prompt`, `codex.allow` | Codex command rules, each an argv prefix (`["gh", "pr", "merge"]`). A Codex `allow` runs the command outside Codex's sandbox, so these are never translated from the Claude rules. |

**Codex.** Codex has its own home: `$CODEX_HOME`, else `~/.codex`. When it exists, the same verbs also change two things there:
- **The auto reviewer's added policy.** This is `[auto_review].extra_policy` in `config.toml`, which Codex's reviewer reads alongside its own policy. lobstah writes a block between `<!-- lobstah:begin … -->` and `<!-- lobstah:end -->` holding the same context entries and `environment`.
  - Text outside the markers is yours and stays.
  - lobstah edits only the key's own lines, keeping comments, key order and the string's quoting. It parses the file before and after; anything else changing refuses the write.
- **`rules/lobstah.rules`.** This file is wholly lobstah's. It holds the base rules plus `[permissions.codex]`:
  - allow: `lobstah permissions propose`, `lobstah dispatch`, `lobstah send`, and trap coordination commands such as `report`, `todo`, `status`, `inbox`, `soak`, and `stow`. lobstah adds no `forbidden` or `prompt` rule of its own; Codex's reviewer keeps its own policy.
  - `codex execpolicy check` loads every rule before the file is put in place.

`remove` deletes `rules/lobstah.rules` and lobstah's block. Neither verb sets `approvals_reviewer` or `approval_policy`: `man throw` already starts Codex traps with `--approve-for-me`.

**What each form does:**
- Bare `lobstah permissions` shows the diff and writes nothing.
- `apply` merges, keeping every existing key and rule. A new
  `autoMode.environment` starts with `"$defaults"`, so Claude Code's built-in
  context stays.
- `remove` takes lobstah's entries out.
- Both `apply` and `remove` back up the previous file to
  `<lobstah home>/backups/`, ask before writing (`--yes` skips the question),
  and refuse inside an agent's shell.

lobstah records the entries it added in `<lobstah home>/claude-permissions.json`,
so a re-run after editing `[permissions]` removes only lobstah's own stale
entries. `lobstah doctor` reports whether the profile is applied and current.
There is one Claude Code user settings file, so there is one `[permissions]`
table rather than one per grounds.

### Propose a permission change

The claimed helm can propose narrow allow-list changes without applying them:

```sh
lobstah permissions propose --reason "Routine review updates" --codex-allow 'gh pr edit' --claude-allow 'Bash(pnpm exec eslint *)'
```

Repeat either allow flag for more rules; `--codex-remove` and `--claude-remove`
remove existing allow rules. Codex prefixes also accept JSON argv arrays.
Forbidden commands, shell/environment wrappers and broad runner prefixes are
refused before a card is filed; existing duplicate rules are skipped.
The card shows the reason, exact diff and destination files. Approve applies
with backups, Reject changes nothing, and Edit lets you untick rules and
review the resulting diff. Changed settings require a fresh proposal.
Only the dedicated glass action can approve; CLI and ordinary decision
answers cannot. `apply`, `remove` and grants remain person-only actions.

## Environment

| Variable | Meaning |
|---|---|
| `LOBSTAH_HOME` | The instance root (default `~/.lobstah`). Multiple instances = multiple homes; one daemon per home, enforced. |
| `LOBSTAH_MAN` | `=1` designates a session as the lobstah man for the `man haul` Stop hook. |
| `LOBSTAH_TRAP_TICKET` | A ticket `man throw` reserved. `lobstah soak` redeems it and signs the session on as the reserved trap. `--ticket` takes precedence. |
| `LOBSTAH_TERMINAL_TITLE` | `=0` stops soak from naming the terminal tab after the trap, and stow from clearing it. |

## PR questions

A `needs-decision` report tied to a GitHub PR posts its question as a separate
conversation comment, with a hidden dispatch/question marker. Retries reuse
that comment. Permission requests stay on their permission cards.

Answer by quoting the question, linking its conversation comment, or replying
in the originating review thread. A human reply reaches the existing worker;
it does not start a feedback round. Bot replies and the configured GitHub
identity never count as answers. Terminal sends, glass answers, and PR replies
share a first-answer rule. An answer removes the glass question/card and marks
the PR comment answered. The daemon polls replies even when pickup is disabled.

## Worktree server cleanup

`lobstah cull` previews listening TCP servers, dedicated server tmux sessions,
and running containers from agent worktrees. `--apply` stops them before the
existing disk cleanup. Servers receive SIGTERM, then SIGKILL after a 5-second
grace period. Containers use `docker stop`; cull never removes containers.

The default worktree parents are `~/.lobstah/worktrees` (or
`$LOBSTAH_HOME/worktrees`), `~/.codex/worktrees`, and `.claude/worktrees` in each
configured repository. Add other parent directories with:

```toml
[cull]
worktreeRoots = ["~/agent-worktrees"]
```

| Key | Default | Meaning |
|---|---|---|
| `worktreeRoots` | `[]` | Extra parent directories of agent worktrees whose servers and containers `lobstah cull` stops. |
| `releasedRefDays` | `14` | Before cleanup frees a worktree whose HEAD is on no remote, it writes `refs/lobstah/released/<worktree>` at that HEAD in the repo's main clone. The cleanup pass deletes the ref after this many days. `0` keeps released refs indefinitely. |

A busy trap keeps its worktree's services. For worktrees outside lobstah's
parent directory, cull also keeps services when any file or directory was
edited within the last 12 hours; `--idle-hours <hours>` changes that window.
Unreadable worktrees are kept. Agent CLIs, glass, the daemon, Docker itself,
and shared tmux sessions are preserved. A shared process group is never
signalled as a group; an eligible listener can still be stopped individually.
Containers qualify through a Compose project working-directory label or a
host bind mount inside a worktree. Containers spanning several worktrees are
kept if any of those worktrees is busy or recently edited.

This pass runs only for the manual `cull` command. Windows supports container
cleanup; process cleanup requires macOS or Linux with `ps` and `lsof`.
