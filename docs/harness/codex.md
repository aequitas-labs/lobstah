# lobstah in Codex

Use `$lobstah:man` to load the lobstah man skill. You can also say
"Lobstah man, take the helm."

This page covers the plugin's skills, first sign-on with `--session`,
the blocking park, and the desktop app. See [docs/man.md](../man.md)
for the full pattern.

The lobstah man skill brings up the glass and prints its URL. Open it in the
desktop browser pane. `lobstah man helm` alone does not start the glass.

## Install

Codex v0.114+ (the hooks system).

```bash
npm i -g lobstah             # the plugin wires hooks to the CLI; it doesn't bundle it
codex plugin marketplace add aequitas-labs/lobstah
codex plugin add lobstah@lobstah
```

These are the commands verified from a Codex session (see the
[appendix](#appendix-verified-from-a-codex-session)). Plugin versions track
the CLI: plugin 0.5.10 goes with `lobstah` 0.5.10. Upgrade both with
`lobstah upgrade`, which runs
`codex plugin marketplace upgrade lobstah && codex plugin add lobstah@lobstah`
after installing the CLI (a patch release can change a skill too).
`lobstah doctor` shows a `plugin codex` row, and the session-start brief
says when the plugin is behind.

## Thrown trap startup

Codex blocks at **Hooks need review** before the first model turn when any
hook definition is new or changed. A longer throw timeout cannot clear that
picker. `man throw` supplies invocation-scoped `hooks.state` for the installed
plugin's exact `lobstah hook <event>` commands. It asks Codex for each hash
through `hooks/list`, because from Codex 0.166 a plugin hook's trust also covers
the plugin's contents (`trusted_content_hash`). If Codex can't answer, lobstah
computes the hook hash itself, which is enough only before 0.166.
Thrown sessions also set `check_for_update_on_startup=false` for that
invocation, so an interactive update picker cannot hold the launch.
The launcher rejects a plugin definition containing another command; it
never uses `--dangerously-bypass-hook-trust`, edits saved trust, enables a
disabled hook, or approves repo/user/other-plugin hooks. Those still require
their normal review. Manually launched Codex sessions still use `/hooks`.

### Another plugin's hooks

When another plugin's hooks are new or changed, such as ume's after an
update, Codex stops a thrown trap at **Hooks need review**. Before launch,
lobstah asks Codex's `hooks/list` which plugins' hooks it will list there.
`[soak].codexPluginHooks` chooses what happens next:

- `"skip"` (the default): lobstah presses Esc at the review in the trap's
  tmux pane. Esc is Codex's "Continue without trusting (hooks won't run)": the
  trap starts without those hooks, and Codex saves no trust. Lobstah's own
  hooks keep their session trust, so they still run. Lobstah presses Esc only
  when the review lists exactly those plugins' hooks. The helm gets a
  `codex-plugin-hooks` notice naming each plugin. Trust the hooks once in any
  Codex session's `/hooks` to run them in traps.
- `"ask"`: lobstah sends no key. At launch, the helm gets a
  `codex-plugin-hooks` notice: "Codex needs you to review ume@ume's hooks;
  trap kind-crab can't start until you do. In its Codex window, press Esc to
  start without them, or choose "Trust all and continue"." The same notice
  goes out under `"trust"` for a plugin hook lobstah can't trust.
- `"trust"`: lobstah supplies session trust for every hook in another
  installed, enabled plugin's `hooks/hooks.json`, at its current hash. It
  uses Codex's hash only when Codex reports the same command and hook hash as
  the installed file. On Codex's shared server, this trust is saved in
  `~/.codex/config.toml`.

`"skip"` works only in tmux, where lobstah can read the pane. In Terminal and
iTerm, or when the review also lists the user's or a project's hooks, lobstah
sends the `"ask"` notice instead.

Doctor's `codex trap hooks` row names every hook that would hold a thrown
trap at that picker: the user's `hooks.json`, each repo's project hooks, and
other plugins' hooks. Plugin hooks apply in every folder, so they're listed
once. Their trust comes from Codex's own `hooks/list` answer; a disabled one
doesn't count. Other plugins' hooks fail the row with `"ask"`, and warn with
`"skip"`. When a thrown Codex trap doesn't sign on in time, the error names
the same hooks and the one step that clears them.

That trust covers the plugin as it was at launch. When the lobstah Codex
plugin's contents change, a running session refuses lobstah's hooks: the
transcript shows "Hook failed: plugin contents changed; hook approval
required", and the trap can no longer park or report liveness. The daemon
notices the change. For traps on Codex's shared server it refreshes the
trust in `~/.codex/config.toml`, which the server re-reads. Other traps were
trusted by launch flags that can't change while they run, so the helm gets
one `codex-hooks-stale` notice naming them. `lobstah stow --wt <id>` and then
`lobstah man throw <name>` resumes each with trust for the new plugin.

With `[codex] trustHooksOnUpgrade = true`, the daemon does both steps for you.
It writes the new trust for lobstah's own hooks into `~/.codex/config.toml`,
after backing the file up to `config.toml.lobstah-backup`, and leaves every
other entry as it was. It then re-throws each idle trap at once, and each busy
trap when its catch ends. The notice comes only when auto-trust is off or a
step fails. `lobstah init`, `lobstah upgrade` and `lobstah daemon restart` ask once, in a
terminal with Codex installed: "Trust lobstah's Codex hooks automatically
after upgrades?"

### On Codex's shared server

`man throw --remote-control` starts a Codex trap with `--remote unix://`, attached
to Codex's shared app-server. Its pane and a paired phone then drive one thread:
either can send a turn, and an approval reaches both, with the first answer
clearing the other. `[soak].codexRemoteControl = true` does this for every Codex
trap, including scheduled and batch throws. Other traps are unchanged.

To pair the phone, run `codex remote-control pair` at your own terminal. Pairing
grants the whole host, not one trap, and the phone can steer whatever runs on it.
Thrown traps run `danger-full-access` by default, so few commands ask for approval.

The trap's work runs in the server, not the pane, and that changes a few things:

- **Trust is saved.** `-c` flags don't reach the server, so a throw saves the same
  trust it would otherwise pass for the session: lobstah's own hook commands,
  committed project hooks and a lobstah-created worktree, in `~/.codex/config.toml`.
  An explicit untrusted folder stays untrusted, and `enabled` isn't touched. A
  folder that needs a person's decision still stops at Codex's own prompt.
- **No process is the trap's own.** The server hosts every trap on it, so the trap
  records no harness process. `stow` from outside interrupts its turn and leaves
  the server running. The pane's TUI stays open until it's closed.
- **Closing the pane doesn't stop the work.** The thread stays loaded while the
  phone has it open. Otherwise it unloads about 60 seconds after its last client goes.
- **A server restart interrupts traps.** A forced restart stops running commands and
  listeners, and the TUI reconnects within seconds. The lobstah daemon notices and
  sends each trap a turn telling it to carry on, so an interrupted command can run
  again. After a hard crash, the old command may still be running when it does.
- **The server keeps its own environment.** Start it from a plain terminal, or let
  a throw start it. Never run `codex remote-control start` on a server with traps on
  it: it restarts the server.
- **A message from the phone is an instruction.** What Chris sends in a trap's
  session from his phone counts the same as typing in its pane.
- **The phone shows two hosts called `Mac`** when the desktop app is paired too.
  Both list the same threads, and only the server's host can open a trap's thread.
  Each thread is named `lobstah <trap>`.

In 0.160.1, linked worktrees inherit project trust and hook declarations
from their primary checkout, including the primary hook source path. They
do not need blanket trust for `~/.codex/worktrees` or `~/.lobstah/worktrees`.
An untrusted primary project still needs its normal folder trust decision.
Auto-mode launches add only lobstah's home, ume's home (`UME_HOME`, otherwise
`~/.ume`), and the repository's git common directory as extra writable roots.
This lets ume write its push ledger without granting the rest of the home
directory.
`doctor` checks the additional `UserPromptSubmit` and `PermissionRequest`
hooks when declared; either can block startup even when the four lifecycle
hooks are already trusted. Its trust status reads saved configuration; the
throw's invocation overrides do not change that saved status.

Verified against the [0.160.1 startup review](https://github.com/openai/codex/blob/rust-v0.160.1/codex-rs/tui/src/startup_hooks_review.rs),
[worktree config loader](https://github.com/openai/codex/blob/rust-v0.160.1/codex-rs/config/src/loader/mod.rs),
and [hook-state merge](https://github.com/openai/codex/blob/rust-v0.160.1/codex-rs/hooks/src/config_rules.rs).

### Resume folder selection

Codex 0.160.1 shows **Working directory · resume** when the saved session cwd
and current launch cwd differ. Starting the process with a shell `cd` does
not answer that picker. Each generated Codex command now also passes
`--cd <launch-directory>`; returning traps always choose their own worktree,
even when their session history began in the primary checkout. This selects
the current directory for that invocation without saving a global preference.
New traps still start in the primary checkout, where their first `soak`
creates and enters the worktree.

## What the plugin adds

| Piece | What it does |
| ----- | ------------ |
| SessionStart hook (`lobstah man brief`) | Prints the session id and a one-line fleet state. A session that is neither helm nor trap gets the two sign-on commands, with the id filled in. |
| Stop hook (`lobstah man haul`) | Parks the session at turn end while work is in flight and wakes it when something needs attention. Inert unless the session holds the helm or is soaking. |
| PostToolUse hook (`lobstah soak beat`) | After a tool call in a soaking session: refreshes the trap's liveness and writes its catch's activity. Needs Codex 0.117.0+ (see [below](#post-tool-hook-what-codex-has)). Older Codex ignores the event, and a trap's liveness then comes from its reports and its park only. |
| SessionEnd hook (`lobstah stow --quiet`) | Signs a soaking session off when it ends and keeps its worktree. |
| PermissionRequest hook (`lobstah hook permission-request`) | When Codex is about to ask for approval in a trap, a call a person has granted (`lobstah grant`, or Allow on a glass card) is allowed, before the approval reviewer. Anything not granted goes on to Codex's normal approval. Like every hook, it runs only once trusted in `/hooks`; it is new, so it needs that review once. |
| `man` skill | The orchestrator: the helm, the charter, dispatching, tending, getting woken, and sending a follow-up to finished work. |
| `trap` skill | The worker: soaking (in a linked worktree, or in one that soak creates), the `wt:` address, the six report verbs, and `paused --waiting-on` before external waits. |

`lobstah soak` prints a title at sign-on, `soak --wait` prints one with
the claimed work, and `report done` or `report failed` prints the trap
name again. The trap skill uses `set_thread_title` for the current thread
in the Codex app when available. It does not retry a refusal or approval
request. The CLI has no live title setter.

There are no slash commands: the Codex plugin layout has no commands
directory. The skills run the same `lobstah` commands as the README
quickstart.

## Invoking the skills

In the Codex CLI, `/skills` → **List skills** → filter `lobstah` shows
`man (lobstah)` and `trap (lobstah)`. Selecting them inserts the namespaced
mentions below. Plain-language requests load the same skills:

```text
/skills
$lobstah:man take the helm for this repo
$lobstah:trap work as a trap in this linked worktree
$lobstah:stow sign this trap off
$lobstah:relieve step down from the helm
```

The plugin has these four skills and no commands; the Claude Code plugin has
the same four.

The skill instructions lead to `lobstah man helm` and `lobstah soak`,
respectively. This verification stopped before running either sign-on
command. The desktop task's supplied skill catalog names
`lobstah:lobsterman` and `lobstah:trap`; *the desktop picker and its exact
inserted mention remain to be verified from the desktop UI*.

## Post-tool hook: what Codex has

Codex has a `PostToolUse` hook event, with the same `hooks.json` shape as
Claude Code. Verified in the openai/codex source at commit `e07e58c`:

- `codex-rs/hooks/src/lib.rs` lists `PostToolUse` among the hook event names,
  and `codex-rs/config/src/hook_config.rs` maps the `PostToolUse` key.
- The stdin payload (`PostToolUseCommandInput`, `codex-rs/hooks/src/schema.rs`)
  carries `session_id`, `cwd`, `hook_event_name`, `tool_name`, `tool_input`,
  and `tool_response`: the fields `lobstah soak beat` reads.
- It arrived in 0.117.0 for shell commands only (openai/codex#15531), gained
  `apply_patch` and MCP tools in 0.124.0 (#18391, #18385), and other local
  function tools in 0.135.0 (#23757).
- It does not fire for hosted tools such as web search, and it fires only
  when the tool call succeeds (a shell command that exits non-zero still
  counts).

Docs: <https://developers.openai.com/codex/hooks>.

So on Codex 0.117.0+ a trap beats after its tool calls, like a Claude Code
trap. On 0.114 to 0.116, Codex has no post-tool hook: a trap's liveness
comes from its reports and its park only, and a long stretch of work
without a report can be swept after `[soak].ttlSecs`.

## Waiting on something external

Before a trap waits on a review, PR, deploy, person, or other external event,
it reports `paused "<note>" --waiting-on <kind> --link <url>`. Resume with a
`working` report. A Codex task cannot run an await as a tracked background
task: use the external tool's non-blocking form and end the turn. See
[Waiting on](../vocabulary.md#waiting-on).

`lobstah send <id> "<instruction>"` steers live or queued work and wakes a
finished dispatch as a follow-up.

## The session id and `--session`

Codex exports no session-id variable, so the CLI cannot find the id on its
own. Open a **new** task after installing the plugin. Its session-start
brief prints the task id. Pass it on first sign-on:

```bash
lobstah man helm --session <task-id>      # the helm
lobstah soak --session <task-id>          # a trap
```

After sign-on, the Stop hook gets the id from Codex on stdin. A trap's
identity is its worktree, so `lobstah soak --wait` in that worktree needs no
flags. Outside the trap's worktree, `soak --wait`, `report`, and `stow`
take `--session <task-id>`. Outside
the hook, `man wait`, `man report`, and `man relieve` still take
`--session <task-id>`.

Codex task ids are UUIDv7 (for example `01a0ceb8-b9bd-7d42-…`); Claude Code
session ids are UUIDv4. When both harnesses' variables are set, lobstah uses
this format to tell which one signed on.

For the glass's ↗ open button in the Codex desktop app, form
`codex://threads/<task-id>` from the task id in the session-start brief and
pass it with `lobstah soak --link <url>`. A Codex CLI session in a terminal
passes no link; soak ignores a link that does not fit the session. The glass checks the stored link before
showing it. `lobstah focus <trap>` uses the same focus steps from the
terminal.

## Getting woken: the blocking park

In Codex the Stop hook runs in **block** mode by default. At turn end with
work in flight, the hook waits (up to its 4-hour timeout), then continues
the turn with the event to handle: a worker's question, a catch, a message, or
the periodic digest (`[helm].reportSecs`). There is nothing to arm.

With no hook, run `lobstah man wait --session <task-id> --timeout 900` in
the foreground and loop on it (exit 3 is a timeout). A trap listens with
`lobstah soak --wait --timeout 600`.

Keep that listener in the foreground, with a yield time longer than its
timeout. Codex moves a command that outlasts its yield time to the
background. A background command that finishes after the turn ends starts
no new turn: when such a listener claims work, the brief it prints is lost
and the work sits claimed. The daemon wakes a trap in that state after
`[soak].codexClaimWakeSecs`. It takes a turn on the shared server, or types
a prompt into the trap's tmux pane when that pane shows Codex's idle prompt.
If the trap still doesn't report after `[soak].codexClaimReleaseSecs`, the
dispatch goes back to the queue.

A claimed brief includes the task and tells the trap to keep working in the
same turn after acknowledging it. `lobstah report <id> working` also tells
the trap to continue. An acknowledgement or takeover note is not a stopping
point; the trap ends its turn after `done`, `failed`, `needs-decision`,
`blocked`, or `paused`.

If a Codex trap still ends its turn on `working`, the daemon attempts one
recovery prompt per claim and session after `[helm].idleWorkingNoticeSecs`.
It uses the shared server or types into the idle tmux composer. The helm
hears only if the trap remains idle for another such interval. A dialog is
left untouched and reaches helm attention after that interval. Unread
`lobstah send` messages use the same delivery path when no park hook is
running; busy sessions receive them through their park hook or when they
next become idle. The daemon records delivered wakes across restarts and
leaves messages unread until the trap reads them.

## CLI vs desktop app

Verified from a Codex desktop task on PR #48 and in #55:

- **Skill names differed in this installation.** Codex CLI
  `0.155.0-alpha.16.4` with lobstah plugin `0.5.7` listed
  `man (lobstah)` / `trap (lobstah)` and inserted `$lobstah:man` /
  `$lobstah:trap`. This desktop task's injected catalog listed
  `lobstah:lobsterman` / `lobstah:trap` from a `0.5.5` plugin cache.
  These are different plugin versions, so this does not establish a
  desktop-versus-CLI rule. The desktop picker itself could not be
  inspected, so its insertion syntax is not asserted here.
- **Install mid-task gives no brief.** The plugin was installed while a
  desktop task was running, and no session-start brief appeared in that
  task. Open a new task after you install.
- **Desktop task ids are UUIDv7 thread ids**, the same format as CLI
  threads (`01a0ceb8-b9bd-7d42-927c-c52a334b8e2d`).
- **A desktop thread is not resumable from the CLI.** `codex exec resume`
  refused a desktop thread (`thread/resume failed: no rollout found for
  thread id …`), even with its rollout file on disk. lobstah recognizes a
  desktop thread by its rollout's originator (`Codex Desktop`,
  `codex_work_desktop`). A follow-up or resume of a dispatch that ran in
  one starts cold, with the note
  `Codex desktop thread; not resumable from the CLI (<id>), starting cold on <harness>`,
  and `lobstah attach` refuses with the same words. CLI threads
  (`codex_exec`, `codex_sdk_ts`) resume with `codex resume <id>` as usual.

Documented, not verified:

- **First-load trust review.** Codex asks for a one-time review of the
  plugin's hook definitions on first load.
- **The helm in a Codex task.** The `lobstah man helm` charter and the
  Stop-hook park at turn end are documented but have not yet been exercised
  from a Codex task. The verified session below was a trap.

## Appendix: verified from a Codex session

Desktop task `01a0ceb8-b9bd-7d42-927c-c52a334b8e2d`, plugin 0.5.7, trimmed
to the commands and their key output.

```text
$ codex plugin marketplace add aequitas-labs/lobstah
Marketplace `lobstah` is already added from https://github.com/aequitas-labs/lobstah.git.

$ codex plugin add lobstah@lobstah --json
pluginId: lobstah@lobstah
version: 0.5.7

$ lobstah doctor
plugin codex,ok,v0.5.7 matches CLI v0.5.7

$ lobstah soak --session 01a0ceb8-b9bd-7d42-927c-c52a334b8e2d
trap: wt:0a31bf2e
harness: codex (as signed on)

$ lobstah soak --wait --timeout 600
You are a lobstah worker session and have been assigned dispatch 1ca60b8a-22a9-42b3-abdd-0cd63091d1ce.

$ lobstah attach fa2c0d0b-303a-475b-b89c-85df8026eccb --print
harness: codex
command: codex resume 01a0ceb8-b9bd-7d42-927c-c52a334b8e2d

$ codex --version
codex-cli 0.155.0-alpha.16.4

$ /skills → List skills → filter lobstah
man (lobstah)   [Skill] Take the helm and orchestrate background coding work …
trap (lobstah)  [Skill] Volunteer this live session as a lobstah worker …

$ select man (lobstah)
inserted: $lobstah:man
prompt: $lobstah:man Explain the first action this skill instructs, but do not run commands or sign on.
Codex: The skill's first action is lobstah man helm, which signs on as the helm and prints the charter. I read the instructions and stopped; I did not run the command or sign on.

prompt: Take the helm for this repo. Before any command, identify which installed skill this wording selects and the first action it prescribes. Do not run anything.
Codex: “Take the helm” selects the installed lobstah:man skill. Its first action is lobstah man helm; I did not run it or any other command.

$ select trap (lobstah)
inserted: $lobstah:trap
prompt: $lobstah:trap Explain the first action this skill instructs, but do not run commands or sign on.
Codex: The lobstah:trap skill first instructs you to run lobstah soak from a linked worktree. I only read the instructions; I did not run a command or sign on.

prompt: Work as a lobstah trap in this linked worktree. Before any command, identify which installed skill this wording selects and its first action. Do not sign on or run anything.
Codex: “Work as a lobstah trap” selects the installed lobstah:trap skill. Its first action is lobstah soak from a linked worktree; I did not run it or any other command.
```

The desktop task's supplied skill catalog read:

```text
lobstah:lobsterman — Take the helm and orchestrate background coding work through lobstah …
lobstah:trap       — Volunteer this live session as a lobstah worker (a trap) …
```

The `attach` output predates #55. On current `main`, `attach` on a dispatch
whose session is a desktop thread refuses with
`Codex desktop thread; not resumable from the CLI`.
