import { GOAL_WORDING_RULE, resolveReportReference } from '@lobstah/core';
import type { DecisionReference } from '@lobstah/core';

export function decisionReferences(args: readonly string[]): DecisionReference[] {
  const references: DecisionReference[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--') break;
    if (flag === '--report' || flag === '--pr') {
      const raw = args[i + 1]!;
      const key = flag === '--report' ? resolveReportReference(raw) ?? (/^(helm|work|chore):/.test(raw) ? `report:${raw}` : raw) : raw;
      references.push({ kind: flag === '--pr' ? 'pr' : 'report', key });
    }
    if (COMMANDS['man:ask']!.flags[flag]?.value) i++;
  }
  return references;
}

interface FlagSpec {
  value?: string;
  required?: boolean;
  repeatable?: boolean;
}

export interface CommandSpec {
  flags: Record<string, FlagSpec>;
  flagSubverbs?: Record<string, string[]>;
  subverbs?: string[];
  positionals?: string;
  maxPositionals?: number;
}

const HARNESS = 'claude|codex';

export const COMMANDS: Record<string, CommandSpec> = {
  setup: { subverbs: ['reviews'], flags: { '--identity': { value: '<github-login>' } }, maxPositionals: 1 },
  wharf: {
    subverbs: ['login', 'logout', 'whoami', 'requests', 'request-receipt', 'request-execute', 'request-respond', 'renew', 'heartbeat', 'receipt', 'upload', 'recover', 'recoveries'],
    flags: { '--session': { value: '<id>' }, '--worker': { value: '<id>' }, '--name': { value: '<boat>' }, '--helm': {}, '--work-only': {}, '--credential-file': { value: '<file|->' }, '--timeout': { value: '<seconds>' }, '--wharf': { value: '<name>' }, '--mirror': {}, '--attention': {} },
    positionals: '<action> [<id>] [<file>|<message-id>]',
  },
  dispatch: {
    flags: {
      '--grounds': { value: '<name>' },
      '--assist': { value: '<dispatch>' },
      '--repo': { value: '<key>' },
      '--pool': { value: '<name>' },
      '--trap-any': {},
      '--headless': {},
      '--fresh': {},
      '--continue': {},
      '--brief': { value: '<file>' },
      '--bait': { value: '<file>' },
      '--brief-text': { value: '<text>' },
      '--harness': { value: HARNESS },
      '--model': { value: '<m>' },
      '--effort': { value: '<e>' },
      '--follow-up': { value: '<uuid>' },
      '--request': { value: '<id>' },
      '--pr': { value: '<url|number>' },
      '--attach': { value: '<file>', repeatable: true },
      '--for': { value: '<name>|wt:<trap>' },
      '--session': { value: '<id>' },
      '--chore': {},
      '--id': { value: '<uuid>' },
      '--thread': { value: '<thread-id>' },
    },
  },
  ls: { flags: { '--all': {} } },
  status: { flags: {}, positionals: '[<uuid>|<trap-name>|wt:<trap>]' },
  stats: { flags: { '--json': {}, '--per-trap': {} }, maxPositionals: 0 },
  goals: { flags: { '--grounds': { value: '<name>' }, '--session': { value: '<id>' }, '--file': { value: '<md>' } }, flagSubverbs: { '--file': ['recap'] }, positionals: '[<date>|set <line>...|add <text>|rm <n>|done <n>|undo <n>|recap-data [<date>]|recap <date> --file <md>]' },
  focus: { flags: {}, positionals: '<trap>' },
  run: { flags: { '--hosted': {} }, positionals: 'passkey add', maxPositionals: 2 },
  tmux: { flags: {}, positionals: '[<repo>]', maxPositionals: 1 },
  heavy: { flags: { '--bg': {}, '--json': {}, '--history': {} }, positionals: '[-- <command>]' },
  'review-test': { flags: {}, positionals: '<uuid> -- <command>' },
  device: { subverbs: ['ls', 'claim', 'release'], flags: { '--session': { value: '<id>' } }, positionals: '[<name>]', maxPositionals: 2 },
  logs: { flags: { '--follow': {}, '--full': {} }, positionals: '<uuid>' },
  send: { flags: { '--compact': {}, '--session': { value: '<id>' }, '--attach': { value: '<file>', repeatable: true }, '--no-reply': {}, '--pr': { value: '<url|number>' }, '--for-decision': { value: '<key>' }, '--thread': { value: '<thread-id>' } }, positionals: '<uuid>|<trap-name>|wt:<trap> [<message...>]' },
  inbox: { flags: {}, positionals: '<uuid>' },
  attach: { flags: { '--print': {}, '--force': {} }, positionals: '<uuid>' },
  swap: {
    flags: {
      '--harness': { value: HARNESS },
      '--model': { value: '<m>' },
      '--effort': { value: '<e>' },
      '--session': { value: '<id>' },
    },
    positionals: '<uuid>',
  },
  catch: { flags: {}, positionals: '<uuid>' },
  prs: { flags: {}, maxPositionals: 0 },
  pr: {
    subverbs: ['merge-when-green'], positionals: '<owner/repo#n>', maxPositionals: 2,
    flags: { '--by': { value: 'chat|decision:<key>' }, '--method': { value: 'merge|squash' }, '--note': { value: '<text>' }, '--hold': { value: '<reason>' }, '--release-hold': {}, '--clear': {} },
  },
  reports: { flags: { '--json': {} } },
  reviews: {
    subverbs: ['ls', 'explain', 'draft', 'unmute', 'redraft', 'post', 'dismiss', 'decisions', 'answer'],
    flags: { '--json': {}, '--all': {}, '--stale': {}, '--new': {}, '--event': { value: 'COMMENT|APPROVE|REQUEST_CHANGES' }, '--option': { value: '<option-id>' }, '--text': { value: '<answer>' } },
    flagSubverbs: { '--all': ['ls', ''], '--json': ['ls', 'explain', '', 'decisions'], '--stale': ['post'], '--new': ['redraft'], '--event': ['post'], '--option': ['answer'], '--text': ['answer'] },
    positionals: '[<key>] [<decision>]',
  },
  todo: {
    subverbs: ['add', 'done', 'drop', 'snooze', 'skip', 'recheck', 'ls'],
    flags: {
      '--all': {},
      '--json': {},
      '--session': { value: '<id>' },
      '--at': { value: '<time>' },
      '--in': { value: '<30m|2h|3d>' },
      '--every': { value: '<schedule>' },
      '--when': { value: '<trigger>', repeatable: true },
      '--when-all': { value: '<trigger>', repeatable: true },
      '--until': { value: '<time|duration>' },
      '--thread': { value: '<thread-id>' },
    },
    flagSubverbs: { '--all': ['ls', ''], '--json': ['ls', ''], '--at': ['add'], '--in': ['add'], '--every': ['add'], '--when': ['add'], '--when-all': ['add'], '--until': ['snooze'], '--thread': ['add'] },
    positionals: '["<text>"|<id>]',
  },
  attention: { subverbs: ['ack', 'unack', 'ls'], flags: { '--by': { value: '<label>' }, '--json': {} }, positionals: '[<item-key>]' },
  cull: { flags: { '--older-than': { value: '<days>' }, '--idle-hours': { value: '<hours>' }, '--apply': {} } },
  cancel: { flags: { '--session': { value: '<id>' } }, positionals: '<uuid>' },
  report: {
    flags: {
      '--pr': { value: '<url>', repeatable: true },
      '--no-watch': {},
      '--waiting-on': { value: 'review|pr|deploy|person|external|heavy' },
      '--link': { value: '<url>' },
      '--until': { value: '<iso|30m|4h|2d>' },
      '--human-gate': { value: '<check>', repeatable: true },
      '--report': { value: '<file.md>' },
      '--attach': { value: '<file>', repeatable: true },
      '--attach-dir': { value: '<dir>', repeatable: true },
      '--session': { value: '<id>' },
      '--ask': { value: '<command>' },
      '--ask-path': { value: '<file>' },
      '--intent': { value: '<sentence>' },
      '--allow': { value: '<pattern>', repeatable: true },
      '--run': { value: '<script>' },
    },
    positionals: '<uuid> <verb> [note...]',
  },
  watch: {
    subverbs: ['add', 'rm', 'ls', 'check-pr', 'backfill', 'hold', 'release'],
    flags: {
      '--check': { value: '<cmd>' },
      '--for': { value: '<uuid>' },
      '--cursor': { value: '<c>' },
      '--every': { value: '<s>' },
      '--brief': { value: '<template>' },
      '--stream': { value: '<cmd>' },
      '--apply': {},
      '--all': {},
    },
    flagSubverbs: { '--apply': ['backfill'], '--all': ['release'] },
    positionals: '[<key>]',
  },
  soak: {
    subverbs: ['beat', 'title-set', 'stop-listener', 'remember-window'],
    flags: {
      '--trap': { value: '<profile>' },
      '--session': { value: '<id>' },
      '--one': {},
      '--harness': { value: HARNESS },
      '--wait': {},
      '--timeout': { value: '<secs>' },
      '--repo': { value: '<key>' },
      '--link': { value: '<url>' },
      '--remote-link': { value: '<url>' },
      '--name': { value: '<word-word>' },
      '--ticket': { value: '<ticket>' },
    },
  },
  trap: {
    subverbs: ['title-set', 'bypass'],
    flags: { '--session': { value: '<id>' }, '--yes': {} },
    flagSubverbs: { '--session': ['title-set'], '--yes': ['bypass'] },
    positionals: '[<trap> on|off]',
  },
  grant: {
    flags: {
      '--session': { value: '<id>' }, '--grounds': { value: '<name>' }, '--tools': { value: '<tool-glob>' }, '--hosts': { value: '<a,b>' }, '--for': { value: '<15m|1h>' }, '--reason': { value: '<text>' }, '--command': { value: '<prefix>' },
      '--prefix': {},
      '--yes': {},
      '--once': {},
      '--harness': { value: 'claude|codex|any' },
      '--expires': { value: '<iso|30m|4h|2d>' },
      '--path': { value: '<file|dir/>' },
      '--trap': { value: '<name>' },
      '--all': {},
      '--json': {},
    },
    positionals: '[<command...>]',
  },
  grants: { flags: { '--all': {}, '--json': {} }, maxPositionals: 0 },
  revoke: { flags: {}, positionals: '<grant-id>' },
  permissions: {
    subverbs: ['show', 'apply', 'remove', 'propose'],
    flags: { '--yes': {}, '--session': { value: '<id>' }, '--reason': { value: '<why>' },
      '--codex-allow': { value: '<argv-prefix>', repeatable: true }, '--codex-remove': { value: '<argv-prefix>', repeatable: true },
      '--claude-allow': { value: '<Bash-rule>', repeatable: true }, '--claude-remove': { value: '<Bash-rule>', repeatable: true } },
    flagSubverbs: { '--yes': ['apply', 'remove'], '--session': ['propose'], '--reason': ['propose'],
      '--codex-allow': ['propose'], '--codex-remove': ['propose'], '--claude-allow': ['propose'], '--claude-remove': ['propose'] },
  },
  stow: { flags: { '--session': { value: '<id>' }, '--wt': { value: '<trap>' }, '--remove': {}, '--keep': {}, '--force': {}, '--quiet': {} } },
  daemon: { subverbs: ['install', 'uninstall', 'restart', 'status'], flags: { '--interval': { value: '<ms>' }, '--force': {} }, flagSubverbs: { '--force': ['restart'] } },
  pick: { subverbs: ['once', 'install', 'uninstall', 'restart'], flags: {} },
  doctor: { flags: {} },
  upgrade: { flags: { '--dry-run': {}, '--force': {}, '--codex-plugin': {} }, maxPositionals: 0 },
  telemetry: { subverbs: ['status', 'enable', 'disable', 'show'], flags: { '--json': {} }, flagSubverbs: { '--json': ['status'] }, maxPositionals: 1 },
  glass: {
    subverbs: ['stop', 'status', 'install', 'uninstall', 'restart', 'show', 'deliver'],
    flags: { '--port': { value: '<n>' }, '--detach': {}, '--json': {}, '--app': {} },
    flagSubverbs: { '--json': ['show'], '--app': ['show'] },
  },
  pet: { subverbs: ['install', 'uninstall'], flags: { '--binary': { value: '<path>' } } },
  repos: { subverbs: ['add'], flags: { '--pickup': {}, '--key': { value: '<k>' } }, positionals: '[<path>]' },
  init: { flags: { '--scan': {}, '--pickup': {} }, positionals: '[<dir>...]' },
  version: { flags: {} },
  'man:manual': { flags: {} },
  'man:tend': { flags: { '--json': {} } },
  'man:throw': {
    flags: {
      '--plan': {},
      '--dry-run': {},
      '--new': {},
      '--reason': { value: '<text>' },
      '--count': { value: '<n>' },
      '--harness': { value: HARNESS },
      '--request': { value: '<id>' },
      '--bypass': {},
      '--remote-control': {},
      '--stop-stale': {},
      '--timeout': { value: '<secs>' },
      '--all': {},
      '--repo': { value: '<key>' },
      '--grounds': { value: '<name>' },
      '--session': { value: '<id>' },
      '--json': {},
    },
    positionals: '[<trap>...]',
  },
  'man:roster': {
    subverbs: ['set', 'forget'],
    flags: {
      '--repo': { value: '<key>' },
      '--harness': { value: `${HARNESS}|default` },
      '--model': { value: '<m>|default' },
      '--terminal': { value: 'terminal|iterm|tmux|default' },
      '--config': { value: '<key>=<value>', repeatable: true },
      '--session': { value: '<id>' },
      '--force': {},
    },
    flagSubverbs: { '--harness': ['set'], '--model': ['set'], '--terminal': ['set'], '--config': ['set'], '--session': ['set', 'forget'], '--force': ['forget'] },
    positionals: '[<trap>]',
  },
  'man:report': {
    flags: {
      '--grounds': { value: '<name>' },
      '--cursor': { value: '<name>' },
      '--peek': {},
      '--json': {},
      '--session': { value: '<id>' },
    },
  },
  'man:wait': {
    flags: {
      '--timeout': { value: '<secs>' },
      '--peek': {},
      '--grounds': { value: '<name>' },
      '--session': { value: '<id>' },
    },
  },
  'man:helm': {
    flags: { '--session': { value: '<id>' }, '--grounds': { value: '<name>' }, '--label': { value: '<name>' }, '--take': {}, '--harness': { value: HARNESS } },
  },
  'man:chat': { positionals: 'brief|full', subverbs: ['brief', 'full'], maxPositionals: 1, flags: { '--session': { value: '<id>' }, '--grounds': { value: '<name>' } } },
  'man:relieve': { flags: { '--session': { value: '<id>' } } },
  'man:tidy-panes': { flags: { '--apply': {}, '--session': { value: '<id>' } } },
  'man:init': { flags: { '--shared': {}, '--global': {}, '--marker': {} } },
  'man:haul': { flags: { '--timeout': { value: '<secs>' }, '--park': {} } },
  'man:brief': { flags: {} },
  hook: { flags: {}, subverbs: ['session-start', 'user-prompt-submit', 'stop', 'post-tool-use', 'session-end', 'permission-request', 'pre-tool-use', 'grant-check', 'permission-denied'], maxPositionals: 1 },
  'man:file': {
    flags: {
      '--attach': { value: '<file>', repeatable: true },
      '--attach-dir': { value: '<dir>', repeatable: true },
      '--title': { value: '<text>' },
      '--grounds': { value: '<name>' },
      '--session': { value: '<id>' },
    },
    positionals: '<file.md>',
  },
  'man:ask': {
    flags: {
      '--thread': { value: '<thread-id>' },
      '--title': { value: '<question>' },
      '--detail': { value: '<file.md>' },
      '--option': { value: '<label>', repeatable: true },
      '--attach': { value: '<file>', repeatable: true },
      '--withdraw': { value: '<key>' },
      '--report': { value: '<path|dispatch-id|report-key>', repeatable: true },
      '--pr': { value: '<pr-key>', repeatable: true },
      '--show': { value: '<card-or-report-key>' },
      '--replace': { value: '<key>' },
      '--grounds': { value: '<name>' },
      '--session': { value: '<id>' },
      '--run': { value: '<script>' },
      '--input': { value: 'NAME[:secret|:text]', repeatable: true },
      '--cwd': { value: '<dir>' },
      '--timeout': { value: '<5m>' },
      '--output': { value: 'scrubbed|exit' },
      '--interactive': {},
    },
    positionals: '[<dispatch-id>]',
  },
  'man:threads': { flags: { '--grounds': { value: '<name>' } }, positionals: '[<thread-id>]' },
  'man:thread': { subverbs: ['new'], maxPositionals: 1, flags: { '--title': { value: '<text>', required: true }, '--detail': { value: '<file.md>' }, '--link': { value: '<kind:ref>', repeatable: true }, '--grounds': { value: '<name>' }, '--session': { value: '<id>' } }, positionals: 'new' },
  'man:triage': { flags: { '--as': { value: 'bait|thread', required: true }, '--grounds': { value: '<name>' }, '--session': { value: '<id>' } }, positionals: '<thread-id>' },
  'man:discuss': { flags: { '--said': { value: '<text>', required: true }, '--grounds': { value: '<name>' }, '--session': { value: '<id>' } }, positionals: '<title|thread-id>' },
  'man:note': { flags: { '--decided': { value: '<line>', repeatable: true }, '--open': { value: '<line>', repeatable: true }, '--link': { value: '<kind:ref>' }, '--grounds': { value: '<name>' }, '--session': { value: '<id>' } }, positionals: '<thread-id> [<note>]' },
  'man:say': { flags: { '--attach': { value: '<file>', repeatable: true }, '--grounds': { value: '<name>' }, '--session': { value: '<id>' } }, positionals: '<thread-id> <text>' },
  'man:resolve': { flags: { '--outcome': { value: 'answered|dropped|dispatched:<id>|planned:<url>', required: true }, '--note': { value: '<text>', required: true }, '--superseded-by': { value: '<dispatched:id|pr:url|decision:key>' }, '--grounds': { value: '<name>' }, '--session': { value: '<id>' } }, positionals: '<thread-id>' },
  'man:ack': { flags: { '--session': { value: '<id>' } }, positionals: 'decision:<key> ["<what I did>"]' },
  'man:answer': {
    flags: { '--option': { value: '<label>' }, '--text': { value: '<text>' }, '--attach': { value: '<file>', repeatable: true } },
    positionals: '<key>',
  },
  __runner: { flags: {}, positionals: '<active-dir> [work|chore]' },
  '__pool-warm': { flags: {}, positionals: '<pool>' },
  '__heavy-push': { flags: { '--probe': {} }, positionals: '-- <hook> [args]' },
};

for (const [name, spec] of Object.entries(COMMANDS)) {
  if (!name.startsWith('__')) spec.flags['--grounds'] ??= { value: '<name>' };
}
for (const name of ['dispatch', 'send', 'cancel', 'report', 'soak', 'wharf', 'man:helm', 'man:relieve']) COMMANDS[name]!.flags['--request-key'] = { value: '<id>' };
COMMANDS.report!.flags['--file-id'] = { value: '<id>', repeatable: true };
COMMANDS.soak!.flags['--worker'] = { value: '<id>' };
COMMANDS.dispatch!.flags['--boat'] = { value: '<name>' };
COMMANDS['man:wait']!.flags['--after'] = { value: '<cursor>' };

export const PROSE: Record<string, string> = {
  setup: `\`setup reviews\` derives your GitHub login (or --identity), writes a self-contained notify configuration,
enables review notifications, and installs pick. Refuses installation while unrelated issue or PR-feedback pickup is enabled.`,
  dispatch: `Queue work; prints id. Traps by default: the helm's unaddressed work is --trap-any, which waits for a free trap or starts one within the repo cap. --for is sticky. --headless: a headless one-off. --pool uses a warm headless worktree (exclusive with --for/--trap-any). --pr works on that open PR. --attach copies files; --session names the helm. Alias: set --bait. Local repo work: --fresh starts without prior conversation, with the brief and git progress; --continue keeps the session. Default: continue for --for and follow-ups, fresh for unaddressed work. --thread <id> links it to a helm thread.`,
  ls: `Queue, active, and recent done dispatches (--all includes chores). Alias: buoys.`,
  status: `Reconciled state for one dispatch, or all active without an id. A trap name,
wt:<name>, or wt:<id> shows free/busy availability or its stowed/ghosted roster record. Alias: buoy.`,
  focus: `Bring a live trap's recorded session or window forward on this machine.
Accepts its name or id with or without wt:. Reports the focus step, or why it could
not focus. A session link can open on any supported platform; native window
focus requires macOS.`,
  run: `Run cards. passkey add --hosted lets a phone confirm Run on this Mac's cards from the hosted glass:
after the macOS password dialog it opens the hosted glass's pairing page, where the phone makes a passkey.
The link works once, for 5 minutes. This Mac must mirror to the wharf first (lobstah wharf login --mirror).`,
  heavy: `Wrap full suites, builds and pushes in lobstah heavy; lobstah decides when they run.
Commands start when CPU busy is below [heavy].cpuBusyPercent (default 70) over 30 seconds
and memory pressure is normal. Starts are 30 seconds apart, up to maxRunning (default 8).
With no command, shows the line. --history shows 30 days of runs, wait, duration and host CPU.
For a trap, --bg returns at once and posts the exit code and log to this dispatch's inbox.
A headless run with --bg runs in the foreground, since its session ends with its turn.`,
  'review-test': `For review jobs: run one targeted test command in the foreground. It stops the command
after [reviews].testCommandSecs (default 180), or when the job's time left falls to
[reviews].draftReserveSecs, adds "Tests did not finish in N min" to the review, and exits 124.`,
  device: `The machine's fixed device pool from [devices.ios] and [devices.android]. ls shows each device and who holds it.
claim erases and boots an iOS simulator and leases it to this trap; a leased one is refused.
An Android claim prints a -read-only emulator command and its adb serial; several traps may share one.
release shuts the simulator down and drops the lease. A done, failed, paused or needs-decision report, and stow, release for the trap.`,
  tmux: `Open a new Terminal window on this Desktop with its own view of the trap
session: it starts on that repo's window, or the first, and switches windows without
moving other views. Closing the window ends the view, never a trap. Inside tmux or off
macOS it prints the command to run.`,
  logs: `The dispatch's normalized event stream — last 50 events by default,
--full for everything, --follow to tail.`,
  send: `Steer a live chain, queue for pending work, or wake a finished chain as a follow-up; the worker's next note wakes man wait (--no-reply: none). To
choose the follow-up's worker, harness, or model, use dispatch --follow-up with
--for, --harness, or --model. --attach copies files. A claimed helm requires
--session <helm-id>. --compact queues /compact in Claude or the Codex TUI; shared Codex threads use thread/compact/start. Codex traps without an input route swap to a fresh session with git progress. Requires a live local trap. Other sends keep the session. Trap-name messages arrive at its next park. --pr: the follow-up pushes to that PR. --thread <id> links the receiving dispatch to a helm thread.`,
  inbox: `Read and acknowledge pending messages (workers: check at natural checkpoints).`,
  attach: `Open the dispatch's own harness session in its worktree. Refused while
working unless --force; --print shows the command instead of running it.`,
  swap: `Hand an active dispatch to a fresh session — same worktree and brief plus a
git progress note.`,
  catch: `The evidence: branch, commits, PR, session, and the worktree it ran in.`,
  pr: `Record permission to merge when checks pass. A hold waits for non-CI steps.
Use --release-hold to release it, or --clear to cancel. Defaults to --by chat.
The daemon uses the recorded method and respects branch protection.`,
  prs: `List known PR records newest first with state, checks, age, and watch state.
Use watch check-pr <key> to force a refresh of one PR watch.`,
  attention: `Standing attention items with their ack state; \`ack <item-key>\` marks the
current state seen (--by names who), \`unack\` clears it. Display-only: an ack
hides the item from the desktop pet and glass lobs until its state changes — never from man tend --json, man wait, the park, or reminders.
Item keys: <lane>:<uuid> (question, landed), pr:<owner>/<repo>#<n> (pr:*),
watch:<key>, report:<lane>:<uuid> or report:helm:<grounds>:<rid> (report). An unknown key exits 2. --json prints { "attention": [...] },
the same items and fields as man tend --json (the desktop pet reads it), less questions held on the helm's turn (the held column).`,
  cull: `Stop idle worktree servers and containers, then clean up old worktrees and archive old records.
Dry run by default. --apply removes worktrees (--older-than defaults to 14 days) and archives records after [limits].recordRetentionDays (default 30) in ~/.lobstah/archive.
Busy worktrees are kept. --idle-hours sets the external worktree edit window (default 12). The dry run lists each worktree as freed or kept, with why; commits on no remote stay under refs/lobstah/released/<worktree> for [cull].releasedRefDays (default 14).
[cull].worktreeRoots adds agent worktree parents. Servers receive SIGTERM, then SIGKILL after 5 seconds; containers receive docker stop.
Disk previews measure targets; --apply reports free-space changes. Simulators and AVDs outside [devices], older than 48 hours and not booted, are deleted too.
Daemon disk cleanup uses [limits].retentionDays and [limits].releaseOnMerge.`,
  cancel: `Request cancellation. Claimed work winds down at the claimant's next check;
unclaimed queue items finalize immediately with an audit record. With a
claimed helm this requires --session <helm-id>.`,
  report: `Status write path: working | needs-decision | blocked | paused | done | failed. After \`--\` all is note. \`--pr <url>\` on any verb but failed records the PR and, like \`paused --waiting-on pr|review\`, registers its watch (--no-watch opts out).
--waiting-on, --link, --until: what a pause waits on, and when it ends. --human-gate <check>: repairs skip a check only a person passes. A trap's done records its HEAD (--session). done|failed --report <file.md> files a findings page; --attach adds its images, --attach-dir a folder of them under the page. needs-decision --ask <command> or --ask-path <file>: a refused call, carded as Allow once, Allow always, No; --allow <pattern> with an --intent <sentence> label propose allowing that kind of action. needs-decision --run <script> proposes a script to the helm for a run card.`,
  goals: `Today's daily goals, or a past YYYY-MM-DD. The day starts at 04:00 local ([helm].timezone overrides the system zone).
${GOAL_WORDING_RULE}
set replaces today's lines; add appends one; rm removes the displayed line number. Edits are allowed all day.
done <n> checks off a goal without removing it; undo <n> unchecks it. recap saves a markdown recap, retaining task markers.
recap-data prints retained dispatch, PR, card and optional closed todo facts for yesterday (or <date>). Files: ~/.lobstah/goals/<grounds>/<date>.md; editable by hand. Writes are helm-gated.`,
  stats: `Catches: dispatches that finished done. catchesToday counts the local day;
totalCatches counts all time. Both live in stats.json, which cull folds into
before deleting, so they survive it; so does a per-local-day count (400 days),
which the glass's Stats tab draws. --per-trap adds each trap's total under
its persistent name. TOON by default; --json for the same fields. This command
sends nothing; see \`lobstah telemetry\` for the separate daily sharing.`,
  todo: `The helm's own todo list, kept per grounds so it survives restarts and compaction. add "<text>" records one; done and drop close it; ls (or bare) lists open ones (--all adds closed). recheck requests a todo and goals pass now. Open todos show in man tend, man report, the glass and every session start; a done one stays checked until 04:00. A trap gets none.
add --at <time> or --in <duration> gives one a time; snooze <id> --until <time|duration> sets or moves it. Quiet until then. At its time man wait and the Stop hook wake the helm once with todo-due; overdue until done, snooze or drop. add --every "daily 09:00"|"weekdays 09:00"|"weekly fri 09:00" repeats it: done moves it to the next occurrence, skip passes one, drop ends it. Missed runs fire once. add --when <trigger> wakes on any, --when-all on all, with --at or --in as a deadline: card:<key>, dispatch:<id> done|blocked|needs-decision|failed (refused once the dispatch is done or failed: wait on the follow-up id that send prints), pr:<o>/<r>#<n> merged|closed|green (registers a watch if none; merged also fires on closure without merging), trap:<name> free. add --thread <id> ties it to a helm thread: the thread keeps tracking until the todo closes, and an overdue or stale todo hands the thread back to the person.
24-hour, in [helm].timezone: "fri 09:00", "tomorrow 09:00", "09:00", "thu", "2026-11-06 09:00", "2026-11-06T14:00Z". A day runs 04:00 to 04:00.
Todos are for the helm or the user, for the next few days. A repeating todo can run longer. For anything longer, or work someone else could pick up, use your issue tracker.`,
  reports: `Every filed report, newest first: key, title, author (trap name, headless,
or helm), the dispatch or helm grounds, when it was filed, and whether it is
acked. \`lobstah attention ack <key>\` acks one.`,
  reviews: `List requests; --all adds history. explain shows holds; decisions lists questions; answer records your choice.
draft starts held requests; unmute resumes muted PRs; redraft retries (--new starts a new round); dismiss deletes drafts.
post --event sends the matching verdict (default COMMENT). Answer every decision first; approvals require no blockers.`,
  watch: `Stand watch on something external; bare \`watch\` lists. \`watch add pr:<o>/<r>#<n>\`
installs the shipped PR check; with --for, a check that fails after the first
(baseline) check forks a CI-fix continuation (pick only). Only \`watch add\`,
\`report --pr\`, a trap's beat, and \`watch backfill --apply\` register; reads never do.
\`watch hold <key> [--for <id>]\` holds PR repairs (--for ends it); \`watch release <key>|--all\` frees holds/cap.`,
  soak: `Volunteer as worker. End your turn: Stop waits without waking on quiet deadlines. --wait does the same for hookless sessions; --timeout 0 probes once. Idle traps auto-stow after [soak].idleStowMins (60 by default), keeping the worktree. --trap <profile> uses a configured plain folder. Primary checkout or --repo creates worktrees/soak-<trap> from trunk: cd there.
Sessions reuse traps. --one stows after a catch; --name, --link set name, URL; --remote-link: the https://claude.ai/code/… URL Claude printed.
--wait renews quiet deadlines; \`soak stop-listener\` ends only yours. --ticket or LOBSTAH_TRAP_TICKET: a reserved trap. Names the tab. \`soak beat\`: hook.`,
  trap: `\`trap title-set\` = \`soak title-set\`. Traps start with \`man throw\`.
\`trap bypass <trap> on|off\` (a person; --yes skips confirmation): the trap's next start runs with no permission checks
(Claude Code --dangerously-skip-permissions; Codex --dangerously-bypass-approvals-and-sandbox). For isolated machines only.
\`trap grant|grants|revoke\` = \`grant|grants|revoke\`.`,
  grant: `A person grants a command/path, or --tools for one session (15m default, 4h max).
Agents use grant request to ask in glass. Prefixes never cover shell joiners; --yes skips terminal confirmation.
grant ls [--all] [--json] lists grants, with intent, patterns, expiry, uses and last use. grant revoke <id> takes one away; anyone may.`,
  grants: `What a person has granted: id, what, once or always, harness, trap, who, when, uses.
--all adds spent, expired and revoked grants. A trap checks a relayed approval here.`,
  revoke: `Revoke a grant by id. Anyone may take a permission away.`,
  permissions: `Claude/Codex permission profile. Bare or show prints the diff; apply/remove back up and ask first (--yes skips the question).
apply/remove are person-only terminal actions; they merge user settings, Codex policy and rules while keeping other settings.
propose requires the claimed helm and --reason; the glass offers Approve, Reject and Edit, with no CLI approval path.
Repeat --codex-allow/--codex-remove with argv prefixes, or --claude-allow/--claude-remove with narrow Bash rules.`,
  stow: `Sign off (worktree or --wt/--session): unfinished catches requeue; done/failed
finalizes; unread messages wait the grace. Keeps the worktree; --remove removes one
soak created unless dirty, untracked, unpushed, or without upstream (says why);
--remove --force discards unsaved files. --wt withdraws reservations.
Only a claimed helm may stow another session (pass its --session).
Clears the tab name sign-on set.`,
  daemon: `The supervisor process (claims, worktrees, liveness, restarts). install
writes + loads a launchd agent / systemd user unit; restart restarts it and
waits for the new heartbeat (refused while dispatches are active, unless
--force); status shows installed, running, pid, version, heartbeat age.`,
  pick: `Run enabled tracker, review-request and watch loops. install prints which loops will run for each repo,
including warnings for issue and PR-feedback pickup, before loading its user service. uninstall and restart manage that service.`,
  doctor: `Check binaries, config, repos, harnesses, the daemon heartbeat, and the
desktop pet (installed, running, whether its last read worked); exit 1 on
failures.`,
  upgrade: `Install the latest CLI with the package manager that installed it, update
lobstah's Claude Code and Codex plugins, trust its Codex hooks again and
restart idle Codex traps when [codex] trustHooksOnUpgrade is on (asks once in
a terminal while unset), then restart the daemon. --dry-run prints the plan
and changes nothing. --force restarts the daemon during headless dispatches.
--codex-plugin installs only the Codex plugin, pinned to this CLI's release.`,
  pet: `The desktop pet (macOS): attention questions crawl across the screen as
the lobster, each with its question in a speech bubble; clicking one opens
the helm. install builds it from its sources (swift build), stamps it with
this version under ~/.lobstah/bin, and writes a login LaunchAgent; --binary
installs your own build. doctor flags a pet behind the CLI; a daemon restart
rebuilds it. Quitting sticks until next login; uninstall removes the agent.`,
  glass: `The spyglass: tend as a live localhost web page — attention, dispatches,
traps, notices, merge view. Read-only, on 127.0.0.1: looking steers nothing.
--detach runs it in the background; stop, status, install, uninstall, and
restart manage it. show <#hash> asks an open glass page to show a tab, a
#decision/<key>, or a #report/<key> (--json for the pet).`,
  telemetry: `Anonymous daily usage (PRIVACY.md): catches, generated traps, worker metadata,
helm presence, bucketed boats/grounds, wharf use/access and catch splits, version/platform.
Unknown history stays unknown; install id is never account-linked. Separate clock/connection.
status (default; --json) shows sharing and controls. show prints the exact JSON.
enable / disable set [telemetry] share. Any switch turns sharing off:
share = false, LOBSTAH_TELEMETRY=0, DO_NOT_TRACK=1, CI set.`,
  repos: `List configured repos, or detect one and append its [repos.*] block.`,
  init: `Create ~/.lobstah + config; --scan appends a [repos.*] block per repo found
under the given directories.`,
  version: `The installed lobstah version.`,
  'man:manual': `The lobstah man's manual (bare \`lobstah man\`). Each subcommand takes --help:
helm, relieve, chat, init, brief, haul: sign on, step down, set chat detail, the hooks.
wait, report, tend: get woken, read the delta, tend the fleet. throw, roster, tidy-panes: traps.
ask, ack, answer: cards for the human. file: the helm's own report.
threads, thread new, triage, discuss: conversations with the person.
say: message the person. note: notes and links on the thread for tracking.
resolve: close a conversation with its outcome.`,
  'man:tend': `The whole-fleet pass: verdict, unanswered questions, each work item's chain,
PR, and merge gate, then the open cards and open threads. Pure disk read.`,
  'man:throw': `Bring roster traps back, or start fresh, and wait until they listen; live/starting traps refuse.
<trap>: one; --all: grounds; --repo: one repo; --new [--count N] [--request <id>]: fresh traps.
--new shows reusable traps; --reason is required when any exist and never overrides the repo's traps cap.
--dry-run (or --plan) launches nothing. Traps start in auto (or a roster permissionMode); --bypass: a person's. --remote-control: this Claude trap starts in Remote Control, where Claude's own setting doesn't; this Codex trap attaches to Codex's shared server, so a paired phone can drive it ([soak].codexRemoteControl: every Codex trap). --stop-stale: stop a leftover Codex process holding the trap's thread first.`,
  'man:roster': `Every trap that signed on, kept through stow, ghost sweep, and cull. set (the
helm's) saves how a throw starts it; default or key= clears a field. forget removes a
stowed trap's record, worktree, and protected ref (refused while it has unpushed commits).`,
  'man:report': `The delta since the last report: landed, arisen, still-waiting, verdict.
Advances the cursor unless --peek — the acknowledgment man wait's timeout
digest defers to. --grounds scopes digest and cursor to one helm's territory
(that helm's alone). Reserved for the claimed helm; identify with --session
(defaults --grounds to its own).`,
  'man:helm': `Take the helm: sign this session on as the one lobstah man for its grounds.
Prints the charter, enables the Stop hook, and gates the digest.
Sign-on records who the man is (harness, directory, host; --label names it).
A live foreign holder refuses without --take; a stale one is claimable.
The session id resolves --session, then hook stdin, then
$CLAUDE_CODE_SESSION_ID — so inside Claude Code no flag is needed.`,
  'man:chat': `Set this grounds' helm chat to brief or full without a config edit or restart.
Brief points at cards instead of repeating their detail and keeps routine wakes quiet.
The seat retains the override on re-sign and takeover. A terminal user or this grounds' helm may change it.`,
  'man:tidy-panes': `List the panes on lobstah's tmux server to tidy: dead panes, and duplicate Codex panes whose
thread another Codex process holds (they show "open in another app" and never take a turn).
The pane holding a thread is never touched. --apply stops each duplicate's Codex and closes the panes.`,
  'man:relieve': `Step down from the helm; a displaced predecessor's stand-down notice is
cleared too.`,
  'man:wait': `Block until a dispatch or watched source needs attention; exit 3 on timeout,
showing the man report delta (a peek) when something changed. --peek never
blocks: it shows standing events unconsumed, else \`standing: none\`, exit 0
(no --timeout). A claimed helm reserves this verb — identify with --session
(heartbeats the helm, defaults --grounds to its own).`,
  'man:init': `Install the haul Stop hook into Claude settings; --marker touches
.lobstah-man to arm this directory.`,
  'man:haul': `Stop-hook entry: standing attention blocks immediately. In arm mode,
work in flight requires a live watcher or the hook blocks with the arm command.
--park or [helm].park = "block" waits in the hook instead. Every helm turn end counts the open cards
and threads on the grounds in one line; open cards never block it alone.`,
  'man:file': `File a markdown page as the helm's own report, under its grounds (reports/<grounds>/<rid>/).
--attach copies an image the page links by bare filename or by a path under the page's directory
(shots/01.png); --attach-dir <dir> copies every image in a folder under it. The filed copy links each
by its stored name. A path out of the page's directory is refused. --title overrides its first # heading.
The glass shows it on the deck; \`lobstah attention ack <key>\` acks it.`,
  'man:ask': `A card in the glass until answered or withdrawn (--replace swaps one); the answer wakes man wait. PR links in the title or detail attach up to five PRs. Explicit --pr context comes first (16 references total). --detail images show inline (https or --attach paths).
--run <script>: a run card, which the glass runs once confirmed, --input values on stdin. Helm only.`,
  'man:ack': `Ack a card's answer: you took it up, and the note says what you did. Until then the answered
card spins in the glass and blocks your turn end. The glass shows the ack, then clears the card. Helm only.
On a card in a conversation, the note also posts there.`,
  'man:answer': `Answer a decision (or a raw question's <lane>:<id>) as the glass does.
Stores the answer; the helm's man wait receives it as decision-answer.`,
  'man:threads': `List conversations on these grounds, or read one with its notes, rounds and cards.`,
  'man:triage': `Classify a new glass message as bait or a discussion thread. Helm only.`,
  'man:discuss': `Record an open exchange from chat, or append a chat round to its existing thread. Helm only.`,
  'man:thread': `new: start a conversation for the person, unread until shown; prints its id and glass URL. --detail is your first message, such as a summary of the chat so far. --link (repeatable) takes the kinds man note does. Link more with man ask --thread, man note --link, and dispatch or send --thread. Helm only.`,
  'man:note': `Notes and links on the thread for tracking: --decided and --open each set that whole list; --link adds dispatched:<id>, report:<key>, planned:<https-url>, pr:<url> or decision:<key> (an existing card). Helm only.
Message the person: \`lobstah man say\`.`,
  'man:say': `Message the person in a conversation, with optional --attach files. It shows as unread in the glass. Helm only.
Ask for an answer: \`lobstah man ask --thread\`.`,
  'man:resolve': `Close a conversation with its outcome and a one-line note. While linked work is unfinished it tracks instead; man wait closes it when the work finishes and hands it back if work stalls. --superseded-by dispatched:<id>|pr:<url>|decision:<key> replaces its failed dispatches and tracks the replacement. The person can reopen it. Helm only.`,
  'man:brief': `SessionStart-hook entry point: announce the session id and fleet state into
the conversation.`,
  hook: `The plugin hook entry points. Each detects the session's role (helm, trap, or
neither): session-start runs man brief, user-prompt-submit adds a helm card reminder,
stop runs man haul (--park, --timeout), post-tool-use runs soak beat, session-end
runs stow --quiet. The older commands stay as aliases. permission-request and
grant-check allow a call a grant covers; permission-denied files a refused command as a card.`,
  __runner: `Internal: run one dispatch inside the compiled binary (the daemon re-execs
itself with this verb). Not for direct use.`,
  '__heavy-push': `Internal: the git hook shim's pre-push. Waits for CPU and memory admission, then runs the repo's own hook.`,
  '__pool-warm': `Internal: one warm-up pass over a worktree pool (the daemon re-execs itself
with this verb). Not for direct use.`,
};

const SYNOPSIS_WRAP_COLUMNS = 78;
const SYNOPSIS_CONTINUATION_INDENT = '  ';

export function synopsis(cmd: string): string {
  const spec = COMMANDS[cmd];
  if (!spec) return `lobstah ${cmd.replace(':', ' ')}`;
  const parts = [`lobstah ${cmd.replace(':', ' ')}`];
  if (spec.subverbs) parts.push(`[${spec.subverbs.join('|')}]`);
  if (spec.positionals) parts.push(spec.positionals);
  for (const [flag, f] of Object.entries(spec.flags)) {
    const body = f.value ? `${flag} ${f.value}` : flag;
    parts.push(f.required ? body : `[${body}]`);
  }
  const lines: string[] = [];
  let line = '';
  for (const part of parts) {
    const candidate = line === '' ? part : `${line} ${part}`;
    if (candidate.length > SYNOPSIS_WRAP_COLUMNS && line !== '') {
      lines.push(line);
      line = `${SYNOPSIS_CONTINUATION_INDENT}${part}`;
    } else {
      line = candidate;
    }
  }
  lines.push(line);
  return lines.join('\n');
}

export function usageFor(cmd: string): string | undefined {
  if (!COMMANDS[cmd]) return undefined;
  const prose = PROSE[cmd];
  return prose ? `${synopsis(cmd)}\n${prose}` : synopsis(cmd);
}

export class UsageError extends Error {}

export type FlagValue = string | string[] | true;

export interface ParsedArgs {
  flags: Map<string, FlagValue>;
  positionals: string[];
  help?: boolean;
  error?: string;
}

export function parseArgs(cmd: string, args: string[]): ParsedArgs | undefined {
  const spec = COMMANDS[cmd];
  if (!spec) return undefined;
  const flags = new Map<string, FlagValue>();
  const positionals: string[] = [];
  const fail = (error: string): ParsedArgs => ({ flags, positionals, error });
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!tok.startsWith('--')) {
      if (positionals.length === 0 && spec.subverbs && !spec.subverbs.includes(tok)) {
        return fail(`unknown ${cmd} subcommand "${tok}" (expected ${spec.subverbs.join(' | ')})`);
      }
      positionals.push(tok);
      continue;
    }
    if (tok === '--help') return { flags, positionals, help: true };
    const f = spec.flags[tok];
    if (!f) return fail(`unknown flag ${tok} for ${cmd.replace(':', ' ')}`);
    let value: FlagValue = true;
    if (f.value) {
      if (i + 1 >= args.length) return fail(`flag ${tok} needs a value (${tok} ${f.value})`);
      value = args[++i]!;
    }
    if (f.repeatable) {
      const previous = flags.get(tok);
      flags.set(tok, [...(Array.isArray(previous) ? previous : []), value as string]);
    } else if (!flags.has(tok)) {
      flags.set(tok, value);
    }
  }
  for (const [flag, allowed] of Object.entries(spec.flagSubverbs ?? {})) {
    if (flags.has(flag) && !allowed.includes(positionals[0] ?? '')) {
      return fail(`flag ${flag} requires ${cmd.replace(':', ' ')} ${allowed.join(' | ')}`);
    }
  }
  if (spec.maxPositionals !== undefined && positionals.length > spec.maxPositionals) {
    return fail(`${cmd.replace(':', ' ')} takes no positional arguments`);
  }
  return { flags, positionals };
}
