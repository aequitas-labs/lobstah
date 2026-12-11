# lobstah in Claude Code

Use `/lobstah:man` to take the helm. You can also say "Lobstah man, take
the helm."

This page covers the plugin's skills, session id, and Stop hook.
See [docs/man.md](../man.md) for the full pattern.

The lobstah man skill brings up the glass and prints its URL. Open it in the
browser pane. `lobstah man helm` alone does not start the glass.

## Install

```bash
npm i -g lobstah             # the plugin wires hooks to the CLI; it doesn't bundle it
```

In Claude Code:

```
/plugin marketplace add aequitas-labs/lobstah
/plugin install lobstah@lobstah
```

Plugin versions track the CLI: plugin 0.5.10 goes with `lobstah` 0.5.10.
`lobstah upgrade` updates both: the CLI, then the plugin with
`claude plugin update lobstah@lobstah`. A patch release can change a skill
too. Restart Claude Code to load the new plugin. `lobstah doctor` shows a `plugin claude`
row, and the session-start brief says when the plugin is behind.

## What the plugin adds

| Piece | What it does |
| ----- | ------------ |
| SessionStart hook (`lobstah man brief`) | Prints the session id and a one-line fleet state. A session that is neither helm nor trap gets the two sign-on commands, with the id filled in. |
| Stop hook (`lobstah man haul`) | At turn end, blocks with standing attention, or with the command to arm a watcher while work is in flight. Inert unless the session holds the helm or is soaking. |
| PostToolUse hook (`lobstah soak beat`) | After every tool call in a soaking session: refreshes the trap's liveness and writes its catch's activity (the tool name and its primary target, redacted). At most once per 30 seconds per trap. No network, no git; always exits 0, errors go to `~/.lobstah/logs/beat.log`. Inert when not soaking or with `[soak].beat = false`. |
| SessionEnd hook (`lobstah stow --quiet`) | Signs a soaking session off when it ends and keeps its worktree. |
| Grants mod (`hooks/grants.mjs`) | Answers Claude Code's `tool.check` for a trap's Bash and write calls: a call that would be put to a prompt or the auto-mode classifier, and that a person has granted (`lobstah grant`, or Allow on a glass card), runs. It leaves alone a call the rules allow or refuse. Mods need a Claude Code version that supports them; they do not run in WSL or the VS Code chat panel. |
| PermissionRequest hook (`lobstah hook permission-request`) | The same answer where a permission prompt would show. |
| `man` skill | The orchestrator: the helm, the charter, dispatching, tending, getting woken. |
| `trap` skill | The worker: soaking (in a linked worktree, or in one that soak creates), the `wt:` address, the six report verbs, and `paused --waiting-on` before waiting on something external (for ume, the non-blocking push when the await cannot run as a tracked background task). |

`lobstah send <id> "<instruction>"` steers live or queued work and wakes a
finished dispatch as a follow-up.

The plugin has four skills and no slash commands:

| Skill | What it does |
| ----- | ------------ |
| `/lobstah:man` | Take the helm: `lobstah man helm`, the glass, then the orchestrator flow. |
| `/lobstah:trap` | Sign on as a trap: `lobstah soak`, then the worker flow. |
| `/lobstah:stow` | Sign the trap off with `lobstah stow` and report which trap was stowed. |
| `/lobstah:relieve` | Step down with `lobstah man relieve`; afterwards no `man wait` or `man report`, and no re-take unless asked. |

Claude Code also loads these skills on its own when you ask for that kind of
work ("take the helm", "work as a trap", "stow", "step down").

## The session id

Claude Code exports `CLAUDE_CODE_SESSION_ID` to every command, and the CLI
reads it, so no `--session` flag is needed. The session-start brief still
prints the id, and the sign-on commands with the id filled in, if you want
to pass `--session` explicitly. Claude Code session ids are UUIDv4.

Sign-on and `lobstah man tend` show the observed session model. When a
Claude hook omits it, lobstah uses the latest response from that session's
transcript. The model can stay unknown until Claude responds.

For the glass's ↗ open button, give the trap its own session link with
`lobstah soak --link <url>`. A Claude desktop session exposes its own
`claude://claude.ai/...` link in the app; copy that link from the session.
Its app id is not the CLI session id. In the VS Code extension, use
`vscode://anthropic.claude-code/open?session=<session-id>` with the id above.
A CLI session in a terminal, including the Claude desktop app's terminal
panel, passes no link; soak ignores a link that does not fit the session.
The glass checks the stored link before showing it. `lobstah focus <trap>`
uses the same focus steps from the terminal.

## Getting woken: arm the watcher

In Claude Code the Stop hook runs in **arm** mode by default. At turn end
with work in flight:

- If a watcher is live, the hook allows the stop.
- If no watcher is live, the hook blocks and prints the arm command:
  `lobstah man wait --session <id> --timeout 900`, to run as a background
  task. Re-arm it after each completion.
- Standing attention (an unanswered question) always blocks with the
  question.

A trap arms `lobstah soak --wait --timeout 900` the same way.

`lobstah soak` prints a title at sign-on, `soak --wait` prints one with
the claimed work, and `report done` or `report failed` prints the trap
name again. The trap skill uses `set_session_title` for literal `self`
in the desktop Code tab when available. It does not retry a refusal or
approval request. The CLI title hook does not rename a running CLI session.
`lobstah man haul --park` or `[helm].park = "block"` in `config.toml`
switches to the blocking park instead: the hook itself waits (up to its
4-hour timeout) for something to need attention.

Without the plugin, `lobstah man init` merges the Stop hook into
`.claude/settings.local.json` (`--shared` for the committed
`.claude/settings.json`, `--global` for `~/.claude/settings.json`). See
[docs/man.md](../man.md#getting-woken-instead-of-asked).

## CLI vs desktop app

The plugin, hooks, and skills are the same whether you run
`claude` in a terminal or use the Code tab of the Claude desktop app. What
differs:

- **The watcher is visible in the desktop app.** An armed `man wait` or
  `soak --wait` is a background task, and the desktop app's task pane shows
  it. In a terminal it runs as a background task of the session, with no
  separate pane.
- **Messages queue while a hook blocks.** While the Stop hook is running
  (the blocking park, or a wait inside the hook), a message you type is
  queued until the turn ends. The desktop app offers **Send now** to
  deliver it at once. Arm mode keeps the hook short, so messages rarely
  wait.
- **Pushes can need approval.** The desktop app's permission classifier can
  hold a `git push` from a helm or trap for your approval. Expect that
  prompt before you leave a trap to work alone.
- **Session lists show dispatch sessions.** Every dispatch is a real Claude
  Code session, so the desktop app's session list shows it, as
  `claude --resume` does in a terminal. `lobstah attach <id>` opens the
  worker's session in its worktree with `claude --resume <sessionId>`, in a
  terminal.
