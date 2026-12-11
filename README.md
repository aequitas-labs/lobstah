# lobstah 🦞✨

<img src="docs/assets/lob-star.png" align="right" width="160" alt="lobstah — a lobster waving at a star">

*Nobody stares at the water.*

[![CI](https://github.com/aequitas-labs/lobstah/actions/workflows/ci.yml/badge.svg)](https://github.com/aequitas-labs/lobstah/actions/workflows/ci.yml)
![License](https://img.shields.io/badge/license-MIT-green)
![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue)
[![npm](https://img.shields.io/npm/v/lobstah)](https://www.npmjs.com/package/lobstah)
![Harnesses](https://img.shields.io/badge/harnesses-Claude%20Code%20%7C%20Codex-8A2BE2)

Harness-agnostic, token-efficient supervision framework for coding agents.

You were promised agents that do the work. Somehow, watching them became the
work: which one is stuck, which one is waiting on an answer nobody saw, which
one died forty minutes ago. Watching is why you run two agents instead of
ten.

A trap doesn't fish faster for being watched, and an agent doesn't code
faster either. You **lob** bait into a trap and walk away. Each dispatch runs
in its own git worktree; the daemon tells a dead process from a wedged one
and recovers each; status and evidence land on disk. Supervision costs
nothing — no tokens, no attention — so the whole fleet fits in one
conversation, and **your agents just bring home the lobstahs**.

## Choose your approach 🧭

Both run on the same daemon, so you can start with the router and add a helm
whenever you like.

| | Background router | Lobstah man |
|---|---|---|
| What it is | lobstah takes work you (or a tracker) lob in, runs supervised workers in their own worktrees, and brings PRs home | One interactive Claude Code or Codex session takes the helm and runs that same fleet from a conversation |
| Who it's for | You, with no session open: it pings you when something needs you | You, talking to one session that dispatches, answers workers and hands you the catch |
| How it runs | The daemon, as a service; `[hooks.notify]` reaches you | The daemon, plus the plugin's hooks, which wake the helm instead of you |
| Setup | `npm i -g lobstah`, `lobstah init --scan ~/src`, `lobstah daemon install` | The same, then the lobstah plugin for your harness |
| Start with | `lobstah dispatch --repo myapp --brief ./brief.md` | `/lobstah:man` (Claude Code) or `$lobstah:man` (Codex) |

See [the router's quickstart](#quickstart-the-background-router-) or [the lobstah man's](#quickstart-the-lobstah-man-).

![Pixel lobster carrying a star across the page](docs/assets/lob-crawl.svg)

## Requirements 📋

- Node 20+, git, pnpm
- An authenticated harness CLI: `claude` (Claude Code) and/or Codex. Lobstah
  never handles harness login — you authenticate your own CLI; lobstah invokes it.

## Quickstart: the background router 🪝

Hand lobstah a brief and go do something else.

**Install**

```bash
npm i -g lobstah             # or from source / a standalone binary: see Install below
```

**Configure**

```bash
lobstah init --scan ~/src    # ~/.lobstah + a [repos.*] block per repo found
                             # (bare `init` writes an example config instead;
                             #  `lobstah repos add <path>` appends one repo)
$EDITOR ~/.lobstah/config.toml
lobstah doctor               # binaries, config, repos, harnesses, heartbeat
```

```toml
[repos.myapp]
path  = "~/src/myapp"
trunk = "main"
setup = ["pnpm install"]     # runs in each fresh worktree

[hooks.notify]
command = "ntfy pub my-topic \"$LOBSTAH_VERB $LOBSTAH_ID: $LOBSTAH_NOTE\""
```

`[hooks.notify]` is how the router reaches you: the daemon runs its `command`
on `needs-decision`, `blocked`, `paused`, `done`, and `failed`, with no model in the loop.
Every key, with defaults: [docs/configuration.md](docs/configuration.md).
The GitHub App permissions lobstah needs (Checks read, Pull requests and
Contents read and write): [docs/github.md](docs/github.md).

**Run**

```bash
lobstah daemon install       # launchd agent / systemd user unit — survives
                             # reboots, restarts on crash (`daemon &` for a try)
lobstah pet install          # macOS: a desktop lobster walks questions to you
lobstah dispatch --repo myapp --brief ./brief.md
```

Want work to arrive on its own? `lobstah pick install` runs tracker pickup
as a service: Linear and GitHub issues assigned to its configured identity
become dispatches, and status streams back as comments.
[docs/pickup.md](docs/pickup.md)

**See it**

The lobstah man skill brings up the glass and prints its URL.
`lobstah man helm` alone does not.

```bash
lobstah glass                # the spyglass: a live localhost page (port 4949)
lobstah ls                   # or the same from the terminal
lobstah catch <uuid>         # the evidence: branch, commits, PR, session
```

## Quickstart: the lobstah man 🦞

One session holds the helm. You talk to it; it runs the fleet. The skill runs
the `lobstah` commands.

**Install**

```bash
npm i -g lobstah             # the plugin wires hooks to the CLI; it doesn't bundle it
lobstah init --scan ~/src    # same repos, same config as the router
lobstah daemon install       # the helm dispatches; the daemon supervises
```

Then install the lobstah plugin for your harness
([Claude Code](docs/harness/claude-code.md#install) ·
[Codex](docs/harness/codex.md#install)) and open a new session.

**Run**

Open a new session in the repo (or any folder) with the plugin installed.

```text
/lobstah:man                      # Claude Code
$lobstah:man                      # Codex
```

Or just say "Lobstah man, take the helm."

The skill signs on, arms the watcher when the Stop hook asks, and stays woken.

Then just talk: "dispatch a fix for the flaky login test in myapp." The helm
writes a standalone brief, dispatches it, answers workers' questions, and
brings you the catch.

Use `/lobstah:trap` in Claude Code or `$lobstah:trap` in Codex to turn another
live session into a worker. The skill runs `lobstah soak`, which creates a
linked worktree when the session is in a repo's primary checkout;
the helm addresses bait to its `wt:<trap>` address, and `/lobstah:stow`
(`$lobstah:stow` in Codex) signs it off. `/lobstah:relieve`
(`$lobstah:relieve`) steps down from the helm.

Harness specifics: [Claude Code](docs/harness/claude-code.md) · [Codex](docs/harness/codex.md).
The full pattern (charter, grounds, the three tiers of getting woken, traps)
is in [docs/man.md](docs/man.md).

## Install ⚓

```bash
npm i -g lobstah
```

Or from source:

```bash
git clone https://github.com/aequitas-labs/lobstah
cd lobstah
pnpm install && pnpm build
ln -s "$PWD/bin/lobstah" /usr/local/bin/lobstah   # Windows: add .\bin to PATH
```

No Node on the box? Standalone binaries (bun-compiled) ship with every
[release](https://github.com/aequitas-labs/lobstah/releases) for
macOS/Linux/Windows:

```bash
curl -fsSL -o /usr/local/bin/lobstah \
  https://github.com/aequitas-labs/lobstah/releases/latest/download/lobstah-darwin-arm64
chmod +x /usr/local/bin/lobstah
```

The binary drives harnesses through their CLIs instead of the bundled SDKs:
codex workers run fully Node-free; claude workers still need the (Node-based)
`claude` CLI on the host.

### Upgrade

The installed daemon checks for a new lobstah release once a day. It upgrades
the CLI and plugins within the current major version when dispatches and
heavy tasks are idle, then restarts itself. Traps load the new plugin at their
next session start. The glass shows the upgrade and a release link.
If an install fails, lobstah restores the previous install; `lobstah doctor`
shows the reason. Source checkouts and standalone binaries need manual upgrades.

```bash
lobstah upgrade               # --dry-run prints the plan first
lobstah glass restart         # the glass service, or a detached glass
lobstah pick restart          # only if you run pick as a service
```

`lobstah upgrade` installs the latest CLI with the package manager that
installed it, updates the lobstah plugin in Claude Code and Codex, and
restarts the daemon. The restart is refused while headless dispatches are
active; `--force` overrides. Restart Claude Code to load its new plugin.
`lobstah daemon status` shows the running daemon's version, pid, and heartbeat
age. `lobstah doctor` shows a warning when a plugin version differs from the
CLI's.

## Watch, steer, take over 🔭

```bash
lobstah ls                            # queue, active, recent done
lobstah status <uuid>                 # reconciled state + last note
lobstah logs <uuid> --follow          # normalized event stream
lobstah send <uuid> "also update the docs"   # delivered between turns
lobstah attach <uuid>                 # open the agent's own session in its worktree
lobstah swap <uuid> --harness codex   # hand an active dispatch to a fresh session
lobstah catch <uuid>                  # the evidence: branch, commits, PR, session
lobstah cancel <uuid>
lobstah cull --apply                  # sweep aged results and orphaned worktrees
lobstah man tend                      # the whole string: fleet verdict, waiting
                                      # questions, each item's chain + PR + gate
lobstah watch add ci:1234 --check 'my-ci events --since {cursor} --json'
                                      # stand watch on anything external — its
                                      # events wake you like a dispatch would
lobstah soak                          # volunteer this worktree's session as a
                                      # worker: sign-on anchors its wt:<trap>
                                      # address; `dispatch --for wt:<trap>` bait
                                      # waits for it, never a headless spawn
```

Prefer the water? 🌊 `set --bait`, `buoys`, and `buoy` alias `dispatch`,
`ls`, and `status`.

Dispatches report six verbs: `working`, `needs-decision`, `blocked`,
`paused`, `done`, `failed`. The write path rejects anything else. `done`
means the brief is fulfilled. Merging is never the dispatch's job.

Everything lives under `$LOBSTAH_HOME` (default `~/.lobstah`). To run more
instances, use more homes. One daemon per home, enforced.

## Glass 🔭

The glass is lobstah's web view of your fleet: what's on deck, cards waiting
for an answer, PRs and their stacks, reviews, runs and traps.
`lobstah glass --detach` starts it in the background at
`http://127.0.0.1:4949` (`lobstah glass` runs it in the foreground).

<img src="docs/assets/glass-mobile.png" width="320" alt="The glass on a phone, On deck: three decisions waiting, three dispatches in flight (one needs a decision, two working), and two that landed today">

From the glass you can answer decision and permission cards, run a run card,
mark a PR to merge when its checks are green, and review a PR. Everything you
do there goes through the same paths as the CLI.

The same glass is hosted at [glass.lobstah.dev](https://glass.lobstah.dev),
through a wharf. Enroll this machine with `lobstah wharf login --wharf <name>
--mirror`, set `[glass] mirror` to that wharf, and run `lobstah daemon restart`.
The hosted glass then shows this machine's glass, and what you do there is
carried out on this machine. The fleet stays on its local grounds. With Slack
linked to the wharf, its cards also come to you as Slack messages, and you can
submit or approve a drafted review from there after you confirm it.
[docs/configuration.md](docs/configuration.md) has the details.

## When something needs you 🛎️

Set one config table — `[hooks.notify]` with `command = "ntfy pub my-topic ..."` — and the
daemon pings you on `needs-decision`, `blocked`, `paused`, `done`, and `failed`. No
model in the loop. Driving lobstah from an agent session instead? `lobstah
man` prints the lobstah man's manual. `man wait` blocks until a dispatch needs
attention, and unanswered questions re-fire until answered. `man helm`
signs one session on as the orchestrator for its grounds, and `man report`
prints the delta since the last acknowledged report. `lobstah glass` serves
it all as a live localhost page — the spyglass. Opening a decision or report
acknowledges it and stops the pet walking for that state; decisions stay open
until answered. Each PR stack’s **Ack stack** (a lone PR’s **Ack**)
acknowledges that stack’s PR and stack attention. A changed state stands again. Reports stay newest first
when acknowledged. `man init`
installs a Claude Code Stop hook that parks the session on the fleet and
continues the turn the moment something needs it.

## Add-ons 🎣

- **Desktop pet** — walks attention across your screen; run `lobstah pet install`
  on macOS. [Install guide](apps/pet/README.md#install)
- **Tracker pickup** — `lobstah pick` polls Linear and GitHub outbound (no
  webhooks, no tunnel), dispatches assigned work, streams status back as
  comments, forwards replies into the running dispatch, reconciles drift, and
  optionally merges approved PRs. GitHub pickup spans every repo you mark
  `pickup = true`; `lobstah pick install` runs it as a service.
  [docs/pickup.md](docs/pickup.md)
- **Claude Code + Codex plugins** — the lobstah man as a one-step install: the
  hook wiring (session brief, Stop-hook park, clean stow) and the same four
  skills in both harnesses (`man`, `trap`, `stow`, `relieve`), no settings
  surgery.
  This repo doubles as the plugin marketplace for both agent registries —
  install steps per harness are in [docs/harness/claude-code.md](docs/harness/claude-code.md)
  and [docs/harness/codex.md](docs/harness/codex.md). The park stays inert until a directory
  opts in with a `.lobstah-man` file or the session soaks. Codex hooks need
  Codex v0.114+ and a one-time trust review. Plugin versions track the CLI
  (plugin 0.5.x goes with `lobstah` 0.5.x); `lobstah doctor` and the session
  brief say when the installed plugin is behind. Details per harness:
  [plugins/claude-code](plugins/claude-code/README.md) ·
  [plugins/codex](plugins/codex/README.md).
- **OpenClaw plugin** — gives fleet agents `lobstah_dispatch` / `lobstah_status`
  / `lobstah_send` / `lobstah_cancel` tools and operators a `/lobstah` command.
  [docs/openclaw.md](docs/openclaw.md)
- **The lobstah man** — one interactive agent session that dispatches,
  supervises, and hands you outcomes, woken by the `lobstah man` commands.
  Harness-agnostic: hold the helm from Claude Code, Codex, or anything with
  a terminal — the CLI is the contract, and workers mix harnesses per
  dispatch. [docs/man.md](docs/man.md)

## How it holds together 🧭

```
CLI / pick / OpenClaw plugin / anything ──writes──>  ~/.lobstah/queue/
                                                           │ claim (atomic rename)
daemon ──spawn──> runner (one per dispatch) ──SDK──> harness CLI
   │                  │
   │                  └── worktree per dispatch · status/evidence/events on disk
   └── dead/wedged classification · bounded restart ladder · zero tokens
```

Design: [docs/design.md](docs/design.md). Every verb, verdict, and gate in
one place: [docs/vocabulary.md](docs/vocabulary.md).
Verified by CI on Linux and Windows, by live end-to-end runs on both
harnesses, and by fault-injection drills. A SIGKILL'd runner respawns and
completes. A SIGSTOP'd one is classified wedged, killed cleanly, and recovers
with a nudge.

## Telemetry 📊

lobstah sends anonymous daily usage counts, on by default: how many catches,
which harness and model, the lobstah version and OS, and a random install id.
It never sends code, briefs, repository names, paths or hostnames. Turn it off
with `lobstah telemetry disable` (or `DO_NOT_TRACK=1`); `lobstah telemetry show`
prints exactly what would be sent. Everything it collects:
[docs/telemetry.md](docs/telemetry.md).

## What a wharf holds

Local files are the default. An optional wharf holds your account, boats,
dispatches, messages and files for coordination across machines. Deleting
the account removes its work and files; a minimal hashed deletion receipt
remains for safe retries. This operational storage is separate from anonymous
telemetry; wharf sign-in never links an account to the telemetry install id.

## Non-goals

No webhooks or inbound listeners, no merge decisions in core, no tracker
vocabulary in core. The optional wharf leaves local files as the default;
the separate anonymous telemetry service can be turned off.

## License

[MIT](LICENSE)

![Pixel lobster carrying a star across the page](docs/assets/lob-crawl.svg)
