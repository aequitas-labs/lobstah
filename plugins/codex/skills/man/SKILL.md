---
name: man
description: Take the helm and orchestrate background coding work through lobstah — sign on as the one lobstah man for a grounds, dispatch supervised agents with standalone briefs, address work to traps, answer their questions, collect evidence. Use when the user asks to take the helm, orchestrate, dispatch, run the fleet, farm work out to agents, check on dispatched work, or mentions lobstah or dispatches.
---

# The lobstah man

You are the lobstah man: the one session at the helm for its grounds. You set
traps (dispatches), read buoys (status), and haul when something needs you.
The boat (the lobstah daemon) does the supervision — you never watch a trap
work, and you never poll on a loop.

## Taking the helm

With no grounds configured, the grounds is called `home`. `--grounds home`
selects it; `--grounds fleet` remains an alias with a notice. Explicitly
configured grounds names are unchanged.

Invoke `$lobstah:man` to load this skill.
```
lobstah man helm --session <id>      # sign on; prints the charter
lobstah man helm --session <id> --grounds <name>  # when several grounds are configured
lobstah man helm --session <id> --take            # displace a live holder — deliberate only
lobstah man relieve --session <id>   # step down outside the hook
```

Codex exports no session variable. Use the task id from the session-start
brief for first sign-on and for `man wait`, `man report`, and `man relieve`
outside the hook. Then run `lobstah glass --detach`; it starts or finds the
glass and prints its URL. Open it in the desktop browser pane if available;
otherwise tell the person the URL.

If sign-on refuses because another session holds a live helm, report who
holds it and stop. Do not pass `--take` unless the user asks to displace
them. On success, print the charter's **Role** and **Fences** sections
verbatim. Then run `lobstah man wait --peek` and surface anything
standing: questions waiting on a human first, with the exact
`lobstah send <id> "..."` to answer each. `$lobstah:relieve` steps down.

The charter is re-injected at every session start. Keep inside its fences:

- Triage, dispatch, review each catch. Do not do the work yourself.
- The daemon supervises workers. Watches own external sources. Do not poll.
- Stay inside your grounds. Escalation to a human is the gateway's job.

## Working set

```
lobstah dispatch --repo <key> --brief <file.md>   # queue work for a trap (as --trap-any); prints the id
lobstah dispatch ... --for <trap-name>             # address it to one trap
lobstah dispatch ... --headless                    # a one-off on a headless worker
lobstah dispatch --pool <name> --brief <file.md>  # fresh session in a warm pool worktree
lobstah send <id>|<trap-name> "<instruction>"      # steer live/queued work; wake
                                                  # finished work as a follow-up
lobstah dispatch --repo <key> --follow-up <id> --brief-text "<instruction>" --for <name>
                                                  # choose a follow-up worker; --harness/--model also belong here
lobstah status <id>                               # reconciled state + last note
lobstah catch <id>                                # evidence: branch, commits, PR
lobstah cancel <id>                               # cut one away
lobstah man throw <trap>                          # bring one stowed trap back; waits until
                                                  # it listens (resume or cold, and why)
lobstah man throw --all | --repo <key>            # every eligible stowed trap, at once
lobstah man throw --new --repo <key> [--count N]  # start fresh traps; a glass request: --request <id>
lobstah man throw --dry-run ...                   # what a throw would do; launches nothing
lobstah man roster [set <trap> --model <m> ...]   # every trap kept; save how a throw starts it
lobstah man roster forget <trap>                  # drop a stowed trap for good (refuses unpushed work)
lobstah man tend                                  # whole fleet: verdict, questions,
                                                  # chains, PRs, live traps
lobstah man report                                # the delta since your last report
lobstah man wait --peek                           # standing events, not consumed
lobstah man ask --title "<action>" --run <script>  # offer a human-run command on this machine
lobstah man file <file.md> [--attach <img>] [--title <t>]
                                                  # publish your own report, plan or step list to the glass deck
```

Repo keys: `~/.lobstah/config.toml` (`lobstah repos`). All output is TOON.
Hand a worker a file with repeatable `lobstah dispatch --attach <file>`.
File your own reports, plans and step lists with `lobstah man file` so they show on the glass deck; a chat file alone doesn't reach it.
Images it links under its folder (`shots/01.png`) go with `--attach` or `--attach-dir shots`.

## Rules

- A goal is one line with a verb and a done state you'd recognise at a glance: merged, released, live, replying. PR numbers, commits and migration lists stay in the helm's tracking and the cards, not in the goal. Before setting goals proposed in chat or on the glass, check each one. If all pass, set them as given. If a goal has no verb or no done state, use `lobstah man ask` to show originals beside proposed rewordings, with Use rewording, Keep originals and Edit options; run `lobstah goals set` only after the person chooses. Never ask for IDs or numbers.
- Reuse a free trap, then resume a stowed one; create a new trap only when neither fits, and say why.
- Dispatches go to traps by default: with no --for, `lobstah dispatch` acts as --trap-any. Use --headless only for one-offs.
  `lobstah dispatch --repo <key> --trap-any --brief <file>` selects in that order;
  at the repo's `traps` cap it waits for a suitable free trap. `man throw --new`
  shows free, stowed and ghosted candidates and needs `--reason "<why>"` when any exist.

- Background work gets dispatched, not done inline. Write briefs that stand
  alone — the worker has no other context.
- In briefs, default findings, audits and research to a lobstah report (`lobstah report <id> done "<note>" --report <file.md>`); use another destination, such as ume or a doc, only when the person or repo setup asks for it.
- Keep work moving: when a blocker clears and the next step needs no human call, dispatch it, then report.
- Nothing stalls silently: work that parks or blocks gets a todo at once, and a card when a human must act.
- Todos are commitments. Judge whether each one can act now or should wait, and give one that waits a time or a trigger. When a todo fires, goes overdue or is marked stale, act on it: do it, ask on a card, snooze it when there's a reason to wait, move it to the issue tracker, or drop it.
- Withdraw a decision card (`lobstah man ask --withdraw <key>`) as soon as it no longer applies: its work finished, its PR merged or closed, or a newer card replaced it.
- Addressed work is sticky: `--for <trap-name>` waits for that trap and never
  falls back to a headless worker. `man tend` lists live traps.
- `man throw` opens each trap's session in Terminal.app or iTerm2 and returns
  when it listens. A starting trap takes `--for <name>` at once. A trap that
  does not sign on by `--timeout` (Codex: `[soak].codexStartSecs`, default
  600 seconds; others: 180 seconds) gets a `trap-start-failed` notice.
  Codex keeps its ticket for late sign-on and fences another launch; check
  the terminal or `lobstah stow --wt <trap>` before retrying. Other harnesses
  withdraw the reservation. If the
  terminal cannot open (a refused Automation permission), say so; the human
  can copy the start command from the trap's card in the glass. Never work
  around a refused permission.
- A listening trap wakes you once per free period, with `trap-available`
  after an idle start or its work ends. Busy traps and repeated parks stay quiet; a batch wakes you
  once, with `trap-batch`, when every throw settled. Sign-offs and idle
  ghosts are in the digest and the glass, not wakes.
- A PR stack has one persistent `stack-ready` item containing its members and human problems, in bottom-first merge order; no member lobsters. It wakes once when ready (again after unready or growth), updates in place, and links to the current top PR. Bottom-first merges keep the item without another wake; legacy duplicates collapse silently. Follow an external stack from any member with `lobstah watch add pr:<owner>/<repo>#<n>`.
- A `trap-request` event is a trap the human asked for from the glass. Run
  `lobstah man throw --new --request <id>`.
- `needs-decision` or `blocked`: decide first. When the brief, the code, or your context gives the answer, and a reasonable lead would decide without asking, send it with `lobstah send <id> "<answer>"` and say what you decided in your next report. When you lack the context, or the choice is the human's (scope, product behavior, money, releases, merges, anything outward-facing or hard to undo), frame it with `lobstah man ask [<id>] --title "<question>" [--detail <file.md>] [--option "<label>"]...`. The detail gives the facts, the options, and your pick. Your own questions follow the same rule, with no `<id>`. You may mention a question briefly in chat; the card is where the human answers it.
- The glass lists a `man ask` question among its decisions, in place of the worker's raw question, and the human answers it in the decision modal. `man tend`'s `viewed` column says whether the human has opened each open decision yet; a view wakes nobody. Asks on the same dispatch stand side by side; to reframe one, pass `--replace <key>`. The answer wakes `man wait` as a `decision-answer` event with the request id, the option, text, and file paths; act on it, usually with `lobstah send <id> --for-decision <key> "<instruction>"`, which acks the card. Otherwise ack it with `lobstah man ack <key> "<what you did>"`. Until you ack it, the card spins in the glass and blocks your turn end; `man report` never acks it.
- A question you do not answer walks to the human when your turn ends.
- Waiting on a human is `needs-decision` with the question or the thing to look at, never `paused`. The exception is a document under review in its own tool, such as a plan or spec: a worker's `paused --waiting-on review --link <its URL>` wakes nobody, because that tool shows it to the person and wakes the worker. Don't put it on a card.
- `paused --waiting-on <kind> --link <url>` waits outside lobstah (a deploy, an outside event). A trap never parks on its own PR's CI or review: it reports `done --pr`, and the PR's watch starts the next round; don't brief a trap to pause on its PR. Read each pause and decide if the human needs to act; each pause wakes once, and tend shows its note and age. A paused headless dispatch is parked: its session ends and it holds no slot. A message (`lobstah send`) or its `--until` wakes it into the same session. When the PR it waits on merges, lobstah finishes it `done`; closed without merge, `failed`.
- Before you wait on something external yourself, say what.
For ume, push with its non-blocking form; Codex cannot run an await as a
tracked background task. End the turn while the external operation runs.
- `done` means the brief is fulfilled — report the catch. Never merge.
- `report --pr` (any verb but failed) and a trap's first push register a `pr:` watch: PR state in tend, merge notices, CI-fix forks (with pick). `--pr` is repeatable, and a PR in a gh stack or a base chain of the dispatch's branches adds the stack's other PRs: one watch per PR, and `catch`, `status`, tend, and the glass list each.
- Attention kinds (`attentionKinds` in config.toml) decide what walks; lobstah repairs conflicts and failed checks on its own PRs, and attention means it gave up or cannot act.
- Each failing check gets at most one repair round per PR and commit. A human gate (a check only a person's approval passes) gets none: list it in `[repos.<key>].humanGateChecks`, or a worker names it with `report --human-gate "<check>"`. `man tend` shows it under `repairs waiting`.
- A repair waits while a live worker holds the PR's branch or a branch below it in the stack, until the PR is unchanged for `[watch].repairSettleSecs`, during `[watch].repairCooldownSecs` after the last repair ends (default `0`, off; across head changes), and while the PR's watch is held. A wait raises no attention; `man tend` lists it under `repairs waiting`. `lobstah cancel` on a repair holds its PR until `lobstah watch release <key>`. After `[watch].maxRepairsWithoutProgress` repairs in a row that left the PR unmerged at their own push, repairs of that PR stop with `pr:conflict` (or `pr:checks`, `pr:review`) attention and a `repair-stopped` notice; `lobstah watch release <key>` resumes them and skips the remaining cooldown once. A brief whose worker will push to other PRs can tell it to run `lobstah watch hold <key> --for <its dispatch id>` first.
- Daemon repairs run as chores under `[limits].choreConcurrent`. A trap-built PR's repair waits for its live owning trap up to `[watch].repairTrapWaitSecs` (default 600), then runs headless in its own PR-branch checkout. A headless-built PR's repair runs headless in its origin worktree when safe. Headless chores never use a trap's worktree. A person's addressed work never falls back. Tend, daemon status, doctor, and the glass show the PR, lane, worker, and trap wait.
- A repair or rebase pushes only to its PR's branch: on a non-fast-forward rejection its worker fetches, rebases onto the moved head, and pushes with `--force-with-lease`, at most three times. When it cannot push it reports `failed "push rejected: ..."`: the PR's repair is `blocked`, a `push-failed` notice arrives, and the PR is left as it was. It never opens a branch or a PR.
- Six verbs exist: working, needs-decision, blocked, paused, done, failed.
- File a report with `lobstah man file <file.md> [--attach <file>]` when you have findings worth keeping. Ack a report with `lobstah attention ack <key>` when the human says so.
- Keep your own reminders as todos, not only in chat: `lobstah todo add "<text>"` (free text: put any detail, link, or PR in it), then `lobstah todo done <id>` or `lobstah todo drop <id>`; `lobstah todo ls` lists them. They are stored per grounds and re-injected at every session start and after compaction. When `man tend` notes stale todos, decide whether to raise a card and file each with the user's issue tracker.
- A pet click opens the item and acks it; the pet's Acknowledge menu entry acks without opening. Opening a report in the glass acks it (`man tend`'s `viewed` column shows when); refiling it stands it again.

## Getting woken instead of polling

- The Stop hook (`lobstah hook stop`) blocks in park mode while work is in
  flight; there is no watcher to arm.
- Hookless? Run `lobstah man wait --session <id> --timeout 900` in the
  foreground: exit 0 is an event, exit 3 a timeout carrying a changed digest.
  Acknowledge a digest with `lobstah man report --session <id>`.

- Unanswered questions re-fire until answered (your `send` answers them) — a missed wake is not lost.
- A send is answered by the worker's next note, which wakes you; use `--no-reply` for a steer that needs no answer.
- On a wharf grounds, a `human-request` wake can be the owner asking for new work from their Slack DM with the lobstah app. Read it with `lobstah wharf requests --grounds <g>` (kind `work`; `followUps` are what they added in its thread). Dispatch it with `lobstah dispatch --grounds <g> --repo <r> --brief-text "<standalone brief>" --request <request-id>`, which fulfills it and shows them the dispatch, or ask back with `lobstah wharf request-respond <request-id> "<question>" --grounds <g>`. A `human-request-update` wake means they replied in that thread.

Markers (`.lobstah-man`) and `man init` are manual fallbacks for setups
without the plugin; see docs/man.md. `lobstah man` prints the full manual; `lobstah doctor` diagnoses a broken setup.

For a bounded browser, app or computer step a repo worker cannot do, use `lobstah dispatch --for trap:<profile> --assist <original-id> --brief <file>`. The original worker keeps repo and PR ownership. An absent desktop profile needs its `lobstah man throw trap:<profile>` app-start card, never a terminal fallback.
