#!/usr/bin/env node
import { createCodexTrapWatch } from './codex-trap-watch.js';
import { soakPark } from './trap-park.js';
import { configuredReviewTools } from './review-tools.js';
import { checklistSummary } from './checklists.js';
import { validateAssistanceParent, configuredTrapViews, withConfiguredTrapSlot, backendScopes, refreshHostedViews } from '@lobstah/core';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyHeavyHooks, unmuteReview } from '@lobstah/core';
import type { Config, GrantIntent, RunCard } from '@lobstah/core';
import { selectRepoTrap } from '@lobstah/core';
import {
  IdleWait,
  hiddenMarker,
  retireRunnerPr,
  listReviews,
  latestRound,
  readRoundDraft,
  markReviewSeen,
  acknowledgeReview,
  resetWaitBackoff,
  injectedPrompt,
  goalDate,
  addGoal,
  removeGoal,
  previousGoalDate,
  readGoals,
  setGoals,
  setGoalDone,
  setGoalsRecap,
  workerLabel,
  addTodo,
  closeTodo,
  completeTodo,
  formatTodoRecurrence,
  formatTodoTime,
  todoWaitingOn,
  listTodos,
  nextOccurrenceAfter,
  parseTodoDuration,
  parseTodoRecurrence,
  parseTodoTime,
  parseTodoUntil,
  skipTodo,
  snoozeTodo,
  TodoError,
  acknowledge,
  isParked,
  isVerb,
  waitingFields,
  waitingText,
  waitingView,
  activityLine,
  activityView,
  DEFAULT_LIMITS,
  readActivity,
  attachmentBlock,
  AttachmentError,
  addWatch,
  appendStatus,
  activeIds,
  cancelRequested,
  codexInvocation,
  hasOpenCatch,
  heartbeatTrap,
  listTraps,
  trapAvailability,
  guardNewTraps,
  reusableTraps,
  readTrap,
  trapByAddress,
  trapIdForName,
  reservationByAddress,
  reservationForTicket,
  dropReservation,
  withdrawReservation,
  reserveTrap,
  expireReservations,
  TRAP_TICKET_ENV,
  TRAP_TICKET_RE,
  DEFAULT_TRAP_START_SECS,
  trapStartCommands,
  listRequests,
  readRequest,
  closeRequest,
  trapLabel,
  trapNamer,
  trapAddressText,
  nameTrapsIn,
  trapSessionTitle,
  unknownTrapMessage,
  readSessionClaim,
  releaseCatch,
  signOnTrap,
  stowTrap,
  protectTrapRevision,
  recordRosterRevision,
  planThrow,
  throwTerminalText,
  TrapStartingError,
  listRoster,
  parseIntentPattern,
  validateIntent,
  GrantError,
  rosterByAddress,
  setRosterProfile,
  isTerminalApp,
  terminalAppName,
  trapBySession,
  trapIdAbove,
  askTrapTitle,
  confirmTrapTitle,
  countTitleReminder,
  TITLE_REMINDERS,
  trapIdAt,
  anchoredWorktree,
  readTrapAnchor,
  soakWorktreeFor,
  TRAP_ANCHOR_FILE,
  worktreesDir,
  sendTrapMessage,
  unhandledTrapMessages,
  releaseSignedOff,
  recentlySignedOff,
  acknowledgeTrapMessage,
  bounceTrapMessages,
  cancelQueued,
  unseenNotices,
  noticeFilterForGrounds,
  dispatchProgress,
  trapWorkingStop,
  resumeTrapTurn,
  dispatchQueueReason,
  consumeRelievedNotice,
  groundsErrors,
  displayGrounds,
  storageGrounds,
  captureWindow,
  captureHarnessProcess,
  rememberReservationWindow,
  captureProcess,
  reapDeadTrapPanes,
  endingProcessOwnsTrap,
  harnessAncestorPid,
  rosterTrapForSession,
  sessionHolders,
  sessionHolderText,
  endHarnessProcess,
  heartbeatHelm,
  helmChat,
  setHelmChat,
  consumeHelmChatChange,
  expectReply,
  takeReplies,
  dueUnanswered,
  ageLabel,
  helmGate,
  helmLabel,
  helmOf,
  liveHelms,
  relieveHelm,
  groundsList,
  resolveGrounds,
  takeHelm,
  noticeWakes,
  wakeFloorMs,
  listWatches,
  watchErrorCell,
  pendingWatchEvents,
  readWatchEvents,
  holdWatch,
  releaseHeldWatches,
  resetRepairStreaks,
  readEvidence,
  dispatchPrUrls,
  removeWatch,
  runWatchCheck,
  watchDue,
  loadConfig,
  lobstahHome,
  lobstahVersion,
  mergeEvidence,
  unhandled,
  configPath,
  poolViews,
  copyAttachments,
  dispatchAttachmentsDir,
  enqueue,
  ensureLayout,
  eventsPath,
  laneDirs,
  laneOf,
  lastEventAt,
  readStatusLog,
  questionEntry,
  reconcile,
  displayState,
  queuedAt,
  requestCancel,
  sendMessage,
  commitQuestionAnswer,
  storedDescriptor,
  dispatchWorktree,
  trapAttachmentsDir,
  toonHelp,
  toonKV,
  toonTable,
  VERBS,
  cutPrTitle,
  parsePrRef,
  prBadge,
  readPr,
  prNewestFirst,
  readPrs,
  handoffNote,
  resolveSessionHarness,
  codexDesktopThread,
  CODEX_DESKTOP_THREAD,
  worktreeProgress,
  validRemoteLink,
  validSessionLink,
  linkMismatch,
  ReportError,
  reportMarkdownPath,
  dispatchReportKey,
  readReport,
  releaseHeldQuestions,
  askDecision,
  withdrawDecision,
  ackDecision,
  decisionHandoff,
  prepareRunCard,
  findRunProposal,
  proposeRunScript,
  RunCardError,
  RUN_DECLINE_OPTION,
  DecisionError,
  decisionDir,
  telemetryCliRun,
} from '@lobstah/core';
import type { Descriptor, HarnessEnding, Lane, Notice, NoticeKind, ReplyEvent, RepoConfig, ReportMeta, SentExpectation, TodoDueEvent, Watch, WatchAttention } from '@lobstah/core';
import { removeIfSafe } from '@lobstah/worktree';
import { attentionNow, captureWaitBaseline, daemon, freshWakeEvents, killGroup, pausedDecisionWakes, pidAlive, type PausedDecisionWait } from '@lobstah/supervisor';
import { dismissReviewRound, draftReviewOnDemand, postReview, redraftReviewRound, runPickup } from '@lobstah/pick';
import { mergeHaulHook } from './hooks.js';
import { recordHookFailure } from './hook-failures.js';
import { advanceCursor, buildDigest, dueHelmDigest, renderDigest, repoOf } from './digest.js';
import { readCursor } from './reported.js';
import { createCodexServerWatch, nameCodexThread, stopCodexThread, type CodexThreadStop } from './codex-server.js';
import { createCodexClaimWatch } from './codex-claim-watch.js';
import { createIdleTrapWatch } from './idle-traps.js';
import { createTrapPaneWatch } from './trap-panes.js';
import { createUsageLimitWatch } from './usage-limit-watch.js';
import { compactDispatchSession, compactTrapSession } from './trap-compact.js';
import { swapTrapCatch } from './trap-swap.js';
import { dispatchUsageLimit, queuedDescriptor } from '@lobstah/core';
import { createTurnWaits } from './turn-waits.js';
import { createCodexHookWatch } from './codex-hook-watch.js';
import { createAutomaticUpgradeWatch } from './automatic-upgrade.js';
import { createPrQuestionWatch, publishDispatchQuestions } from './pr-questions.js';
import { questionPark } from '@lobstah/core';
import { deliverHelmPass, helmPassNotice } from './helm-pass.js';
import { charter, HELM_REMINDER, HELM_STOP_REMINDER, helmChatRule } from './charter.js';
import { buildBriefContext, titleReminder } from './brief.js';
import { attentionKindLabel, answeredCardRows, buildTendReport, openCardRows, renderAnsweredCards, renderOpenCards, renderTend, poolRows, POOL_COLUMNS, walkingAttention } from './tend.js';
import { runCullWithServers } from './cull.js';
import { claimDevice, deviceViews, formatDeviceList, releaseDevice, releaseDevicesOnReport, releaseTrapDevices, runDeviceCull } from './devices.js';
import { telemetryCommand } from './telemetry.js';
import { worktreeView } from './worktree-view.js';
import { livenessView } from './liveness-view.js';
import { backgroundCuller, runCullWorker } from './background-cull.js';
import { createChoreWorktreeHooks } from './chore-worktrees.js';
import { MANUAL } from './manual.js';
import { ackHelmCard, decisionEvent, decisionLine, decisionThreadNext, reusedTitleCard, type HelmCardAck } from './decisions.js';
import { staleThreadNoticeFields, threadReplyNext } from './thread-notices.js';
import { readHelmPassRequest, requestHelmPass } from '@lobstah/core';
import { answeredCardsDueAtStop, openItemsAtStop } from './open-cards.js';
import { helmStopLine } from './chat-asks-at-stop.js';
import { answerKey } from './decision-answer.js';
import { runDoctor } from './doctor.js';
import { serveGlass } from './glass.js';
import { requestShow, validShowHash } from './glass-presence.js';
import { decisionHash } from '@lobstah/glass-ui';
import { focusTrap } from './focus.js';
import {
  glassLines,
  glassPort,
  glassStatus,
  glassUrl,
  probeGlass,
  readGlassState,
  refreshStaleGlass,
  startDetachedGlass,
  stopGlass,
} from './glass-lifecycle.js';
import { installPet, refreshStalePet, uninstallPet } from './pet.js';
import { installService, restartService, serviceInstalled, uninstallService } from './service.js';
import { activeDispatchCounts, awaitHeartbeat, daemonStatus, readHeartbeat, restartRefusal, RESTART_WAIT_MS } from './restart.js';
import { appendRepoBlock, configuredRepoKeys, configuredRepoPaths, detectRepo, scanForRepos } from './repos.js';
import { pruneStaleAcks, removeAck, writeAck } from './acks.js';
import {
  addPrWatch,
  autoRegisterPrWatch,
  backfillPrWatches,
  syncPrWatches,
  runDueManWatches,
  pollSecs,
  removePrWatch,
  runPrCheck,
} from './pr-watch.js';
import { deliverPrRepairs, holdCancelledRepair, recordPushFailure, recordReportedGates, stampRepairerBeat } from './pr-repair.js';
import { mergeRequestedPrs, mergeRequestedStacks } from './pr-merge.js';
import { createRunCleanup } from './run-cleanup.js';
import { clearUntrackedPrRecord, finishResolvedWaits, observeWaitedPrs, registerWaitWatches, waitWarning } from './pr-waits.js';
import { dispatchPrDiscovery, recordDispatchPrs } from './pr-stack.js';
import { canon, inspectSoakSite, readHookStdin } from './soak-site.js';
import { digestWakeKeys, helmWakeKeys, wakeIndex } from './wait-wakes.js';
import { createTrapDispatchScheduler } from './trap-dispatch.js';
import { backText, batchText, freshProfile, harnessCommand, launchShellText, launchedText, nextStartMode, onCodexServer, startMode, throwBatch, throwTrap } from './throw.js';
import { repoTrapRows, trapSummary } from './trap-list.js';
import { trapPrWaitAsDone } from './trap-pr-wait.js';
import { createSoakWorktree, discardSoakWorktree } from './soak-worktree.js';
import { ForgetRefusedError, forgetTrap } from './forget.js';
import { setTerminalTitle, trapTabTitle } from './terminal-title.js';
import { runBeat } from './beat.js';
import { fileDispatchReport, fileHelmReport, reportRows, unattachedDecisionWarning, unattachedWarning } from './report-file.js';
import { answerHeldReviewDecision, heldDecisionOptionsText, heldDecisionRows, reviewRows, ignoredReviewRequestRows, statusReviewRows, explainReview } from './reviews.js';
import { briefPrMentions, resolvePrTarget } from './pr-target.js';
import { createTodoFiring, emitTodoDue, helmTimezone, prepareTodoTriggers, quietGoalsNudge, renderTodoList, takeTodoDue, todoDueLine, todoTable, todoViews, watchTriggerPr } from './todo.js';
import { explainRefusal, resolveSessionId, type ResolvedSession } from './session-id.js';
import { UsageError, parseArgs, usageFor, decisionReferences, type FlagValue } from './usage.js';
import { listThreads, readThread, startThread, startHelmThread, postThread, sayThread, triageThread, noteThread, resolveThread, threadView, threadSummaries, remindThreads, noticeStaleThreads, expireIdleThreads, trackThreads, checkThreadForLink, linkThreadDispatch, ThreadError } from '@lobstah/core';
import { pluginBehindLine } from './plugin-version.js';
import { detectHarness } from './harness-detect.js';
import { alreadyArmed, armWatcher, awaitWatcher, liveWatcher, processGone, sessionWatcher, stopWatcher } from './watchers.js';

function soleTrapForStow(sessionId: string, quiet: boolean): string | undefined {
  const manned = listTraps().filter((t) => t.sessionId === sessionId);
  if (manned.length < 2) return manned[0]?.trapId;
  if (quiet) return undefined;
  throw new Error(`several traps share session ${sessionId}: ${manned.map((t) => trapLabel(t)).join(', ')}. Stow one by name with \`lobstah stow --wt <name>\`.`);
}

const HELP = `lobstah — supervision framework for coding agents

work (humans and agents):
  dispatch (--repo <key> | --pool <name>) (--brief <file> | --brief-text <text>)   (alias: set --bait)
           [--harness claude|codex] [--model <m>] [--effort <e>]
           [--follow-up <uuid>] [--attach <file> ...] [--for <trap-name>|wt:<trap> | --trap-any | --headless] [--chore] [--id <uuid>]
           [--pr <url|number>] [--fresh | --continue]
                                  queue a supervised dispatch; prints the id.
                                  --pr works on that open PR: the runner
                                  pushes no lobstah/<id> branch and opens no
                                  PR; the worker pushes to the PR's branch.
                                  --fresh starts without prior conversation;
                                  --continue keeps the session. Default: fresh
                                  for unaddressed work, continue for --for
                                  and follow-ups.
                                  --for addresses the work to a signed-on
                                  worktree (sticky: waits for that trap,
                                  never falls back headless; session:<id>
                                  resolves to its trap). --trap-any queues at once;
                                  the daemon reuses free traps, then starts
                                  stowed or new traps within the repo's cap.
                                  The helm's unaddressed work defaults to
                                  --trap-any. --headless runs a one-off on a
                                  headless worker; no trap takes it.
                                  --pool runs it in a
                                  warm worktree of [pools.<name>]: reset to a
                                  fresh branch, new session
  ls [--all]                      queue, active, recent done      (alias: buoys)
  stats [--per-trap] [--json]     catches (dispatches finished done): today
                                  and in total; --per-trap adds each trap's
                                  total
  attention [--json | ack <item-key> [--by <label>] | unack <item-key>]
                                  standing attention with ack state (--json:
                                  { attention } as in man tend --json); an ack
                                  hides an item from the pet and glass lobs
                                  until its state changes (display-only —
                                  never from the helm's wakes)
  status [<uuid>|<trap-name>]     reconciled state or live trap   (alias: buoy)
  focus <trap>                    bring a live trap's recorded window forward
  tmux [repo]                     open a new Terminal view of the tmux trap session
  logs <uuid> [--follow|--full]   the normalized event stream (last 50 events
                                  by default; --full for everything)
  send <uuid>|<trap-name>|wt:<trap> [--attach <file> ...] [--no-reply] [--pr <url|number>] [--for-decision <key>] [--compact] [--] [<message>]
                                  steer a live chain, queue for its pending
                                  member, or wake finished work as a follow-up;
                                  (arrives at its next park; undeliverable
                                  messages bounce to the helm). The worker's
                                  next note wakes man wait as a reply;
                                  --no-reply expects none; --for-decision acks
                                  that card's answer once the send is made
  inbox <uuid>                    read and acknowledge pending messages
                                  (workers: check at natural checkpoints)
  attach <uuid> [--print] [--force]
                                  open the dispatch's own harness session in
                                  its worktree (claude --resume / codex resume)
  swap <uuid> [--harness claude|codex] [--model <m>] [--effort <e>]
                                  hand an active dispatch to a fresh session —
                                  same worktree and brief plus a git progress
                                  note; conversations don't cross harnesses
  catch <uuid>                    the evidence: branch, commits, PR, session
  reports [--json]                every filed report, newest first: key,
                                  title, author, source, acked
  reviews [--all] [--json]        PRs that ask for your review, and each
                                  one's newest round
  reviews redraft <key>           draft a stale or failed review again
  reviews post <key>              send a fresh draft as a comment-only review
  reviews dismiss <key>           drop the review and its pending draft
  reviews decisions [--json]      reviews held on a decision: each question,
                                  its options, and the command that answers it
  reviews answer <key> <decision> --option <id> | --text <answer>
                                  answer a held review's decision; the review
                                  posts once every decision is answered
  prs [sync]                      list known PRs, or refresh due PR watches
  cull [--older-than <days>] [--idle-hours <hours>] [--apply]
                                  stop idle worktree servers and containers;
                                  sweep aged catch, worktrees, and state, and
                                  simulators and AVDs outside [devices].
                                  Dry run by default (14 days).
  cancel <uuid>                   request cancellation
  watch [add <key> --check <cmd> [--for <uuid>] [--cursor <c>] [--every <s>]
        [--brief <template>] [--stream <cmd>] | rm <key>]
                                  stand watch on something external: the check
                                  command answers "anything since {cursor}?"
                                  in JSON. Events wake man wait/haul (default)
                                  or fork a continuation of --for's dispatch
                                  chain. --stream holds a long-lived NDJSON
                                  child under pick for ms-latency delivery
                                  (the check stays the guarantee). Bare
                                  \`watch\` lists.
  watch add pr:<owner>/<repo>#<n>|<pr-url> [--for <uuid>] [--every <s>]
                                  the PR preset: installs the shipped check
                                  (\`watch check-pr\`, one gh pr view per
                                  cycle). --for stamps a pr state object into
                                  that dispatch's evidence; failing checks
                                  fork a CI-fix continuation (pick only);
                                  merged/closed post a helm notice. The
                                  first check is a baseline: it forks
                                  nothing, and a PR already merged or
                                  closed is recorded and retired.
  watch backfill [--apply]        list PRs in dispatch history with no watch or no title
                                  (dry run); --apply registers them. Read
                                  commands never register a watch.
  watch hold <key> [--for <id>]
                                  hold PR repairs for one PR; with --for the
                                  hold ends when that dispatch ends
  watch release <key>|--all       end a hold: a watch held by the per-cycle
                                  fork cap ([watch].maxForksPerCycle), by
                                  watch hold, or by a cancelled repair;
                                  resume repairs stopped by
                                  [watch].maxRepairsWithoutProgress

host processes:
  daemon [--interval <ms>]        the supervisor: claims, worktrees, liveness,
                                  restart ladder, [hooks.notify]. One per home.
  pick [once]                     tracker loops: poll Linear/GitHub, dispatch
                                  assigned work, report back, reconcile, merge
  daemon install|uninstall        write + load the launchd agent / systemd user
  pick install|uninstall          unit for this host, with resolved node and
                                  lobstah paths (launchd gets no shell env)
  daemon restart [--force]        restart the installed service (launchctl
  pick restart                    kickstart -k / systemctl --user restart);
                                  the daemon waits for its new heartbeat and
                                  refuses while dispatches are active
  daemon status                   installed, running, pid, version, heartbeat
  pet install|uninstall           the desktop pet (macOS): a login LaunchAgent
                                  walks attention questions across the screen

lobstah man (orchestrator sessions — bare \`lobstah man\` prints the manual):
  man tend [--json]               tend the whole string: fleet verdict (daemon
                                  up, stalled vs idle), unanswered questions
                                  with ages, every open card and run card,
                                  each work item's dispatch chain,
                                  PR, and merge-gate status from pick's last
                                  observation. Pure disk read — no forge calls.
  glass [--port <n>] [--detach]   the spyglass: tend as a live localhost web
                                  page — attention, dispatches, traps with
                                  their lifecycle and mail, notices, merge
                                  view. Open window focuses a live trap here;
                                  a signed-off trap shows a resume command.
                                  stop | status | install | uninstall |
                                  restart manage it. show <#hash> asks an
                                  open glass page to show a tab, decision,
                                  or report (the pet's click; --json).
                                  Port: --port, else $LOBSTAH_GLASS_PORT,
                                  else [glass].port (default 4949).
  man wait [--timeout <secs>] [--peek]
                                  block until a dispatch or watched source
                                  needs attention, then print the event and
                                  what to do next; exit 3 on timeout (with the
                                  man report delta when something changed).
                                  Runs due watch checks itself when no pick
                                  process is. Unanswered questions re-fire
                                  every remindSecs until answered.
  man report [--grounds <name>] [--peek] [--json]
                                  the delta since the last report: catches
                                  landed, attention arisen, still-waiting, and
                                  the fleet verdict; advances the reported-
                                  through cursor. "no change" when quiet.
  man file <file.md> [--attach <file> ...] [--attach-dir <dir> ...] [--title <text>]
                                  file the helm's own report under its
                                  grounds; the glass renders it on the deck.
                                  Images it links by bare name or by a path
                                  under its directory are attached; the copy
                                  links them by stored name.
  todo add "<text>"
  todo done <id> | todo drop <id> | todo ls [--all]
  todo recheck [--grounds <name>]
                                  the helm's own todos, per grounds; shown in
                                  man tend, man report, and the glass, and
                                  re-injected at session start and compaction.
  man ask --show <card-or-report-key>   (read checklist progress)
  man ask [<dispatch-id>] --title <q> [--detail <f.md>] [--option <label> ...] [--attach <file> ...] [--replace <key>]
                                  put a decision to the human: a card in the
                                  glass until answered or withdrawn
                                  (--withdraw <key>). Asks stand side by side;
                                  --replace <key> replaces one. The answer
                                  wakes man wait as a decision-answer event.
                                  PR links in the title or detail attach
                                  up to five PRs as context; --pr adds more.
  man ack decision:<key> ["<what I did>"]
                                  ack a card's answer once you take it up.
                                  Until then the card spins in the glass and
                                  blocks your turn end; man report never acks.
  man answer <key> [--option <label>] [--text <text>] [--attach <file> ...]
                                  answer a decision from the terminal.
  man threads                     list conversations with the person, or
                                  read one with its notes, rounds and cards.
  man say                         message the person in a conversation.
  man ask --thread                ask something in it that needs an answer.
  man note                        notes and links on the thread for tracking.
  man resolve                     close a conversation with its outcome.
  man thread new | man triage | man discuss
                                  start a conversation, classify a glass
                                  message, or record a chat round.
  man throw                       bring roster traps back or start fresh ones.
  man roster                      every trap that signed on; set how a throw
                                  starts one, or forget a stowed one.
  man helm [--session <id>] [--grounds <name>] [--take] [--harness claude|codex]
                                  take the helm: one orchestrator per grounds
                                  (a named repo set from [grounds.*], or the
                                  implicit home grounds). Prints the charter, arms the
                                  Stop hook, and gates the periodic
                                  digest. A live holder refuses without
                                  --take; a stale one is claimable.
  man relieve [--session <id>]    step down from the helm.
  man chat brief|full [--grounds <name>]
                                  change helm chat detail at runtime
  man init [--shared|--global] [--marker]
                                  install the haul Stop hook: this project's
                                  .claude/settings.local.json by default,
                                  settings.json with --shared, or once into
                                  ~/.claude/settings.json with --global (any
                                  directory with a .lobstah-man file then
                                  parks); --marker touches .lobstah-man.
  hook session-start|user-prompt-submit|stop|post-tool-use|session-end
                                  the plugin hook entry points: each
                                  detects the session's role (helm, trap,
                                  or neither). session-start = man brief,
                                  stop = man haul (same flags), post-tool-use
                                  = soak beat, session-end = stow --quiet.
  man haul [--park] [--timeout <secs>]
                                  Stop-hook entry point: enforce an armed
                                  watcher in arm mode; --park blocks in
                                  the hook. Prints hook-decision JSON on a
                                  wake, silent exit 0 otherwise. Gate:
                                  helm registration, LOBSTAH_MAN=1, or a
                                  .lobstah-man file. Hookless sessions use the
                                  foreground verbs: soak --wait (worker),
                                  man wait (lobstah man).

workers (dispatched agents; injected into every brief):
  report <uuid> <verb> [--pr <url> ...] [--no-watch] [--report <file.md> [--attach <file> ...] [--attach-dir <dir> ...]] [--session <id>] [--] [note]
                                  the validated status write path
                                  (${VERBS.join(' | ')}). --pr on any
                                  verb but failed records the PR and
                                  registers its pr: watch for this chain;
                                  repeat it for several PRs. A PR in a gh
                                  stack, or in a base chain of this
                                  dispatch's branches, adds the stack's
                                  other PRs. --no-watch opts out. done|failed
                                  --report files a markdown page as the
                                  dispatch's report, images --attach'ed
                                  (or --attach-dir, a folder under it).

heavy commands (one line per machine):
  heavy [--bg] [--history] [--json] [-- <command>]
                                  with no command, show the line. With one,
                                  wait for a slot, run it, and free the slot.
                                  The exit code is the command's. In a trap,
                                  --bg returns at once and posts the result to
                                  the inbox; headless, it runs in the foreground.
  review-test <uuid> -- <command> a review job's targeted test, stopped at
                                  [reviews].testCommandSecs or the drafting
                                  reserve; the review notes it.

devices (the machine's fixed simulator and emulator pool):
  device [ls]                     each pooled device: group, description,
                                  who holds it, booted, and whether it exists
  device claim <name>             iOS: lease, erase and boot; prints the UDID.
                                  Android: prints a -read-only emulator
                                  command and its adb serial
  device release [<name>]         shut down and drop the lease; reports and
                                  stow release a trap's devices on their own

soaking (interactive sessions volunteering as workers):
  soak [--session <id>] [--repo <key>] [--name <word-word>] [--link <url>] [--ticket <t>] [--one] [--harness claude|codex] [--wait [--timeout <s>]]
                                  volunteer this session as a worker.
                                  Identity is the worktree: sign-on anchors a
                                  trap id and two-word name (.lobstah-trap).
                                  --name sets or changes the name; re-runs need no
                                  flags. --link records a validated session
                                  deep link. From a primary checkout (or with
                                  --repo <key>) it creates a worktree and
                                  prints it: cd there and work in it. A
                                  session that mans a trap re-uses it.
                                  --wait listens in the foreground now (for
                                  sessions without Stop hooks): work prints
                                  plain; quiet deadlines renew in that process.
                                  prints this session's trap title.
                                  --ticket (or LOBSTAH_TRAP_TICKET) signs on
                                  as a reserved trap. Sign-on names a
                                  Terminal.app or iTerm2 tab after the trap.
  soak stop-listener [--session <id>]
                                  end this session's own soak --wait listener
                                  (SIGTERM to the pid it recorded). Never
                                  pkill: other sessions run the same command.
  soak title-set [--session <id>] confirm this session applied the title
                                  sign-on printed. Sign-on is complete
                                  after it; until then SessionStart and
                                  Stop remind the session once per turn.
  stow [--wt <trap>|--session <id>] [--remove [--force]] [--quiet]
                                  sign the trap off; an unfinished
                                  assignment requeues, unread messages
                                  wait the grace. Keeps the worktree;
                                  --remove removes one soak created unless
                                  it holds unpushed work (then kept, with
                                  the reason).

setup:
  init [--scan <dir>... [--pickup]]
                                  create ~/.lobstah + example config; --scan
                                  detects git repos under the given roots and
                                  appends a [repos.*] block per repo (--pickup
                                  marks them pickable by [pickup.github])
  repos [add <path> [--pickup] [--key <k>]]
                                  list configured repos, or detect + append one
  doctor                          check binaries, config, repos, harnesses, and
                                  the daemon heartbeat; exit 1 on failures
  upgrade [--dry-run] [--force]   install the latest CLI with the package
                                  manager that installed it, update the
                                  Claude Code and Codex plugins, trust
                                  lobstah's Codex hooks again if you chose to,
                                  and restart the daemon; --dry-run prints
                                  the plan
  version | --version             the installed lobstah version
  telemetry [status [--json] | enable | disable | show]
                                  anonymous daily catch counts (PRIVACY.md):
                                  status and every off switch; show prints
                                  the exact JSON; disable turns it off
                                  (also LOBSTAH_TELEMETRY=0, DO_NOT_TRACK=1, CI)

Everything except daemon and pick works with both stopped: writes are files,
reads are files. Output is TOON; agents can drive this CLI directly.
Home: $LOBSTAH_HOME (default ~/.lobstah) — one daemon per home, enforced.
Flags go anywhere on the line; after \`--\` every word is positional (message
or note text), so a literal "--session" can still be sent.
Session id (--session verbs): the flag wins, then hook stdin, then
$CLAUDE_CODE_SESSION_ID — inside Claude Code no flag is needed.`;

function callerSession(flag: string | undefined, withStdin = false): ResolvedSession | undefined {
  return resolveSessionId({ flag, stdin: withStdin ? () => readHookStdin()?.session_id : undefined });
}

function profileText(profile: ReturnType<typeof listRoster>[number]['profile']): string {
  if (!profile) return '';
  return [
    profile.harness ? `harness=${profile.harness}` : '',
    profile.model ? `model=${profile.model}` : '',
    profile.terminal ? `terminal=${terminalAppName(profile.terminal)}` : '',
    ...Object.entries(profile.config ?? {}).map(([k, v]) => `${k}=${v}`),
  ]
    .filter(Boolean)
    .join(' ');
}

function gateHelm(who: ResolvedSession | undefined, grounds?: string): void {
  const cfg = loadConfig();
  const refusal = helmGate(liveHelms(cfg.helm.ttlSecs * 1000), who?.id, grounds, cfg);
  if (refusal) throw new Error(explainRefusal(refusal, who));
}

function threadForLink(thread: string | undefined, who: ResolvedSession | undefined, groundsFlag: string | undefined): string | undefined {
  if (thread === undefined) return undefined;
  const cfg = loadConfig();
  const grounds = displayGrounds(resolveGrounds(cfg, groundsFlag ?? (who?.id ? helmOf(who.id)?.grounds : undefined)).name, cfg);
  gateHelm(who, grounds);
  try { return checkThreadForLink(thread, grounds).id; }
  catch (error) { if (error instanceof ThreadError) throw new UsageError(error.message); throw error; }
}

function linkDispatchToThread(thread: string | undefined, dispatch: string, brief: string | undefined): void {
  if (thread === undefined) return;
  try {
    linkThreadDispatch(thread, dispatch, brief);
    console.log(toonKV({ thread }));
  } catch (error) {
    if (!(error instanceof ThreadError)) throw error;
    console.log(toonKV({ warning: `the work started, but the thread link failed: ${error.message}` }));
  }
}

function armGraceNote(graceSecs: number): string {
  return `(No watcher registered within ${graceSecs}s of this stop; one started in the last few seconds would have been accepted.)`;
}

function hookParkMode(configured: 'arm' | 'block' | undefined, harness?: string): 'arm' | 'block' {
  return configured ?? (harness === 'claude' || (!harness && !!process.env.CLAUDE_CODE_SESSION_ID) ? 'arm' : 'block');
}

function confirmTitle(sessionFlag: string | undefined): void {
  const who = callerSession(sessionFlag);
  const trapId = trapIdAbove(process.cwd()) ?? (who ? trapBySession(who.id)?.trapId : undefined);
  const reg = trapId ? confirmTrapTitle(trapId) : undefined;
  if (!reg) throw new Error("no trap here — run from the trap's worktree, or pass --session <id>");
  console.log(toonKV({ trap: trapLabel(reg), title: reg.titleSet, signOn: 'complete' }));
}

function trapRequestFields(n: Notice): Record<string, string> | undefined {
  const r = n.kind === 'trap-request' && n.refId ? readRequest(n.refId) : undefined;
  return r?.kind === 'trap-request'
    ? { event: 'trap-request', id: r.id, repo: String(r.payload.repo ?? ''), harness: String(r.payload.harness ?? ''), from: r.from, at: r.at }
    : undefined;
}

function emitNotices(notices: Notice[], sessionId?: string): void {
  for (const n of notices) {
    if (n.kind === 'thread-stale') {
      console.log(toonKV(staleThreadNoticeFields(n)));
      continue;
    }
    if (n.kind === 'thread' && n.refId) {
      const item = readThread(n.refId);
      if (item?.state === 'open') console.log(toonKV({ event: 'thread', id: item.id, grounds: item.grounds, kind: item.kind, title: item.title, ...(item.relay ? { via: 'slack' } : {}), text: n.text, next: threadReplyNext(item.id) }));
      continue;
    }
    const answer = n.kind === 'decision-answer' && n.refId ? readRequest(n.refId) : undefined;
    if (answer) console.log(decisionEvent(answer));
    else console.log(toonKV(trapRequestFields(n) ?? { notice: n.kind, ...(n.refId ? { ref: n.refId } : {}), ...(n.url ? { url: n.url } : {}), text: n.text }));
  }
  console.log(
    `next: act on each notice, then re-arm a background \`${manWaitCommand(sessionId)}\`. ` +
      '`lobstah man tend` keeps the recent tail visible either way.',
  );
}

function emitReplies(replies: ReplyEvent[], sessionId?: string): void {
  for (const r of replies) {
    console.log(toonKV({ event: 'reply', id: r.id, verb: r.entry.verb, note: r.entry.note, at: r.entry.at, sent: r.sent }));
  }
  const target = replies.length === 1 ? ` ${replies[0]!.id}` : '';
  console.log(
    `next: act on the worker's note · state: \`lobstah status${target}\` · steer: \`lobstah send${target}\` · evidence: \`lobstah catch${target}\` · ` +
      `then re-arm a background \`${manWaitCommand(sessionId)}\`.`,
  );
}

function manWaitCommand(sessionId: string | undefined): string {
  return `lobstah man wait${sessionId ? ` --session ${sessionId}` : ''}`;
}

function noticeLine(n: Notice, prefix = 'notice '): string {
  if (n.kind === 'thread-stale') {
    const fields = staleThreadNoticeFields(n);
    return `- thread-stale ${fields.thread} — ${fields.text}\nnext: ${fields.next}`;
  }
  if (n.kind === 'thread' && n.refId) return `- thread ${n.refId} — ${n.text}\nnext: ${threadReplyNext(n.refId)}`;
  const answer = n.kind === 'decision-answer' && n.refId ? readRequest(n.refId) : undefined;
  if (answer) return decisionLine(answer);
  const r = trapRequestFields(n);
  return r ? `- trap-request ${r.id} — repo ${r.repo}, harness ${r.harness}: start it with \`lobstah man throw --new --request ${r.id}\`` : `- ${prefix}${n.kind}${n.refId ? ` ${n.refId}` : ''} — ${n.text}${n.url ? ` ${n.url}` : ''}`;
}

const STOP_TRAP_CHANGES: readonly NoticeKind[] = [
  'trap-signed-on', 'trap-listening', 'trap-available', 'trap-starting', 'trap-start-failed',
  'trap-claim-idle', 'trap-claim-released', 'trap-not-receiving', 'trap-stalled', 'codex-wake-blocked', 'trap-stowed', 'trap-defective', 'trap-ghosted',
];

type StopAttention = ReturnType<typeof attentionNow>[number];
function stopAttentionLine(event: StopAttention, now = Date.now()): string {
  const { id, entry } = event;
  if (entry.verb === 'paused') {
    return `- paused ${id} · waiting on ${entry.waitingOn ?? 'unspecified'} for ${ageLabel(now - Date.parse(entry.at))} — ${entry.note ?? '(no note)'}${entry.link ? ` ${entry.link}` : ''}`;
  }
  return `- ${entry.verb} ${id}${entry.note ? ` — ${entry.note}` : ''}`;
}

function replyLine(r: ReplyEvent): string {
  return `- reply ${r.id} (${r.entry.verb})${r.entry.note ? ` — ${r.entry.note}` : ''} · sent: ${r.sent}`;
}

function sentLine(e: SentExpectation, now = Date.now()): string {
  return `- sent · ${e.dispatchId} · ${e.line} · ${ageLabel(now - (Date.parse(e.sentAt) || now))}`;
}

const SENT_HINT = "A reply line is the worker's answer to your send. A sent line still waits on one; its next note wakes man wait.";
const STOP_DISPATCH_NEXT = 'Dispatch lines · state: `lobstah status` · answer: `lobstah send` · card for the human: `lobstah man ask`.';
const STOP_WATCH_NEXT = 'Watch lines: an external source updated (e.g. a review round); handle it directly · details: `lobstah watch ls`.';

function emitWatchAttention(attns: WatchAttention[], sessionId?: string): void {
  for (const a of attns) {
    for (const e of a.events) {
      console.log(toonKV({ watch: a.watch.key, seq: e.seq, summary: e.summary }));
    }
  }
  console.log(
    'next: handle the watched update now (a review round, a finished run — `lobstah watch ls` for context), ' +
      `then re-arm a background \`lobstah man wait${sessionId ? ` --session ${sessionId}` : ''}\`.`,
  );
}

function findLane(id: string): Lane {
  for (const lane of ['work', 'chore'] as Lane[]) {
    const d = laneDirs(lane);
    if (
      fs.existsSync(path.join(d.active, id)) ||
      fs.existsSync(path.join(d.queue, `${id}.json`)) ||
      fs.existsSync(path.join(d.done, id)) ||
      fs.existsSync(path.join(d.state, `${id}.status`))
    ) {
      return lane;
    }
  }
  throw new Error(`unknown dispatch ${id}`);
}

function anythingInFlight(): boolean {
  const dispatches = (['work', 'chore'] as Lane[]).some((lane) => {
    const dirs = laneDirs(lane);
    return [dirs.queue, dirs.active].some((dir) => fs.readdirSync(dir).some((file) => !file.startsWith('.')));
  });
  return dispatches || listWatches().some((watch) => watch.owner === 'man');
}

function inheritedAttachments(id: string | undefined): Descriptor['attachments'] {
  if (!id) return undefined;
  for (const lane of ['work', 'chore'] as Lane[]) {
    const descriptor = storedDescriptor(id, lane);
    if (descriptor) return descriptor.attachments;
  }
  return undefined;
}

const USAGE_MISTAKE_EXIT_CODE = 2;
const MAN_WAIT_TIMEOUT_EXIT_CODE = 3;

const UNADDRESSED_DELIVERY = 'unaddressed: a headless worker or any free trap may take it; --trap-any keeps it in traps';

function trapAnyOutlook(cfg: Config, repo: string, harness: string | undefined): { trap: string } {
  const choice = selectRepoTrap(cfg, repo, harness);
  if (choice.action === 'reuse') return { trap: `${trapLabel(choice.registration)} is free and takes it` };
  if (choice.action === 'wait') return { trap: `waits for a trap: ${choice.why}` };
  return { trap: `the daemon starts a trap for it: ${choice.why}` };
}

interface ChainMember {
  id: string;
  lane: Lane;
  descriptor: Descriptor;
  bucket: 'queue' | 'active' | 'done';
}

function dispatchChain(target: string): ChainMember[] {
  const members = new Map<string, ChainMember>();
  for (const lane of ['work', 'chore'] as Lane[]) {
    const dirs = laneDirs(lane);
    for (const bucket of ['queue', 'active', 'done'] as const) {
      for (const entry of fs.readdirSync(dirs[bucket])) {
        if (entry.startsWith('.')) continue;
        const id = bucket === 'queue' ? entry.replace(/\.json$/, '') : entry;
        const descriptor = storedDescriptor(id, lane);
        if (descriptor) members.set(id, { id, lane, descriptor, bucket });
      }
    }
  }
  if (!members.has(target)) throw new Error(`unknown dispatch ${target}`);
  const rootOf = (id: string): string => {
    const seen = new Set<string>();
    while (members.get(id)?.descriptor.followUp && !seen.has(id)) {
      seen.add(id);
      id = members.get(id)!.descriptor.followUp!;
    }
    return id;
  };
  const root = rootOf(target);
  return [...members.values()]
    .filter((member) => rootOf(member.id) === root)
    .sort((a, b) => (a.descriptor.queuedAt ?? '').localeCompare(b.descriptor.queuedAt ?? '') || a.id.localeCompare(b.id));
}

function hasLiveTrapClaim(member: ChainMember): boolean {
  if (member.bucket !== 'active') return false;
  const claim = readSessionClaim(member.id, member.lane);
  if (!claim?.by.startsWith('wt:')) return false;
  const trap = readTrap(claim.by.slice('wt:'.length));
  return trap?.claimed === member.id && Date.now() - (Date.parse(trap.heartbeatAt) || 0) < loadConfig().soak.ttlSecs * 1000;
}

function liveChainMember(member: ChainMember): boolean {
  if (member.bucket !== 'active') return false;
  const lastVerb = readStatusLog(member.id, member.lane).at(-1)?.verb;
  if (lastVerb === 'done' || lastVerb === 'failed') return false;
  if (isParked(member.id, member.lane)) return true;
  const dir = path.join(laneDirs(member.lane).active, member.id);
  const claim = readSessionClaim(member.id, member.lane);
  if (claim?.by.startsWith('wt:')) {
    return hasLiveTrapClaim(member);
  }
  if (isParked(member.id, member.lane)) return true;
  try {
    const runner = JSON.parse(fs.readFileSync(path.join(dir, 'runner.json'), 'utf8')) as { pid: number; processStartTime?: string };
    return pidAlive(runner.pid, runner.processStartTime);
  } catch {
    return false;
  }
}

function rowsFor(lane: Lane, bucket: 'queue' | 'active' | 'done'): Array<Record<string, unknown>> {
  const dir = laneDirs(lane)[bucket];
  const staleSecs = wedgeSecs();
  const entries = fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith('.'))
    .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  const sliced = bucket === 'done' ? entries.slice(0, 10) : entries;
  return sliced.map(({ f, m }) => {
    const id = f.replace(/\.json$/, '');
    const queued = bucket === 'queue';
    const log = readStatusLog(id, lane);
    const claimedAt = bucket === 'active' ? readSessionClaim(id, lane)?.at : undefined;
    const limited = dispatchUsageLimit(id, lane);
    const state = limited ? 'limited' : displayState({ log, lastEventAt: lastEventAt(id, lane), queued, claimedAt });
    const activity = bucket === 'active' ? activityView(readActivity(id, lane), staleSecs) : undefined;
    const waiting = bucket === 'active' ? waitingView(log.at(-1)) : undefined;
    const descriptor: Descriptor | undefined = storedDescriptor(id, lane);
    const updated =
      (queued && state === 'queued' ? queuedAt(id, lane) : undefined) ??
      (log.length === 0 ? claimedAt : undefined) ??
      new Date(m).toISOString();
    return {
      id,
      lane,
      bucket,
      state,
      sessionMode: descriptor?.sessionMode ?? 'continue',
      ...(queued && descriptor ? { queueReason: dispatchQueueReason(descriptor, lane) } : {}),
      updated,
      waiting: limited ? `${limited.account} usage limit${limited.resetAt ? ` · resets ${limited.resetAt}` : ''}` : waiting ? waitingText(waiting) : '',
      activity: activity ? activityLine(activity) : '',
    };
  });
}

function dispatchTrap(id: string, lane: Lane, names: (trapId: string) => string | undefined): { trap?: string } {
  const claimedBy = (bucket: 'active' | 'done'): unknown => {
    try {
      return (JSON.parse(fs.readFileSync(path.join(laneDirs(lane)[bucket], id, 'claim.json'), 'utf8')) as { by?: unknown }).by;
    } catch {
      return undefined;
    }
  };
  const address = [claimedBy('active'), claimedBy('done'), readEvidence(id, lane).deliveredTo, storedDescriptor(id, lane)?.for].find(
    (a): a is string => typeof a === 'string' && a.startsWith('wt:'),
  );
  return address ? { trap: trapAddressText(address, 'label', names) } : {};
}

function wedgeSecs(): number {
  try {
    return loadConfig().limits.wedgeThresholdSecs;
  } catch {
    return DEFAULT_LIMITS.wedgeThresholdSecs;
  }
}

const HOOK_COMMANDS: Record<string, string[]> = {
  'session-start': ['man', 'brief'],
  stop: ['man', 'haul'],
  'session-end': ['stow', '--quiet'],
};

async function mainCli(): Promise<void> {
  let [cmd, ...args] = process.argv.slice(2);
  const { wharfHook } = await import('./wharf-commands.js');
  if (await wharfHook(cmd, args)) return;
  if (cmd === 'hook' && args[0] === 'user-prompt-submit') {
    try {
      const hook = readHookStdin();
      const trap = hook?.session_id ? trapBySession(hook.session_id) : undefined;
      const typedByPerson = !injectedPrompt(hook?.prompt);
      if (hook?.session_id && (trap || helmOf(hook.session_id)) && typedByPerson) resetWaitBackoff(hook.session_id);
      if (trap) resumeTrapTurn(trap, true);
      if (hook?.session_id && !trapBySession(hook.session_id) && helmOf(hook.session_id)) {
        const { dailyGoalsContext } = await import('./goals.js');
        const helm = helmOf(hook.session_id)!;
        const daily = typedByPerson ? dailyGoalsContext(helm.grounds, loadConfig()) : undefined;
        const chatChange = consumeHelmChatChange(helm.grounds);
        console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: [HELM_REMINDER, chatChange === 'full' ? 'Helm chat: full.' : '', helmChatRule(helm.grounds), daily].filter(Boolean).join('\n') } }));
      }
    } catch { }
    return;
  }
  if (cmd === 'hook' && (args[0] === 'grant-check' || args[0] === 'permission-request' || args[0] === 'pre-tool-use' || args[0] === 'permission-denied')) {
    const { grantCheckHook, permissionDeniedHook, permissionRequestHook } = await import('./grants-cli.js');
    if (args[0] === 'grant-check') grantCheckHook();
    else if (args[0] === 'permission-denied') permissionDeniedHook();
    else permissionRequestHook(args[0] === 'pre-tool-use', args.includes('codex') ? 'codex' : 'claude');
    return;
  }
  if (cmd === 'trap' && (args[0] === 'grant' || args[0] === 'grants' || args[0] === 'revoke')) [cmd, ...args] = args as [string, ...string[]];
  if ((cmd === 'soak' && args[0] === 'beat') || (cmd === 'hook' && args[0] === 'post-tool-use')) {
    runBeat();
    return;
  }
  if (cmd === 'hook' && args[0] !== undefined && HOOK_COMMANDS[args[0]]) [cmd, ...args] = [...HOOK_COMMANDS[args[0]]!, ...args.slice(1)];
  const ALIASES: Record<string, string> = { set: 'dispatch', buoys: 'ls', buoy: 'status' };
  cmd = cmd !== undefined ? (ALIASES[cmd] ?? cmd) : cmd;
  if (cmd === 'man') {
    cmd = args.length > 0 && args[0] !== '--help' ? `man:${args[0]}` : 'man:manual';
    args = args.slice(1);
  }
  ensureLayout();
  if (cmd !== '__runner') {
    telemetryCliRun({
      interactive: !!process.stdout.isTTY && !!process.stderr.isTTY,
      notice: cmd !== 'telemetry',
      write: (t) => process.stderr.write(t),
    });
  }

  let pos: string[] = args;
  let flags = new Map<string, FlagValue>();
  if (cmd !== undefined) {
    const parsed = parseArgs(cmd, args);
    if (parsed?.help) {
      console.log(usageFor(cmd)!);
      return;
    }
    if (parsed?.error) throw new UsageError(`${parsed.error}\n\n${usageFor(cmd)!}`);
    if (parsed) ({ positionals: pos, flags } = parsed);
  }
  const opt = (flag: string): string | undefined => {
    const v = flags.get(flag);
    return typeof v === 'string' ? v : undefined;
  };
  const has = (flag: string): boolean => flags.has(flag);
  const values = (flag: string): string[] => {
    const value = flags.get(flag);
    return Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  };
  const groundsConfig = loadConfig();
  const groundsFlag = opt('--grounds');
  if (groundsFlag !== undefined) {
    if (groundsFlag === 'fleet' && displayGrounds(groundsFlag, groundsConfig) === 'home')
      console.error('lobstah: the implicit grounds is now called home; --grounds fleet remains an alias.');
    flags.set('--grounds', storageGrounds(groundsFlag, groundsConfig));
  }
  const { wharfCommand } = await import('./wharf-commands.js');
  if (await wharfCommand(cmd, pos, { opt, has, values, references: cmd === 'man:ask' ? decisionReferences(args) : [] }, loadConfig())) return;
  const copyFiles = (files: string[], dir: string): Descriptor['attachments'] => {
    if (files.length === 0) return [];
    try {
      return copyAttachments(files, dir, loadConfig().limits.attachmentMaxBytes);
    } catch (err) {
      if (err instanceof AttachmentError) throw new UsageError(err.message);
      throw err;
    }
  };
  const startDispatch = (d: Descriptor, lane: Lane, files: string[], session?: ResolvedSession): string[] => {
    const warnings: string[] = [];
    let address = d.for;
    if (d.target) {
      if (!session || helmOf(session.id)?.grounds !== d.target.grounds) throw new UsageError('only the helm of the configured profile grounds may dispatch to it');
      gateHelm(session, d.target.grounds);
      if (loadConfig().traps?.[d.target.profile]?.grounds !== d.target.grounds) throw new UsageError('configured target is missing or belongs to another grounds');
    }
    if (address && !d.target) {
      const cfgDispatch = loadConfig();
      gateHelm(session);
      if (address.startsWith('session:')) {
        const sid = address.slice('session:'.length);
        const trap = trapBySession(sid);
        if (!trap) throw new Error(`session ${sid.slice(0, 8)} is not signed on anywhere — have it run \`lobstah soak\` first`);
        address = `wt:${trap.trapId}`;
      }
      const trap = trapByAddress(address);
      if (trap?.configured) throw new UsageError(`configured traps use --for trap:${trap.configured.profile}, without --repo`);
      if (trap && hasOpenCatch(trap)) warnings.push(`${dispatchQueueReason({ ...d, for: address }, lane)}; sticky work stays queued. Cancel and re-dispatch unaddressed, or cancel and re-address to another trap.`);
      const reserved = trap ? undefined : reservationByAddress(address);
      if (!trap && !reserved) throw new Error(`${unknownTrapMessage(address)} — \`lobstah man tend\` lists live traps`);
      address = `wt:${(trap ?? reserved)!.trapId}`;
      const hbAgeSecs = trap ? Math.round((Date.now() - (Date.parse(trap.heartbeatAt) || 0)) / 1000) : 0;
      if (!trap) {
        warnings.push(
          reserved!.failedAt
            ? `trap ${trapLabel(reserved!)} did not start (${reserved!.reason}) — the work waits until a session redeems its ticket`
            : `trap ${trapLabel(reserved!)} is starting (reserved, not signed on) — delivery waits until its session signs on and parks`,
        );
      } else if (trap.firstParkedAt === undefined) {
        warnings.push(`trap ${trapLabel(trap)} has never listened (signed on, no park yet) — delivery waits until its session parks`);
      } else if (hbAgeSecs > cfgDispatch.soak.deferSecs) {
        warnings.push(`trap ${trapLabel(trap)} is not currently parked (heartbeat ${hbAgeSecs}s ago) — delivery waits for its next park.`);
      }
    }
    d.for = address;
    if (d.harness) d.harnessExplicit = true;
    if (d.model) d.modelExplicit = true;
    const attachments = [...(inheritedAttachments(d.followUp) ?? []), ...(copyFiles(files, dispatchAttachmentsDir(d.id, lane)) ?? [])];
    if (attachments.length > 0) d.attachments = attachments;
    d.queuedAt = new Date().toISOString();
    enqueue(d, lane);
    return warnings;
  };

  switch (cmd) {
    case 'run': {
      if (pos[0] !== 'passkey' || pos[1] !== 'add' || !has('--hosted')) throw new UsageError(usageFor('run')!);
      const { createHostedPairing } = await import('./run-pairing.js');
      const { link } = await createHostedPairing();
      const { canOpenBrowser, openBrowser } = await import('./wharf-login.js');
      console.log(`Open this on your phone to pair its passkey with this Mac. It works once, for 5 minutes:\n${link}`);
      if (canOpenBrowser()) openBrowser(link);
      return;
    }
    case 'goals': {
      const cfg = loadConfig(), caller = callerSession(opt('--session'));
      const grounds = resolveGrounds(cfg, opt('--grounds') ?? (caller ? helmOf(caller.id)?.grounds : undefined));
      const key = storageGrounds(grounds.name, cfg), today = goalDate(new Date(), cfg.helm.timezone);
      const action = pos[0];
      if (action === 'set' || action === 'add' || action === 'rm' || action === 'done' || action === 'undo' || action === 'recap') {
        if (caller && trapBySession(caller.id)) throw new Error('only the helm writes daily goals');
        gateHelm(caller, grounds.name);
      }
      if (action === 'recap-data') {
        if (pos.length > 2) throw new UsageError(usageFor('goals')!);
        const { goalsRecapData } = await import('./goals.js');
        console.log(JSON.stringify(goalsRecapData(grounds.name, pos[1] ?? previousGoalDate(today), cfg), null, 2));
        break;
      }
      const day = action === 'set' ? setGoals(key, today, pos.slice(1))
        : action === 'add' || action === 'rm' || action === 'done' || action === 'undo' ? (() => {
          if (pos.length !== 2) throw new UsageError(usageFor('goals')!);
          return action === 'add' ? addGoal(key, today, pos[1]!) : action === 'rm' ? removeGoal(key, today, Number(pos[1])) : setGoalDone(key, today, Number(pos[1]), action === 'done');
        })()
        : action === 'recap' ? (() => {
          if (pos.length !== 2 || !opt('--file')) throw new UsageError(usageFor('goals')!);
          return setGoalsRecap(key, pos[1]!, fs.readFileSync(opt('--file')!, 'utf8'));
        })() : (() => {
          if (pos.length > 1) throw new UsageError(usageFor('goals')!);
          return readGoals(key, action ?? today);
        })();
      const { renderGoals } = await import('./goals.js');
      console.log(renderGoals(day, displayGrounds(grounds.name, cfg)));
      break;
    }
    case 'stats': {
      const { readStats, statsOutput } = await import('./stats.js');
      console.log(statsOutput(readStats(), { json: has('--json'), perTrap: has('--per-trap') }));
      break;
    }
    case 'trap': {
      if (pos[0] === 'title-set') {
        confirmTitle(opt('--session'));
        break;
      }
      if (pos[0] === 'bypass') {
        const [, address, onOff] = pos;
        if (!address || (onOff !== 'on' && onOff !== 'off')) throw new UsageError(usageFor('trap')!);
        const { bypassCommand } = await import('./grants-cli.js');
        bypassCommand(address, onOff === 'on', has('--yes'));
        break;
      }
      throw new UsageError(usageFor('trap')!);
    }
    case 'grant': {
      const { grantCommand, grantsCommand, requestSessionGrant, revokeCommand, sessionGrantCommand } = await import('./grants-cli.js');
      if (pos[0] === 'ls') {
        grantsCommand({ all: has('--all'), json: has('--json') });
        break;
      }
      if (pos[0] === 'revoke') {
        if (!pos[1] || pos.length > 2) throw new UsageError(usageFor('grant')!);
        revokeCommand(pos[1]);
        break;
      }
      if (pos[0] === 'request' || opt('--tools') !== undefined || opt('--session') !== undefined) {
        if (opt('--path') !== undefined || has('--once') || opt('--expires') !== undefined || opt('--harness') !== undefined) throw new UsageError('session grants use --tools, --for and optional --command; legacy grant flags do not apply');
        const options = { session: opt('--session'), trap: opt('--trap'), grounds: opt('--grounds'), tools: opt('--tools') ?? '', hosts: opt('--hosts')?.split(',').map(x => x.trim()), duration: opt('--for'), reason: opt('--reason') ?? '', command: opt('--command') ?? (pos[0] === 'request' ? pos.slice(1).join(' ') || undefined : pos.join(' ') || undefined) };
        if (pos[0] === 'request') console.log(toonKV({ decision: requestSessionGrant(options).key }));
        else sessionGrantCommand({ ...options, yes: has('--yes') });
        break;
      }
      const command = pos.join(' ').trim();
      const file = opt('--path');
      if ((command === '') === (file === undefined)) throw new UsageError(`grant takes one command, or --path <file>\n\n${usageFor('grant')!}`);
      if (file !== undefined && has('--prefix')) throw new UsageError('--prefix goes with a command, not --path');
      grantCommand({
        ...(file !== undefined ? { path: file } : { command }),
        prefix: has('--prefix'),
        once: has('--once'),
        yes: has('--yes'),
        harness: opt('--harness'),
        expires: opt('--expires'),
        trap: opt('--trap'),
      });
      break;
    }
    case 'device': {
      const action = pos[0] ?? 'ls';
      const pool = loadConfig().devices;
      if (action === 'ls') {
        console.log(formatDeviceList(deviceViews(pool)));
        break;
      }
      const name = pos[1];
      const caller = callerSession(opt('--session'));
      const callerTrapId = trapIdAbove(process.cwd()) ?? (caller ? trapBySession(caller.id)?.trapId : undefined);
      const callerTrap = callerTrapId ? readTrap(callerTrapId) : undefined;
      if (action === 'claim') {
        if (!name) throw new UsageError(`device claim requires a device name\n\n${usageFor('device')!}`);
        const claim = claimDevice(pool, name, { trapId: callerTrap?.trapId, dispatchId: callerTrap?.claimed });
        console.log(
          toonKV(
            claim.group === 'ios'
              ? { device: claim.name, udid: claim.udid, state: 'erased and booted', release: 'your next done, failed, paused or needs-decision report releases it' }
              : { device: claim.name, command: claim.command, serial: claim.serial, note: 'start the emulator with this command; -read-only lets other traps share the device' },
          ),
        );
        break;
      }
      if (action === 'release') {
        if (name) {
          const lease = releaseDevice(pool, name);
          console.log(toonKV({ device: name, released: lease ? 'shut down and lease dropped' : 'it was not leased' }));
          break;
        }
        if (!callerTrap) throw new UsageError(`no trap here; name the device to release\n\n${usageFor('device')!}`);
        const released = releaseTrapDevices(callerTrap.trapId);
        console.log(toonKV({ trap: trapLabel(callerTrap), released: released.length ? released.join(', ') : 'none' }));
        break;
      }
      throw new UsageError(`unknown device action "${action}"\n\n${usageFor('device')!}`);
    }
    case 'heavy': {
      const { heavyCommand } = await import('./heavy.js');
      await heavyCommand(pos, { bg: has('--bg'), json: has('--json'), history: has('--history') });
      break;
    }
    case 'review-test': {
      const { reviewTestCommand } = await import('./review-test.js');
      process.exit(await reviewTestCommand(pos));
    }
    case 'grants': {
      const { grantsCommand } = await import('./grants-cli.js');
      grantsCommand({ all: has('--all'), json: has('--json') });
      break;
    }
    case 'permissions': {
      if (pos[0] === 'propose') {
        const { proposePermissions } = await import('./permission-proposals.js');
        const { meta, notes } = proposePermissions({
          reason: opt('--reason') ?? '', codexAllow: values('--codex-allow'), codexRemove: values('--codex-remove'),
          claudeAllow: values('--claude-allow'), claudeRemove: values('--claude-remove'),
        }, callerSession(opt('--session'))?.id);
        const url = `${glassUrl(glassPort())}/${decisionHash(meta.key)}`;
        console.log(toonKV({ key: meta.key, url, title: meta.title, ...(notes.length ? { note: notes.join('; ') } : {}) }));
        console.log(toonHelp([`Point to it with [card](${url}); the answer wakes man wait as a decision-answer event`]));
        break;
      }
      const { permissionsCommand } = await import('./permissions.js');
      await permissionsCommand(pos[0], { yes: has('--yes') });
      break;
    }
    case 'revoke': {
      if (!pos[0]) throw new UsageError(usageFor('revoke')!);
      const { revokeCommand } = await import('./grants-cli.js');
      revokeCommand(pos[0]);
      break;
    }
    case 'focus': {
      const address = pos[0];
      if (!address || pos.length !== 1) throw new UsageError(usageFor('focus')!);
      const trapId = trapByAddress(address)?.trapId ?? (address.startsWith('wt:') ? address.slice(3) : address);
      const result = await focusTrap(trapId);
      console.log(toonKV(result.focused ? { trap: `wt:${trapId}`, focused: result.step, result: result.message } : { trap: `wt:${trapId}`, focused: false, reason: result.reason }));
      if (!result.focused) process.exitCode = 1;
      break;
    }
    case 'tmux': {
      const { openTmuxView } = await import('./tmux-view.js');
      const result = await openTmuxView(loadConfig(), pos[0]);
      console.log(toonKV(result.opened ? { view: result.view, window: result.window, result: 'Opened a Terminal window on this view.' } : { attach: result.attach, reason: result.reason }));
      break;
    }
    case 'dispatch': {
      if (has('--fresh') && has('--continue')) throw new UsageError('Choose --fresh or --continue');
      if (opt('--request') !== undefined) throw new UsageError('--request names a person\'s work request on a wharf: dispatch it on that wharf\'s grounds');
      const configuredAddress = opt('--for');
      if (configuredAddress?.startsWith('trap:')) {
        const cfg = loadConfig(), name = configuredAddress.slice(5), profile = cfg.traps?.[name];
        if (!profile) throw new UsageError(`unknown configured trap ${configuredAddress}`);
        const caller = callerSession(opt('--session'));
        if (!caller || helmOf(caller.id)?.grounds !== profile.grounds) throw new UsageError('only the helm of the configured profile grounds may dispatch to it');
        gateHelm(caller, profile.grounds);
        if (opt('--grounds') !== undefined && storageGrounds(opt('--grounds')!, cfg) !== profile.grounds) throw new UsageError(`trap:${name} serves grounds ${profile.grounds}`);
        for (const flag of ['--repo', '--pool', '--trap-any', '--pr', '--follow-up', '--harness', '--model', '--effort', '--fresh', '--continue']) if (has(flag)) throw new UsageError(`${flag} does not apply to a configured trap dispatch`);
        const briefFile = opt('--brief') ?? opt('--bait'), briefText = opt('--brief-text');
        if (!briefFile && !briefText) throw new UsageError('dispatch requires --brief <file> or --brief-text');
        const descriptor: Descriptor = { id: opt('--id') ?? randomUUID(), brief: briefText ?? fs.readFileSync(briefFile!, 'utf8'), for: configuredAddress,
          target: { kind: 'configured-trap', profile: name, grounds: profile.grounds, surface: profile.surface, ...(opt('--assist') ? { parentDispatch: opt('--assist') } : {}) } };
        validateAssistanceParent(descriptor);
        const thread = threadForLink(opt('--thread'), caller, profile.grounds);
        const lane: Lane = has('--chore') ? 'chore' : 'work';
        descriptor.attachments = copyFiles(values('--attach'), dispatchAttachmentsDir(descriptor.id, lane));
        enqueue(descriptor, lane);
        console.log(toonKV({ id: descriptor.id, for: configuredAddress, grounds: profile.grounds, repo: 'none', lane }));
        linkDispatchToThread(thread, descriptor.id, descriptor.brief);
        break;
      }
      if (opt('--assist')) throw new UsageError('--assist requires --for trap:<profile>');
      if (has('--trap-any') && (opt('--for') !== undefined || opt('--pool') !== undefined)) throw new UsageError('--trap-any cannot be combined with --for or --pool');
      if (has('--headless') && (opt('--for') !== undefined || has('--trap-any') || opt('--pool') !== undefined)) throw new UsageError('--headless cannot be combined with --for, --trap-any or --pool');
      const poolName = opt('--pool');
      const pool = poolName !== undefined ? loadConfig().pools[poolName] : undefined;
      if (poolName !== undefined) {
        const known = Object.keys(loadConfig().pools);
        if (!pool) throw new Error(`unknown pool "${poolName}" — configured pools: ${known.join(', ') || 'none'} ([pools.<name>] in ${configPath()})`);
        if (opt('--repo') !== undefined && opt('--repo') !== pool.repo) throw new Error(`pool ${poolName} serves repo ${pool.repo}, not ${opt('--repo')}: drop --repo or pick another pool`);
        if (opt('--for') !== undefined) throw new Error('--pool runs a fresh headless session; it cannot be addressed to a trap with --for');
      }
      const repo = opt('--repo') ?? pool?.repo;
      const briefFile = opt('--brief') ?? opt('--bait');
      const briefText = opt('--brief-text');
      if (!repo || (!briefFile && !briefText)) {
        throw new Error('dispatch requires --repo (or --pool) and --brief <file> (or --brief-text)');
      }
      const d: Descriptor = {
        id: opt('--id') ?? randomUUID(),
        repo,
        brief: briefText ?? fs.readFileSync(briefFile!, 'utf8'),
        harness: opt('--harness'),
        model: opt('--model'),
        effort: opt('--effort'),
        sessionMode: has('--fresh') ? 'fresh' : has('--continue') ? 'continue' : undefined,
        followUp: opt('--follow-up'),
        for: opt('--for'),
        ...(poolName !== undefined ? { pool: poolName } : {}),
      };
      const prTarget = opt('--pr');
      if (prTarget !== undefined) d.pr = resolvePrTarget(repo, prTarget);
      const lane: Lane = has('--chore') ? 'chore' : 'work';
      const caller = callerSession(opt('--session'));
      const callerHelm = caller?.id ? helmOf(caller.id) : undefined;
      if (has('--headless')) d.headless = true;
      const helmDefault = callerHelm !== undefined && !d.headless && d.for === undefined && poolName === undefined && callerHelm.repos.includes(repo) && loadConfig().repos[repo] !== undefined;
      if (has('--trap-any') || helmDefault) {
        gateHelm(caller);
        const cfg = loadConfig();
        const helm = callerHelm;
        if (helm && !helm.repos.includes(repo)) throw new Error(`repo ${repo} is outside grounds ${helm.grounds}`);
        if (d.harness && d.harness !== 'claude' && d.harness !== 'codex') throw new UsageError('--harness takes claude or codex');
        if (!cfg.repos[repo]) throw new Error(`no repo "${repo}" is configured`);
        d.trapAny = true;
      }
      const thread = threadForLink(opt('--thread'), caller, opt('--grounds'));
      const warnings = startDispatch(d, lane, values('--attach'), caller);
      if (!d.pr && !d.followUp) {
        for (const url of briefPrMentions(d.brief, repo))
          warnings.push(`the brief names ${url}, but this dispatch will open its own draft PR; to push to that PR instead, dispatch with --pr ${url}`);
      }
      console.log(toonKV({ id: d.id, repo, lane, ...(d.pr ? { pr: d.pr.url } : {}), ...(d.for ? { for: d.for } : {}), ...(d.trapAny ? { for: 'first free suitable trap (no headless fallback)' } : {}), ...(d.pool ? { pool: d.pool } : {}), ...(d.headless ? { for: 'headless one-off (--headless)' } : !d.for && !d.trapAny && !d.pool ? { for: UNADDRESSED_DELIVERY } : {}), queued: d.queuedAt }));
      if (d.trapAny) console.log(toonKV(trapAnyOutlook(loadConfig(), repo, d.harness)));
      linkDispatchToThread(thread, d.id, d.brief);
      for (const w of warnings) console.log(toonKV({ warning: w }));
      console.log(
        toonHelp([
          `lobstah status ${d.id}`,
          `lobstah send ${d.id} "<instruction>"`,
          'lobstah man wait --timeout 900   (arm as a background task when the Stop hook asks)',
        ]),
      );
      break;
    }
    case 'ls': {
      const lanes: Lane[] = has('--all') ? ['work', 'chore'] : ['work'];
      const rows = lanes.flatMap((lane) => (['queue', 'active', 'done'] as const).flatMap((b) => rowsFor(lane, b)));
      console.log(toonTable('dispatches', rows, ['id', 'lane', 'bucket', 'state', 'updated', 'waiting', 'activity']));
      console.log(toonHelp(['lobstah status <id>', 'lobstah man tend   (verdict + stories + gates)']));
      break;
    }
    case 'status': {
      const id = pos[0];
      if (!id) {
        const rows = (['work', 'chore'] as Lane[]).flatMap((lane) => rowsFor(lane, 'active'));
        console.log(toonTable('active', rows, ['id', 'lane', 'state', 'sessionMode', 'updated', 'waiting', 'activity']));
        const queued = (['work', 'chore'] as Lane[]).flatMap((lane) => rowsFor(lane, 'queue'));
        if (queued.length > 0) console.log(toonTable('queued', queued, ['id', 'lane', 'queueReason']));
        const reviews = statusReviewRows();
        if (reviews.length > 0) console.log(toonTable('reviews', reviews, ['key', 'state', 'execution', 'attempts', 'nextRetry', 'reason']));
        const ignoredRequests = ignoredReviewRequestRows();
        if (ignoredRequests.length > 0) console.log(toonTable('ignoredReviewRequests', ignoredRequests, ['url', 'reason']));
        for (const p of dispatchProgress()) console.log(p.text);
        console.log(trapSummary(loadConfig()));
        const pools = poolViews(loadConfig());
        if (pools.length > 0) console.log(`\n${toonTable('pools', poolRows(pools), POOL_COLUMNS)}`);
        break;
      }
      if (id.startsWith('trap:')) {
        const profile = configuredTrapViews(loadConfig()).find((view) => view.profile === id.slice(5));
        if (!profile) throw new UsageError(`unknown configured profile ${id}`);
        console.log(JSON.stringify(profile, null, 2));
        break;
      }
      const namedTrap = trapByAddress(id);
      if (namedTrap) {
        const availability = trapAvailability(namedTrap);
        const progress = dispatchProgress().find((p) => p.id === namedTrap.claimed);
        console.log(toonKV({ trap: `wt:${namedTrap.trapId}`, name: namedTrap.name, label: trapLabel(namedTrap),
          session: namedTrap.sessionId, repo: namedTrap.repo ?? 'none', ...(namedTrap.configured ? { profile: namedTrap.configured.profile, grounds: namedTrap.configured.grounds, surface: namedTrap.configured.surface, cwd: namedTrap.cwd } : { worktree: namedTrap.worktree }),
          availability: availability.text, claimed: availability.dispatch, harness: namedTrap.harness, heartbeatAt: namedTrap.heartbeatAt,
          ...(progress ? { attention: progress.state, reason: progress.text } : {}) }));
        break;
      }
      const rostered = rosterByAddress(id);
      if (rostered) {
        console.log(toonKV({ trap: `wt:${rostered.trapId}`, name: rostered.name, state: rostered.state === 'ghosted' ? 'ghosted' : 'stowed', repo: rostered.repo,
          harness: rostered.profile?.harness ?? rostered.harness, ...(rostered.configured ? { profile: rostered.configured.profile, grounds: rostered.configured.grounds, surface: rostered.configured.surface, cwd: rostered.worktree } : { worktree: rostered.worktree }), creationReason: rostered.creationReason }));
        break;
      }
      if (id.startsWith('wt:') || /^[a-z]+-[a-z]+$/.test(id)) throw new Error(unknownTrapMessage(id));
      const lane = findLane(id);
      const descriptor = storedDescriptor(id, lane);
      const claim = readSessionClaim(id, lane);
      const log = readStatusLog(id, lane);
      const names = trapNamer();
      const since = queuedAt(id, lane);
      const claimedAt = claim?.at;
      const limited = dispatchUsageLimit(id, lane);
      const state = limited ? 'limited' : displayState({ log, lastEventAt: lastEventAt(id, lane), queued: since !== undefined, claimedAt });
      const live = fs.existsSync(path.join(laneDirs(lane).active, id));
      const activity = live ? activityView(readActivity(id, lane), wedgeSecs()) : undefined;
      const progress = live ? dispatchProgress().find((p) => p.id === id && p.lane === lane) : undefined;
      const waitingNow = live ? waitingView(log.at(-1)) : undefined;
      console.log(
        toonKV({
          id,
          lane,
          sessionMode: descriptor?.sessionMode ?? 'continue',
          state,
          ...(limited ? { usageLimit: limited.reason, resetAt: limited.resetAt } : {}),
          ...(progress ? { attention: progress.state, reason: progress.text } : {}),
          ...(descriptor?.systemRepair ? {
            repairPr: descriptor.pr?.url ?? '(unknown)',
            worker: trapAddressText(claim?.by ?? descriptor.for ?? 'headless', 'label', names),
            ...(state === 'queued' && descriptor.for ? { waitingForTrap: descriptor.systemRepair.trapWaitUntil ?? true } : {}),
          } : {}),
          ...(state === 'queued' ? { queued: since, queueReason: descriptor ? dispatchQueueReason(descriptor, lane) : 'descriptor unavailable' } : {}),
          ...dispatchTrap(id, lane, names),
          ...(descriptor?.pool || readEvidence(id, lane).pool ? { pool: readEvidence(id, lane).pool ?? `${descriptor!.pool} (no worktree yet)` } : {}),
          lastNote: log.at(-1)?.note === undefined ? undefined : nameTrapsIn(log.at(-1)!.note!, 'label', names),
          ...(waitingNow ? { [log.at(-1)!.verb]: waitingText(waitingNow) } : {}),
          ...(questionPark(id, lane) ? { parked: questionPark(id, lane)!.note.replace(/^parked: /, '') } : {}),
          ...(waitingNow?.until ? { until: waitingNow.until } : {}),
          ...(activity ? { activity: activityLine(activity) } : {}),
          ...livenessView(id, lane),
          entries: log.length,
          attachments: storedDescriptor(id, lane)?.attachments?.length ?? 0,
          ...(reportMarkdownPath(dispatchReportKey(id, lane)) ? { report: reportMarkdownPath(dispatchReportKey(id, lane)) } : {}),
        }),
      );
      console.log(
        toonHelp(
          state === 'needs-decision' || state === 'blocked'
            ? [`lobstah send ${id} "<answer>"`, `lobstah logs ${id} --follow`]
            : state === 'done' || state === 'failed'
              ? [
                  `lobstah catch ${id}   (branch, commits, PR)`,
                  `lobstah send ${id} "<instruction>"   (wakes it as a follow-up in its worktree)`,
                ]
              : [`lobstah logs ${id} --follow`, `lobstah send ${id} "<instruction>"`],
        ),
      );
      break;
    }
    case 'logs': {
      const id = pos[0];
      if (!id) throw new Error('logs requires a dispatch id');
      const lane = findLane(id);
      const file = eventsPath(id, lane);
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8');
        const lines = raw.split('\n').filter((l) => l.length > 0);
        const LIMIT = 50;
        if (!has('--full') && lines.length > LIMIT) {
          console.log(`(truncated: last ${LIMIT} of ${lines.length} events — \`lobstah logs ${id} --full\` for all)`);
          for (const l of lines.slice(-LIMIT)) console.log(l);
        } else {
          process.stdout.write(raw);
        }
      }
      if (has('--follow')) {
        let size = fs.existsSync(file) ? fs.statSync(file).size : 0;
        setInterval(() => {
          if (!fs.existsSync(file)) return;
          const now = fs.statSync(file).size;
          if (now > size) {
            const fd = fs.openSync(file, 'r');
            const buf = Buffer.alloc(now - size);
            fs.readSync(fd, buf, 0, buf.length, size);
            fs.closeSync(fd);
            process.stdout.write(buf.toString('utf8'));
            size = now;
          }
        }, 1000);
        await new Promise(() => {});
      }
      break;
    }
    case 'send': {
      const [target, ...rest] = pos;
      if (!target || (rest.length === 0 && !has('--attach') && !has('--compact')))
        throw new Error('send requires a target (dispatch id, wt:<trap>, or session:<id>) and a message or --attach <file>');
      const cfgSend = loadConfig();
      const sender = callerSession(opt('--session'));
      const sid = sender?.id;
      gateHelm(sender);
      const thread = threadForLink(opt('--thread'), sender, undefined);
      const noDispatchForThread = '--thread links a dispatch: this trap has none claimed. Send to the dispatch id instead';
      const claimedBrief = (id: string) => { try { return storedDescriptor(id, laneOf(id) ?? 'work')?.brief; } catch { return undefined; } };
      const forDecision = opt('--for-decision');
      if (forDecision !== undefined && decisionHandoff(forDecision)?.state !== 'answered')
        throw new UsageError(`${forDecision} has no answer awaiting your ack — \`lobstah man tend\` lists answered cards`);
      const ackSent = (to: string) => {
        if (forDecision === undefined) return;
        const ack = ackDecision(forDecision, { note: `Sent to ${to.slice(0, 8)}: ${(rest.join(' ') || 'files').split('\n')[0]}`, by: 'send' });
        console.log(toonKV({ acked: forDecision, at: ack.ackedAt }));
      };
      const from = sid !== undefined && helmOf(sid) !== undefined ? 'helm' : sid !== undefined ? `session:${sid.slice(0, 8)}` : 'terminal';
      const text = rest.join(' ') || (has('--compact') ? 'Compact your context before continuing the dispatch.' : '');
      const prOnlyForFollowUp = '--pr applies only when send starts a follow-up of a finished dispatch; to work on a PR, dispatch with --pr';
      if (target.startsWith('wt:') || target.startsWith('session:') || trapByAddress(target) || /^[a-z]+-[a-z]+$/.test(target)) {
        if (opt('--pr') !== undefined) throw new UsageError(prOnlyForFollowUp);
        let trapId = target.startsWith('session:') ? undefined : trapByAddress(target)?.trapId;
        if (!trapId && target.startsWith('session:')) {
          const t = trapBySession(target.slice('session:'.length));
          if (!t)
            throw new Error(
              `session ${target.slice('session:'.length, 'session:'.length + 8)} is not signed on anywhere — no trap to deliver to`,
            );
          trapId = t.trapId;
        }
        const graceMs = cfgSend.soak.signOffGraceSecs * 1000;
        if (!trapId && !target.startsWith('session:')) {
          const v = target.replace(/^wt:/, '');
          const id = trapIdForName(v) ?? v;
          if (recentlySignedOff(id, graceMs)) trapId = id;
        }
        if (!trapId) throw new Error(unknownTrapMessage(target));
        const reg = readTrap(trapId);
        const off = reg ? undefined : recentlySignedOff(trapId, graceMs);
        if (!reg && off) {
          if (has('--compact')) throw new UsageError('--compact needs a live trap session');
          if (thread !== undefined) throw new UsageError(noDispatchForThread);
          const attachments = copyFiles(values('--attach'), trapAttachmentsDir(trapId)) ?? [];
          const name = sendTrapMessage(trapId, from, [text, attachmentBlock(attachments)].filter(Boolean).join('\n\n'), attachments);
          const leftSecs = Math.max(0, Math.round((Date.parse(off.at) + graceMs - Date.now()) / 1000));
          console.log(toonKV({ name: off.name, to: `wt:${trapId}`, from, queued: name }));
          console.log(
            toonKV({
              warning: `the trap signed off ${Math.round((Date.now() - Date.parse(off.at)) / 1000)}s ago — the message is held and delivers if its worktree re-soaks within ${leftSecs}s; otherwise it bounces back to the helm.`,
            }),
          );
          ackSent(trapId);
          break;
        }
        if (!reg) throw new Error(`${unknownTrapMessage(target)} — \`lobstah man tend\` lists live traps`);
        if (thread !== undefined && !reg.claimed) throw new UsageError(noDispatchForThread);
        if (has('--compact')) console.log(toonKV({ compact: await compactTrapSession(reg, reg.claimed ? { id: reg.claimed, lane: laneOf(reg.claimed) ?? 'work' } : undefined) }));
        const attachments = copyFiles(values('--attach'), trapAttachmentsDir(trapId)) ?? [];
        const block = attachmentBlock(attachments);
        const name = sendTrapMessage(trapId, from, [text, block].filter(Boolean).join('\n\n'), attachments);
        const hbAgeSecs = Math.round((Date.now() - (Date.parse(reg.heartbeatAt) || 0)) / 1000);
        console.log(toonKV({ name: reg.name, to: `wt:${trapId}`, from, queued: name }));
        if (reg.firstParkedAt === undefined || hbAgeSecs > cfgSend.soak.deferSecs) {
          console.log(
            toonKV({
              warning: `the trap is not currently parked (heartbeat ${hbAgeSecs}s ago) — the message delivers at its next park; an undeliverable message bounces back to the helm, never to a stranger.`,
            }),
          );
        }
        if (reg.claimed) linkDispatchToThread(thread, reg.claimed, claimedBrief(reg.claimed));
        ackSent(trapId);
        break;
      }
      const chain = dispatchChain(target);
      const addressedDispatch = chain.find((member) => member.id === target)!;
      const addressedQuestion = questionEntry(readStatusLog(addressedDispatch.id, addressedDispatch.lane));
      const active = chain.filter(liveChainMember).at(-1);
      const queued = chain.filter((member) => member.bucket === 'queue').at(-1);
      const recipient = addressedQuestion && hasLiveTrapClaim(addressedDispatch) ? addressedDispatch : active ?? queued;
      if (recipient) {
        if (opt('--pr') !== undefined) throw new UsageError(prOnlyForFollowUp);
        const member = recipient;
        if (has('--compact')) console.log(toonKV({ compact: await compactDispatchSession(member.id, member.lane) }));
        const attachments = copyFiles(values('--attach'), dispatchAttachmentsDir(member.id, member.lane)) ?? [];
        const block = attachmentBlock(attachments);
        const name = sendMessage(
          member.id,
          member.lane,
          `[from ${from}]\n${[text, block].filter(Boolean).join('\n\n')}`,
          from,
          attachments,
        );
        if (member.id !== addressedDispatch.id && addressedQuestion) {
          commitQuestionAnswer(addressedDispatch.id, addressedDispatch.lane, addressedQuestion.at, () => ({
            value: undefined,
            text: `[from ${from}]\nAnswer delivered to dispatch ${member.id}:\n${text}`,
            from,
            attachments,
          }));
        }
        console.log(`delivered: inbox of ${member.id}${member.bucket === 'queue' ? ' (queued)' : ''}`);
        if (member.id !== target) console.log(`joined: follow-up ${member.id} of ${target}`);
        if (member.bucket === 'queue') console.log(toonKV({ delivery: member.descriptor.for ?? member.descriptor.pool ?? 'unaddressed', queueReason: dispatchQueueReason(member.descriptor, member.lane) }));
        const expects = !has('--no-reply');
        if (expects) expectReply({ dispatchId: member.id, lane: member.lane, from, text });
        console.log(toonKV({ id: member.id, from, queued: name, ...(expects ? { reply: 'expected' } : {}) }));
        linkDispatchToThread(thread, member.id, member.descriptor.brief);
        ackSent(member.id);
        break;
      }
      const origin = chain.at(-1)!;
      const lastVerb = readStatusLog(origin.id, origin.lane).at(-1)?.verb;
      if (origin.bucket !== 'done' && lastVerb !== 'done' && lastVerb !== 'failed' && lastVerb !== 'needs-decision' && lastVerb !== 'blocked') {
        throw new Error(`dispatch ${origin.id} has no live worker but is not finished — wait for reconciliation before sending`);
      }
      let address: string | undefined;
      let headless = false;
      const claimFile = path.join(laneDirs(origin.lane)[origin.bucket], origin.id, 'claim.json');
      let claimedBy: string | undefined;
      const originEvidence = readEvidence(origin.id, origin.lane);
      try {
        claimedBy = (JSON.parse(fs.readFileSync(claimFile, 'utf8')) as { by?: string }).by;
      } catch {
        const launched = Date.parse(originEvidence.worker?.observedAt ?? '') || 0;
        const delivered = Date.parse(originEvidence.deliveredAt ?? '') || 0;
        if (!originEvidence.worker || delivered > launched) claimedBy = originEvidence.deliveredTo;
      }
      const trap = claimedBy?.startsWith('wt:') ? readTrap(claimedBy.slice('wt:'.length)) : undefined;
      if (trap && Date.now() - (Date.parse(trap.heartbeatAt) || 0) < loadConfig().soak.ttlSecs * 1000) address = claimedBy;
      else headless = true;
      if (has('--compact')) {
        if (!trap) throw new UsageError('--compact needs a live trap session');
        console.log(toonKV({ compact: await compactTrapSession(trap) }));
      }
      if (origin.descriptor.target && opt('--pr')) throw new UsageError('configured trap results do not accept PR evidence');
      const followUp: Descriptor = {
        id: randomUUID(),
        repo: origin.descriptor.repo,
        ...(origin.descriptor.target ? { target: origin.descriptor.target } : {}),
        brief: `Follow-up instruction from ${from} on dispatch ${origin.id}:\n${text}`,
        sessionMode: 'continue',
        followUp: origin.descriptor.target ? undefined : origin.id,
        for: origin.descriptor.target ? `trap:${origin.descriptor.target.profile}` : address,
        ...(!address && origin.descriptor.pool ? { pool: origin.descriptor.pool } : {}),
        ...(opt('--pr') !== undefined ? { pr: resolvePrTarget(origin.descriptor.repo!, opt('--pr')!) } : {}),
      };
      const warnings = startDispatch(followUp, origin.lane, values('--attach'), sender);
      if (!has('--no-reply')) expectReply({ dispatchId: followUp.id, lane: origin.lane, from, text });
      if (lastVerb === 'needs-decision' || lastVerb === 'blocked') {
        sendMessage(origin.id, origin.lane, `[from ${from}]\n${text}`, from);
      }
      console.log(`started: follow-up ${followUp.id} of ${origin.id}`);
      if (origin.descriptor.target) console.log(`delivery: trap:${origin.descriptor.target.profile} (sticky configured profile)`);
      else if (headless) console.log(`delivery: unaddressed${followUp.pool ? ` (pool ${followUp.pool})` : ''}; a matching trap or headless worker may take it`);
      else console.log(`delivery: ${trapAddressText(address!, 'label')} (sticky; follows the previous trap claim)`);
      for (const warning of warnings) console.log(toonKV({ warning }));
      linkDispatchToThread(thread, followUp.id, origin.descriptor.brief);
      ackSent(origin.id);
      break;
    }
    case 'report': {
      const [id, asked, ...rest] = pos;
      if (!id || !asked) throw new Error(`report requires an id and a verb (${VERBS.join('|')})`);
      const lane = findLane(id);
      const note = rest.join(' ') || undefined;
      const askedWaiting = { waitingOn: opt('--waiting-on'), link: opt('--link'), until: opt('--until') };
      const prDone = trapPrWaitAsDone(id, lane, asked, askedWaiting, values('--pr'));
      const verb = prDone ? 'done' : asked;
      const reportedPrs = prDone ? prDone.prs : values('--pr');
      const prUrl = reportedPrs[0];
      const noWatch = has('--no-watch');
      const waiting = prDone ? {} : askedWaiting;
      const saysWaiting = !prDone && (askedWaiting.waitingOn !== undefined || askedWaiting.link !== undefined || askedWaiting.until !== undefined);
      if (saysWaiting && isVerb(verb)) {
        try {
          waitingFields(verb, waiting);
        } catch (err) {
          throw new UsageError(`${err instanceof Error ? err.message : String(err)}\n\n${usageFor('report')!}`);
        }
      }
      if (verb === 'done') {
        const unread = unhandled(id, lane);
        if (unread.length > 0) {
          for (const m of unread) {
            console.log(`--- message ${m.file}`);
            console.log(m.text);
            acknowledge(id, lane, m.file);
          }
          throw new Error(
            `not reported done: ${unread.length} unread message(s) for ${id} arrived while you worked. ` +
              'They are printed above and now marked read. Act on them, then report done again.',
          );
        }
        const review = listReviews().find(item => {
          const round = latestRound(item);
          return round?.dispatch === id && round.state === 'drafting';
        });
        if (review) {
          const draft = readRoundDraft(review.key, latestRound(review)!.id);
          if ('error' in draft) throw new Error(`not reported done: ${draft.error} Fix the review draft and report done again.`);
        }
      }
      const reportFile = opt('--report');
      const attachFiles = values('--attach');
      const attachDirs = values('--attach-dir');
      if (reportFile !== undefined && verb !== 'done' && verb !== 'failed')
        throw new UsageError(`--report goes with done or failed\n\n${usageFor('report')!}`);
      if ((attachFiles.length > 0 || attachDirs.length > 0) && reportFile === undefined)
        throw new UsageError(`--attach and --attach-dir go with --report\n\n${usageFor('report')!}`);
      const configuredReport = storedDescriptor(id, lane)?.target;
      if (configuredReport && (prUrl || values('--human-gate').length)) throw new UsageError('configured trap results accept files and screenshots, not PR evidence');
      let filed: ReportMeta | undefined;
      if (reportFile !== undefined) {
        try {
          filed = fileDispatchReport(id, lane, reportFile, attachFiles, attachDirs);
        } catch (err) {
          if (err instanceof ReportError) throw new UsageError(err.message);
          throw err;
        }
      }
      const permCommand = opt('--ask');
      const permPath = opt('--ask-path');
      if ((permCommand !== undefined || permPath !== undefined) && verb !== 'needs-decision')
        throw new UsageError(`--ask and --ask-path go with needs-decision\n\n${usageFor('report')!}`);
      if (permCommand !== undefined && permPath !== undefined) throw new UsageError('--ask takes a command, --ask-path a file: name one');
      const intentText = opt('--intent');
      const intentPatterns = values('--allow');
      if ((intentText !== undefined || intentPatterns.length > 0) && permCommand === undefined && permPath === undefined) throw new UsageError(`--intent and --allow go with --ask or --ask-path\n\n${usageFor('report')!}`);
      if ((intentPatterns.length > 0) !== (intentText !== undefined)) throw new UsageError(`--intent and --allow go together: the patterns are what's allowed, and the sentence labels them\n\n${usageFor('report')!}`);
      let proposedIntent: GrantIntent | undefined;
      if (intentText !== undefined) {
        try {
          proposedIntent = validateIntent({ text: intentText, patterns: intentPatterns.map(parseIntentPattern) });
        } catch (err) {
          if (err instanceof GrantError) throw new UsageError(err.message);
          throw err;
        }
      }
      const runScript = opt('--run');
      let runNote = '';
      if (runScript !== undefined) {
        if (verb !== 'needs-decision') throw new UsageError(`--run goes with needs-decision\n\n${usageFor('report')!}`);
        try {
          const by = readSessionClaim(id, lane)?.by;
          const proposal = proposeRunScript(id, runScript, by?.startsWith('wt:') ? by : undefined);
          runNote = ` [run proposal ${proposal.sha256.slice(0, 12)}: lobstah man ask ${id} --title "…" --run ${proposal.file}]`;
        } catch (err) {
          if (err instanceof RunCardError) throw new UsageError(err.message);
          throw err;
        }
      }
      const titleClaim = verb === 'done' || verb === 'failed' ? readSessionClaim(id, lane) : undefined;
      const titleTrap = titleClaim?.by.startsWith('wt:') ? readTrap(titleClaim.by.slice(3)) : undefined;
      const asksPermission = permCommand !== undefined || permPath !== undefined;
      const reportingSession = callerSession(opt('--session'));
      const reporter = reportingSession ? trapBySession(reportingSession.id) : readTrap(trapIdAbove(process.cwd()) ?? '');
      const entry = appendStatus(id, lane, verb, runNote ? `${note ?? ''}${runNote}`.trim() : note, undefined, saysWaiting ? waiting : undefined, true, asksPermission, reporter);
      const reportingTrap = readSessionClaim(id, lane)?.by;
      const releasedDevices = releaseDevicesOnReport(entry.verb, reportingTrap?.startsWith('wt:') ? reportingTrap.slice('wt:'.length) : undefined);
      if (prDone) console.log(`note: a trap doesn't park on its own PR; recorded done --pr ${prDone.prs.join(' --pr ')}. The PR's watch starts the next round on review feedback, a failing check or a merge.`);
      if (verb === 'failed') recordPushFailure(id, lane, note);
      if (verb === 'done' && !configuredReport) {
        const claim = readSessionClaim(id, lane);
        let ownCheckout = false;
        if (claim?.by.startsWith('wt:') && claim.worktree && fs.existsSync(claim.worktree)) {
          const rel = path.relative(canon(claim.worktree), canon(process.cwd()));
          const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
          const who = callerSession(opt('--session'))?.id;
          const manning = readTrap(claim.by.slice('wt:'.length))?.sessionId;
          ownCheckout = inside || (who !== undefined && (who === claim.sessionId || who === manning));
        }
        if (ownCheckout) {
          const git = (args: string[]) => spawnSync('git', args, { cwd: claim!.worktree, encoding: 'utf8', timeout: 10_000 });
          const head = git(['rev-parse', 'HEAD']);
          const branch = git(['branch', '--show-current']);
          if (head.status === 0 && branch.status === 0)
            mergeEvidence(id, lane, { commits: [head.stdout.trim()], branch: branch.stdout.trim() });
        }
      }
      let reportPrs: string[] = [];
      let discovery: ReturnType<typeof dispatchPrDiscovery> | undefined;
      if (prUrl) {
        const retiredPr = await retireRunnerPr(id, lane, reportedPrs).catch((error: unknown) => {
          console.log(`warning: placeholder PR closure failed: ${error instanceof Error ? error.message : String(error)}`);
        });
        const ev = readEvidence(id, lane);
        const worktree = readSessionClaim(id, lane)?.worktree ?? ev.worktree;
        const branches = [...new Set([ev.branch, ...(ev.pushes ?? []).map((p) => p.branch)])].filter(
          (b): b is string => !!b && b !== 'HEAD',
        );
        discovery = dispatchPrDiscovery(reportedPrs, { cwd: worktree && fs.existsSync(worktree) ? worktree : process.cwd(), branches });
        if (retiredPr) {
          discovery.urls = discovery.urls.filter((url) => url !== retiredPr);
          delete discovery.positions[retiredPr];
        }
        reportPrs = discovery.urls;
        if (discovery.urls.length) recordDispatchPrs(id, lane, discovery, false);
        else mergeEvidence(id, lane, { prUrl });
      }
      const gatesNamed = recordReportedGates(id, lane, values('--human-gate'), prUrl);
      if (verb === 'needs-decision' && !asksPermission) {
        try { await publishDispatchQuestions(id, lane); }
        catch (error) { console.log(`warning: PR question delivery will retry: ${error instanceof Error ? error.message : String(error)}`); }
      }
      const prWatches =
        verb !== 'failed' && prUrl && !noWatch && !storedDescriptor(id, lane)?.systemRepair
          ? reportPrs.map((u) => autoRegisterPrWatch(id, u)).filter((w): w is Watch => !!w)
          : verb === 'paused' && !noWatch
            ? registerWaitWatches(id, lane, entry)
            : [];
      const warnings = [waitWarning(id, lane, entry), filed && unattachedWarning(filed)].filter((w): w is string => !!w);
      let permissionCard: string | undefined;
      if (permCommand !== undefined || permPath !== undefined) {
        const { askPermission } = await import('./grants-cli.js');
        const claim = readSessionClaim(id, lane);
        const askingTrap = claim?.by.startsWith('wt:') ? readTrap(claim.by.slice(3)) : undefined;
        const harness = askingTrap?.harness === 'claude' || askingTrap?.harness === 'codex' ? askingTrap.harness : 'any';
        permissionCard = askPermission({
          dispatch: id,
          lane,
          ...(storedDescriptor(id, lane)?.repo ? { repo: storedDescriptor(id, lane)!.repo } : {}),
          ask: {
            ...(permCommand !== undefined ? { command: permCommand.trim() } : { path: path.resolve(permPath!) }),
            harness,
            ...(askingTrap ? { trap: askingTrap.name ?? askingTrap.trapId } : {}),
            ...(proposedIntent ? { intent: proposedIntent } : {}),
          },
          ...(note ? { note } : {}),
        }).key;
      }
      console.log(
        toonKV({
          id,
          verb: entry.verb,
          at: entry.at,
          ...(permissionCard ? { card: permissionCard } : {}),
          ...(titleTrap?.name ? { title: titleTrap.name } : {}),
          ...(entry.waitingOn ? { waitingOn: entry.waitingOn } : {}),
          ...(entry.link ? { link: entry.link } : {}),
          ...(entry.until ? { until: entry.until } : {}),
          ...(prUrl ? { prUrl } : {}),
          ...(reportPrs.length > 1 ? { prs: reportPrs.join(', ') } : {}),
          ...(prWatches.length ? { watch: prWatches.map((w) => w.key).join(', ') } : {}),
          ...(warnings.length ? { warning: warnings.join('; ') } : {}),
          ...(gatesNamed.length ? { humanGates: gatesNamed.join(', ') } : {}),
          ...(releasedDevices.length ? { devicesReleased: releasedDevices.join(', ') } : {}),
          ...(filed ? { report: reportMarkdownPath(filed.key), reportKey: filed.key, reportTitle: filed.title } : {}),
        }),
      );
      const soaked = readSessionClaim(id, lane)?.by.startsWith('wt:') ?? false;
      const next =
        verb === 'needs-decision' || verb === 'blocked'
          ? soaked
            ? [
                `lobstah soak --wait   (the answer arrives in this dispatch's inbox at your next park — run this now)`,
                `lobstah inbox ${id}   (check for it any time)`,
              ]
            : [`lobstah inbox ${id}   (the answer arrives here — check at checkpoints)`]
          : verb === 'done' || verb === 'failed'
            ? soaked
              ? [`lobstah soak --wait   (hookless only; otherwise end your turn for the Stop hook)`, `lobstah stow   (sign off instead)`]
              : []
            : verb === 'working'
              ? [`Continue the task now in this same turn; do not park after an acknowledgement or takeover note.`, `lobstah inbox ${id}   (check at natural checkpoints)`]
              : soaked
                ? [`lobstah soak --wait   (hookless only; otherwise end your turn to wait in the Stop hook)`]
                : [];
      if (next.length > 0) console.log(toonHelp(next));
      break;
    }
    case 'inbox': {
      const id = pos[0];
      if (!id) throw new Error('inbox requires a dispatch id');
      const lane = findLane(id);
      const msgs = unhandled(id, lane);
      if (msgs.length === 0) {
        console.log(toonKV({ id, inbox: 'empty' }));
        break;
      }
      for (const m of msgs) {
        console.log(`--- message ${m.file}`);
        console.log(m.text);
        acknowledge(id, lane, m.file);
      }
      break;
    }
    case 'attach': {
      const id = pos[0];
      if (!id) throw new Error('attach requires a dispatch id');
      const lane = findLane(id);
      const state = reconcile({ log: readStatusLog(id, lane), lastEventAt: lastEventAt(id, lane) });
      if (state === 'working' && !has('--force')) {
        throw new Error(
          `${id} is still working — attaching would put two writers on one session. ` +
            `Follow it with \`lobstah logs ${id} --follow\`, steer it with \`lobstah send\`, ` +
            `or pass --force after cancelling.`,
        );
      }
      const { harness = 'claude', sessionId } = resolveSessionHarness(id, loadConfig(), lane);
      if (!sessionId) throw new Error(`${id} has no recorded harness session to attach to`);
      if (!has('--print')) {
        const holders = sessionHolders(sessionId);
        if (holders.length) throw new Error(`not attaching ${id}: ${sessionHolderText(sessionId, holders)}`);
        const claiming = listRoster().filter((entry) => entry.sessionId === sessionId);
        if (claiming.length > 1) throw new Error(`not attaching ${id}: session ${sessionId.slice(0, 8)} is claimed by traps ${claiming.map((entry) => entry.name).join(', ')}, and a resume would make a second writer`);
      }
      if (harness === 'codex' && codexDesktopThread(sessionId)) {
        throw new Error(
          `${id}: ${CODEX_DESKTOP_THREAD} (session ${sessionId}) — open it in the Codex desktop app, ` +
            `or \`lobstah dispatch --follow-up ${id}\` to start cold with a progress note`,
        );
      }
      const worktree = dispatchWorktree(id, lane).path;
      const cwd = fs.existsSync(worktree) ? worktree : process.cwd();
      const invocation = harness === 'codex' ? codexInvocation(['resume', sessionId]) : { file: 'claude', argv: ['--resume', sessionId] };
      if (!invocation) throw new Error('no codex CLI found — neither on PATH nor vendored by @openai/codex-sdk');
      if (has('--print')) {
        console.log(toonKV({ id, harness, sessionId, cwd, command: `${invocation.file} ${invocation.argv.join(' ')}` }));
        break;
      }
      const res = spawnSync(invocation.file, invocation.argv, { cwd, stdio: 'inherit' });
      if (res.error) throw new Error(`could not launch ${invocation.file}: ${res.error.message}`);
      break;
    }
    case 'swap': {
      const id = pos[0];
      if (!id) throw new Error('swap requires a dispatch id');
      {
        gateHelm(callerSession(opt('--session')));
      }
      const lane = findLane(id);
      const activeDir = path.join(laneDirs(lane).active, id);
      if (readSessionClaim(id, lane)?.by.startsWith('wt:') || queuedDescriptor(id, lane)?.for?.startsWith('wt:')) {
        const harness = opt('--harness') ?? resolveSessionHarness(id, loadConfig(), lane).harness;
        if (!harness) throw new Error('name the target harness with --harness claude|codex');
        const result = await swapTrapCatch(id, lane, { cfg: loadConfig(), harness, model: opt('--model'), effort: opt('--effort'), by: callerSession(opt('--session'))?.id });
        console.log(toonKV({ id, harness: result.harness, swapped: true, trap: result.trap, session: result.registration.sessionId }));
        break;
      }
      if (!fs.existsSync(activeDir)) throw new Error(`${id} is not active — swap only applies to in-flight dispatches`);

      const descFile = path.join(activeDir, 'descriptor.json');
      const descriptor = JSON.parse(fs.readFileSync(descFile, 'utf8')) as Descriptor;
      const fromHarness = resolveSessionHarness(id, loadConfig(), lane).harness ?? descriptor.harness ?? 'default';
      for (const key of ['harness', 'model', 'effort'] as const) {
        const v = opt(`--${key}`);
        if (v) descriptor[key] = v;
      }
      if (opt('--harness')) descriptor.harnessExplicit = true;
      if (opt('--model')) descriptor.modelExplicit = true;
      fs.writeFileSync(descFile, JSON.stringify(descriptor, null, 2));

      const worktree = dispatchWorktree(id, lane).path;
      fs.writeFileSync(path.join(activeDir, 'handoff'), handoffNote(fromHarness, worktreeProgress(worktree)));

      const runnerFile = path.join(activeDir, 'runner.json');
      if (fs.existsSync(runnerFile)) {
        const runner = JSON.parse(fs.readFileSync(runnerFile, 'utf8')) as { pid: number; processStartTime?: string };
        if (pidAlive(runner.pid, runner.processStartTime)) killGroup(runner.pid, 'SIGKILL');
        fs.unlinkSync(runnerFile);
      }
      appendStatus(id, lane, 'working', `swapped to ${descriptor.harness ?? 'default'} — awaiting respawn`);
      console.log(toonKV({ id, harness: descriptor.harness ?? 'default', model: descriptor.model, swapped: true }));
      break;
    }
    case 'catch': {
      const id = pos[0];
      if (!id) throw new Error('catch requires a dispatch id');
      const lane = findLane(id);
      const log = readStatusLog(id, lane);
      const ev = readEvidence(id, lane);
      const names = trapNamer();
      console.log(
        toonKV({
          id,
          state: displayState({
            log,
            lastEventAt: lastEventAt(id, lane),
            queued: queuedAt(id, lane) !== undefined,
            claimedAt: readSessionClaim(id, lane)?.at,
          }),
          branch: ev.branch,
          prUrl: ev.prUrl,
          ...(dispatchPrUrls(ev).length > 1
            ? {
                prs: dispatchPrUrls(ev)
                  .map((u) => {
                    const record = readPr(parsePrRef(u)!.key);
                    return record ? `${prBadge(record).text} ${u}` : u;
                  })
                  .join('; '),
              }
            : {}),
          sessionId: ev.sessionId,
          ...worktreeView(id, lane),
          ...dispatchTrap(id, lane, names),
          note: log.at(-1)?.note === undefined ? undefined : nameTrapsIn(log.at(-1)!.note!, 'label', names),
          ...(reportMarkdownPath(dispatchReportKey(id, lane)) ? { report: reportMarkdownPath(dispatchReportKey(id, lane)) } : {}),
        }),
      );
      if (ev.pr) {
        const c = ev.pr.checks;
        console.log(
          toonKV({
            pr: prBadge(ev.pr).text,
            prState: ev.pr.state,
            prDraft: ev.pr.draft,
            prReview: ev.pr.reviewDecision || 'none',
            ...(ev.pr.review
              ? {
                  prChangesRequested: ev.pr.review.changesRequested,
                  ...(ev.pr.review.unresolvedThreads !== undefined ? { prUnresolvedThreads: ev.pr.review.unresolvedThreads } : {}),
                  ...(ev.pr.review.lastReviewAt ? { prLastReviewAt: ev.pr.review.lastReviewAt } : {}),
                }
              : {}),
            prMergeState: ev.pr.mergeStateStatus,
            prHead: ev.pr.headSha,
            prChecks: `${c.passed}/${c.total} passed, ${c.failed} failed, ${c.pending} pending`,
            prObservedAt: ev.pr.observedAt,
          }),
        );
      }
      if (ev.commits?.length) {
        console.log(`commits[${ev.commits.length}]:`);
        for (const c of ev.commits) console.log(`  ${c}`);
      }
      if (fs.existsSync(path.join(laneDirs(lane).done, id))) {
        console.log(toonHelp([`lobstah send ${id} "<instruction>"   (wakes it as a follow-up in its worktree)`]));
      }
      const attachments = storedDescriptor(id, lane)?.attachments ?? [];
      if (attachments.length > 0)
        console.log(
          toonTable(
            'attachments',
            attachments.map((a) => ({ ...a })),
            ['name', 'type', 'bytes', 'path'],
          ),
        );
      break;
    }
    case 'pr': {
      const { mergeWhenGreenCommand } = await import('./pr-merge-command.js');
      console.log(mergeWhenGreenCommand(pos, { opt, has }));
      break;
    }
    case 'prs': {
      const now = Date.now();
      const watches = new Map(listWatches().map((w) => [w.key, w]));
      const records = readPrs();
      const rows = records.sort(prNewestFirst(records));
      console.log(
        toonTable(
          'prs',
          rows.map((r) => {
            const watch = watches.get(r.key);
            const ageMins = Math.max(0, Math.floor((now - Date.parse(r.observedAt)) / 60_000));
            return {
              number: `#${r.number}`,
              title: cutPrTitle(r.title),
              repo: r.repo,
              state: r.state,
              badge: prBadge(r).text,
              draft: r.draft,
              checks: `${r.checks.passed}/${r.checks.total} passed, ${r.checks.failed} failed, ${r.checks.pending} pending`,
              observed: Number.isFinite(ageMins) ? `${ageMins}m ago` : 'unknown',
              watch: watch ? (watch.lastError ? 'error' : watch.done ? 'done' : 'watching') : 'no watch',
            };
          }),
          ['number', 'title', 'repo', 'state', 'badge', 'draft', 'checks', 'observed', 'watch'],
        ),
      );
      break;
    }
    case 'cull': {
      console.log(await runCullWithServers(Number(opt('--older-than') ?? '14'), has('--apply'), { idleHours: Number(opt('--idle-hours') ?? '12') }));
      console.log(runDeviceCull(loadConfig().devices, has('--apply')));
      break;
    }
    case 'man:manual': {
      console.log(MANUAL);
      break;
    }
    case 'reports': {
      const rows = reportRows();
      console.log(has('--json') ? JSON.stringify({ reports: rows }) : toonTable('reports', rows, ['key', 'title', 'author', 'from', 'filedAt', 'acked']));
      break;
    }
    case 'reviews': {
      if (pos[0] === 'explain') {
        const key = pos[1];
        if (!key) throw new UsageError('reviews explain requires a review key');
        const detail = explainReview(key);
        if (!detail) throw new UsageError('No usable review metadata. Run lobstah doctor to inspect storage problems.');
        console.log(JSON.stringify(detail, null, has('--json') ? undefined : 2));
        break;
      }
      if (pos[0] === 'seen') {
        if (!pos[1] || !markReviewSeen(pos[1])) throw new UsageError('no such review');
        console.log(toonKV({ key: pos[1], seen: true })); break;
      }
      if (pos[0] === 'decisions') {
        const held = heldDecisionRows();
        if (has('--json')) { console.log(JSON.stringify({ decisions: held })); break; }
        console.log(toonTable('decisions', held.map(row => ({ ...row, options: heldDecisionOptionsText(row) })), ['key', 'decision', 'question', 'options', 'answer']));
        if (held.length) console.log(toonHelp(['answer with --option <option-id>, or --text "<your answer>" in its place']));
        break;
      }
      if (pos[0] === 'answer') {
        const [, key, decisionId] = pos;
        const option = opt('--option');
        const text = opt('--text');
        if (!key || !decisionId || pos.length > 3 || (option === undefined) === (text === undefined))
          throw new UsageError(`reviews answer needs a review key, a decision id, and one of --option or --text\n\n${usageFor('reviews')!}`);
        const answered = answerHeldReviewDecision(key, decisionId, option !== undefined ? { optionId: option } : { text: text! });
        console.log(toonKV({ ...answered }));
        break;
      }
      if (pos[0] === 'redraft' || pos[0] === 'post' || pos[0] === 'dismiss' || pos[0] === 'draft' || pos[0] === 'unmute') {
        const key = pos[1];
        if (!key) throw new UsageError(`reviews ${pos[0]} requires a review key\n\n${usageFor('reviews')!}`);
        if (pos[0] === 'unmute') {
          const unmuted = unmuteReview(key);
          if (typeof unmuted === 'string') throw new Error(unmuted);
          console.log(toonKV({ key, muted: false, next: 'the next lobstah pick cycle reads its review requests again' }));
          break;
        }
        acknowledgeReview(key);
        if (pos[0] === 'draft') {
          const why = await draftReviewOnDemand(key);
          if (why) throw new Error(why);
          console.log(toonKV({ key, state: 'drafting' }));
        } else if (pos[0] === 'redraft') {
          const why = await redraftReviewRound(key, { newRound: has('--new') });
          if (why) throw new Error(why);
          console.log(toonKV({ key, state: 'requested', next: 'the next lobstah pick cycle starts a draft job' }));
        } else if (pos[0] === 'dismiss') {
          const why = await dismissReviewRound(key, 'cli');
          if (why) throw new Error(why);
          console.log(toonKV({ key, state: 'dismissed' }));
        } else {
          const event = opt('--event') ?? 'COMMENT';
          if (event !== 'COMMENT' && event !== 'APPROVE' && event !== 'REQUEST_CHANGES') throw new UsageError('--event must be COMMENT, APPROVE or REQUEST_CHANGES');
          const out = await postReview(key, { by: 'cli', event });
          if (!out.posted) throw new Error(out.why);
          console.log(toonKV({ key, state: 'posted', reviewId: out.reviewId, event }));
        }
        break;
      }
      const rows = reviewRows(has('--all'));
      console.log(has('--json') ? JSON.stringify({ reviews: rows }) : toonTable('reviews', rows, ['key', 'title', 'author', 'requestedBy', 'state', 'execution', 'attempts', 'nextRetry', 'requestedAt', 'reason']));
      break;
    }
    case 'todo': {
      const verb = pos[0] ?? 'ls';
      const caller = callerSession(opt('--session'));
      if (caller?.id !== undefined && trapBySession(caller.id)) throw new Error('todos are the helm\'s alone — a trap keeps none. Report to the helm instead.');
      let groundsName = opt('--grounds');
      if (verb !== 'ls') gateHelm(caller, groundsName);
      if (groundsName === undefined && caller?.id !== undefined) groundsName = helmOf(caller.id)?.grounds;
      const cfgTodo = loadConfig();
      const grounds = resolveGrounds(cfgTodo, groundsName).name;
      const shown = displayGrounds(grounds, cfgTodo);
      try {
        if (verb === 'recheck') {
          const requested = requestHelmPass(grounds);
          console.log(toonKV({ grounds: shown, requestedAt: requested.at }));
        } else if (verb === 'add') {
          const text = pos.slice(1).join(' ');
          if (!text.trim()) throw new UsageError(`todo add requires its text\n\n${usageFor('todo')!}`);
          if (opt('--at') !== undefined && opt('--in') !== undefined) throw new UsageError(`--at and --in both set the time: give one\n\n${usageFor('todo')!}`);
          const tz = helmTimezone();
          const now = Date.now();
          const at = opt('--at');
          const inDuration = opt('--in');
          const everyText = opt('--every');
          if (everyText !== undefined && (at !== undefined || inDuration !== undefined)) throw new UsageError(`--every stands alone: a repeat sets its own times\n\n${usageFor('todo')!}`);
          const whenAny = values('--when');
          const whenAll = values('--when-all');
          if (whenAny.length > 0 && whenAll.length > 0) throw new UsageError(`--when means any and --when-all means all: use one\n\n${usageFor('todo')!}`);
          const whenValues = whenAny.length > 0 ? whenAny : whenAll;
          if (everyText !== undefined && whenValues.length > 0) throw new UsageError(`--every stands alone: a repeat can't also wait on an event\n\n${usageFor('todo')!}`);
          const every = everyText !== undefined ? parseTodoRecurrence(everyText) : undefined;
          const dueAt = every
            ? new Date(nextOccurrenceAfter(every, now, tz)).toISOString()
            : at !== undefined
              ? parseTodoTime(at, now, tz)
              : inDuration !== undefined
                ? parseTodoDuration(inDuration, now)
                : undefined;
          const prepared = whenValues.length > 0 ? prepareTodoTriggers(whenValues, whenAll.length > 0 ? 'all' : 'any', new Date(now).toISOString()) : undefined;
          const threadId = opt('--thread');
          if (threadId !== undefined) {
            const linked = readThread(threadId);
            if (!linked) throw new UsageError(`No thread ${threadId}. \`lobstah man threads\` lists them`);
            if (linked.grounds !== shown) throw new UsageError('This thread belongs to another grounds');
          }
          const t = addTodo(grounds, text, now, { dueAt, every, triggers: prepared?.triggers, ...(threadId ? { thread: threadId } : {}) });
          const watching = (prepared?.unwatched ?? []).map(watchTriggerPr);
          console.log(toonKV({
            todo: t.id,
            grounds: shown,
            text: t.text,
            ...(t.dueAt ? { due: formatTodoTime(t.dueAt, tz) } : {}),
            ...(t.every ? { every: formatTodoRecurrence(t.every) } : {}),
            ...(t.triggers ? { waiting: todoWaitingOn(t.triggers) } : {}),
            ...(t.thread ? { thread: t.thread } : {}),
            ...(prepared?.already.length ? { already: prepared.already.join(', ') } : {}),
          }));
          for (const line of watching) console.log(line);
          console.log(toonHelp([`lobstah todo done ${t.id}   (when finished)`, `lobstah todo drop ${t.id}   (when no longer needed)`]));
        } else if (verb === 'done' || verb === 'drop') {
          const id = Number(pos[1]);
          if (!Number.isInteger(id) || id < 1) throw new UsageError(`todo ${verb} requires a todo id\n\n${usageFor('todo')!}`);
          const tz = helmTimezone();
          const t = verb === 'done' ? completeTodo(grounds, id, Date.now(), tz) : closeTodo(grounds, id, 'dropped');
          console.log(toonKV({ todo: t.id, grounds: shown, state: t.state, text: t.text, ...(t.state === 'open' ? { next: formatTodoTime(t.dueAt!, tz) } : {}) }));
        } else if (verb === 'skip') {
          const id = Number(pos[1]);
          if (!Number.isInteger(id) || id < 1) throw new UsageError(`todo skip requires a todo id\n\n${usageFor('todo')!}`);
          const tz = helmTimezone();
          const t = skipTodo(grounds, id, Date.now(), tz);
          console.log(toonKV({ todo: t.id, grounds: shown, state: t.state, text: t.text, next: formatTodoTime(t.dueAt!, tz) }));
        } else if (verb === 'snooze') {
          const id = Number(pos[1]);
          if (!Number.isInteger(id) || id < 1) throw new UsageError(`todo snooze requires a todo id\n\n${usageFor('todo')!}`);
          const until = opt('--until');
          if (until === undefined) throw new UsageError(`todo snooze requires --until <time|duration>\n\n${usageFor('todo')!}`);
          const tz = helmTimezone();
          const now = Date.now();
          const t = snoozeTodo(grounds, id, parseTodoUntil(until, now, tz), now);
          console.log(toonKV({ todo: t.id, grounds: shown, due: formatTodoTime(t.dueAt!, tz), text: t.text }));
        } else if (has('--all')) {
          const all = listTodos(grounds, { all: true });
          if (has('--json')) console.log(JSON.stringify({ grounds: shown, todos: all }));
          else console.log(toonTable('todos', all.map((t) => ({ id: t.id, state: t.state, text: t.text, added: t.createdAt.slice(0, 10), updated: t.updatedAt.slice(0, 10) })), ['id', 'state', 'text', 'added', 'updated']));
        } else {
          const open = todoViews(Date.now(), grounds, { openOnly: true });
          if (has('--json')) console.log(JSON.stringify({ grounds: shown, todos: open }));
          else console.log(renderTodoList(grounds));
        }
      } catch (err) {
        if (err instanceof TodoError) throw new UsageError(err.message);
        throw err;
      }
      break;
    }
    case 'man:file': {
      const file = pos[0];
      if (!file) throw new UsageError(`man file requires a markdown file\n\n${usageFor('man:file')!}`);
      const caller = callerSession(opt('--session'));
      let groundsName = opt('--grounds');
      gateHelm(caller, groundsName);
      if (groundsName === undefined && caller?.id !== undefined) groundsName = helmOf(caller.id)?.grounds;
      const grounds = resolveGrounds(loadConfig(), groundsName).name;
      let filed: ReportMeta;
      try {
        filed = fileHelmReport(grounds, file, values('--attach'), opt('--title'), values('--attach-dir'));
      } catch (err) {
        if (err instanceof ReportError) throw new UsageError(err.message);
        throw err;
      }
      const unshown = unattachedWarning(filed);
      console.log(
        toonKV({
          key: filed.key,
          title: filed.title,
          author: filed.author,
          grounds: displayGrounds(grounds, loadConfig()),
          report: reportMarkdownPath(filed.key),
          attachments: filed.attachments.length,
          ...(unshown ? { warning: unshown } : {}),
        }),
      );
      console.log(toonHelp([`lobstah attention ack ${filed.key}   (when the human has read it)`]));
      break;
    }
    case 'man:threads':
    case 'man:thread':
    case 'man:triage':
    case 'man:discuss':
    case 'man:note':
    case 'man:say':
    case 'man:resolve': {
      const caller = callerSession(opt('--session'));
      const threadConfig = loadConfig();
      const grounds = displayGrounds(resolveGrounds(threadConfig, opt('--grounds') ?? (caller?.id ? helmOf(caller.id)?.grounds : undefined)).name, threadConfig);
      if (cmd === 'man:threads') {
        const item = pos[0] ? readThread(pos[0], grounds) : undefined;
        if (pos[0] && !item) throw new UsageError('Conversation not found');
        console.log(JSON.stringify(item ? threadView(item) : threadSummaries(grounds), null, 2));
        break;
      }
      gateHelm(caller, grounds);
      if (cmd === 'man:thread') {
        if (pos[0] !== 'new' || pos.length > 1) throw new UsageError(`man thread takes new\n\n${usageFor('man:thread')!}`);
        const detailFile = opt('--detail');
        let detail: string | undefined;
        if (detailFile !== undefined) {
          try { detail = fs.readFileSync(detailFile, 'utf8'); }
          catch { throw new UsageError(`Cannot read ${detailFile}`); }
        }
        let started: ReturnType<typeof startHelmThread>;
        try { started = startHelmThread({ grounds, title: opt('--title'), detail, links: values('--link') }); }
        catch (error) {
          if (error instanceof ThreadError || error instanceof DecisionError) throw new UsageError(error.message);
          throw error;
        }
        const url = `${glassUrl(glassPort())}/#thread/${started.id}`;
        console.log(toonKV({ id: started.id, url, title: started.title, grounds, links: values('--link').length }));
        console.log(toonHelp([
          `Point to it with [thread](${url})`,
          `lobstah man ask --thread ${started.id} --title "<question>"   (a card in this thread)`,
          `lobstah dispatch ... --thread ${started.id}   (link the work)`,
        ]));
        break;
      }
      const id = pos[0];
      if (!id) throw new UsageError('Choose a conversation or title');
      const existing = readThread(id);
      if (existing && existing.grounds !== grounds) throw new UsageError('This conversation belongs to another grounds');
      try {
        let item;
        if (cmd === 'man:discuss') item = existing ? postThread(id, { text: opt('--said'), via: 'chat' }) : startThread({ grounds, title: pos.join(' '), text: opt('--said'), via: 'chat' });
        else if (cmd === 'man:triage') item = triageThread(id, opt('--as'));
        else if (cmd === 'man:resolve') item = resolveThread(id, opt('--outcome'), opt('--note'), new Date(), opt('--superseded-by'));
        else if (cmd === 'man:say') {
          const said = pos.slice(1).join(' ');
          const files = values('--attach').map((file) => {
            try { return { name: path.basename(file), data: fs.readFileSync(file) }; }
            catch { throw new UsageError(`Cannot read ${file}`); }
          });
          if (!said && !files.length) throw new UsageError(`man say needs text or --attach\n\n${usageFor('man:say')!}`);
          item = sayThread(id, { text: said || undefined, uploads: files, maxBytes: loadConfig().limits.attachmentMaxBytes });
        } else {
          if (!has('--decided') && !has('--open') && !opt('--link')) throw new ThreadError('Choose notes or a link to record');
          item = noteThread(id, { ...(has('--decided') ? { decided: values('--decided') } : {}), ...(has('--open') ? { open: values('--open') } : {}), link: opt('--link'), text: pos.slice(1).join(' ') || undefined });
        }
        console.log(JSON.stringify(threadView(item), null, 2));
      } catch (error) { if (error instanceof ThreadError || error instanceof DecisionError) throw new UsageError(error.message); throw error; }
      break;
    }
    case 'man:ask': {
      const show = opt('--show');
      if (show !== undefined) {
        try { console.log(checklistSummary(show)); }
        catch (error) { throw new UsageError(error instanceof Error ? error.message : 'Could not read checklist.'); }
        break;
      }
      const caller = callerSession(opt('--session'));
      let groundsName = opt('--grounds');
      gateHelm(caller, groundsName);
      const withdraw = opt('--withdraw');
      if (withdraw !== undefined) {
        if (pos.length > 0 || opt('--title') !== undefined) throw new UsageError(`--withdraw takes only a decision key\n\n${usageFor('man:ask')!}`);
        try {
          if (decisionHandoff(withdraw)?.state === 'answered') {
            const ack = ackDecision(withdraw, { note: 'Withdrawn', by: 'withdraw' });
            console.log(toonKV({ key: withdraw, withdrawn: true, acked: ack.ackedAt }));
            break;
          }
          const gone = withdrawDecision(withdraw);
          console.log(toonKV({ key: gone.key, withdrawn: true, title: gone.title }));
        } catch (err) {
          if (err instanceof DecisionError) throw new UsageError(err.message);
          throw err;
        }
        break;
      }
      const title = opt('--title');
      if (title === undefined) throw new UsageError(`man ask requires --title "<question>"\n\n${usageFor('man:ask')!}`);
      if (pos.length > 1) throw new UsageError(`man ask takes at most one dispatch id\n\n${usageFor('man:ask')!}`);
      const dispatch = pos[0];
      const runScript = opt('--run');
      const runFlags = ['--input', '--cwd', '--timeout', '--output', '--interactive'].filter((f) => (f === '--input' ? values(f).length > 0 : f === '--interactive' ? has(f) : opt(f) !== undefined));
      if (runScript === undefined && runFlags.length) throw new UsageError(`${runFlags.join(', ')} ${runFlags.length === 1 ? 'goes' : 'go'} with --run\n\n${usageFor('man:ask')!}`);
      if (runScript !== undefined && values('--option').length) throw new UsageError('a run card offers Run and Decline: --option does not go with --run');
      let run: { card: RunCard; script: Buffer } | undefined;
      if (runScript !== undefined) {
        try {
          const prepared = prepareRunCard({ scriptFile: runScript, inputs: values('--input'), cwd: opt('--cwd'), timeout: opt('--timeout'), output: opt('--output'), interactive: has('--interactive') });
          const proposal = dispatch !== undefined ? findRunProposal(dispatch, prepared.card.scriptSha256) : undefined;
          run = proposal?.trap ? { ...prepared, card: { ...prepared.card, proposedBy: proposal.trap } } : prepared;
        } catch (err) {
          if (err instanceof RunCardError) throw new UsageError(err.message);
          throw err;
        }
      }
      const lane = dispatch !== undefined ? findLane(dispatch) : undefined;
      const repo = dispatch !== undefined ? repoOf(dispatch, lane!) : undefined;
      if (groundsName === undefined && caller?.id !== undefined) groundsName = helmOf(caller.id)?.grounds;
      const grounds = groundsName !== undefined ? resolveGrounds(loadConfig(), groundsName).name : undefined;
      const earlierCard = reusedTitleCard({ title, grounds });
      let asked: ReturnType<typeof askDecision>;
      try {
        asked = askDecision({
          title,
          detailFile: opt('--detail'),
          references: decisionReferences(args),
          reviewTools: configuredReviewTools(loadConfig()),
          thread: opt('--thread'),
          options: run ? [RUN_DECLINE_OPTION] : values('--option'),
          attach: values('--attach'),
          ...(run ? { run } : {}),
          ...(dispatch !== undefined ? { dispatch, lane } : {}),
          ...(repo ? { repo } : {}),
          ...(grounds ? { grounds } : {}),
          askedBy: 'helm',
          ...(opt('--replace') !== undefined ? { replace: opt('--replace') } : {}),
          maxBytes: loadConfig().limits.attachmentMaxBytes,
        });
      } catch (err) {
        if (err instanceof DecisionError) throw new UsageError(err.message);
        throw err;
      }
      const { meta, replaced } = asked;
      const repeatedCard = earlierCard ?? reusedTitleCard(meta);
      const url = `${glassUrl(glassPort())}/${decisionHash(meta.key)}`;
      const unshown = unattachedDecisionWarning(meta);
      console.log(
        toonKV({
          key: meta.key,
          url,
          title: meta.title,
          ...(meta.dispatch ? { dispatch: meta.dispatch } : {}),
          options: meta.options.join(' | '),
          ...(meta.run ? { run: `sha256 ${meta.run.scriptSha256} · ${meta.run.inputs.length} input(s) · cwd ${meta.run.cwd} · timeout ${meta.run.timeoutSecs}s · output ${meta.run.output}${meta.run.interactive ? ' · interactive' : ''}${meta.run.proposedBy ? ` · proposed by ${meta.run.proposedBy}` : ''}` } : {}),
          attachments: meta.attachments.length,
          stored: decisionDir(meta.key)!,
          ...(replaced.length ? { replaced: replaced.join(', ') } : {}),
          ...(unshown ? { warning: unshown } : {}),
        }),
      );
      if (repeatedCard) console.log(`note: this title repeats ${repeatedCard.key}; ${decisionThreadNext(repeatedCard.key, meta.thread)}.`);
      console.log(
        toonHelp([
          `Point to it with [card](${url}); the answer wakes man wait as a decision-answer event`,
          `lobstah man ask --withdraw ${meta.key}   (when it no longer needs the human)`,
        ]),
      );
      break;
    }
    case 'man:ack': {
      const key = pos[0];
      if (!key || !key.startsWith('decision:') || pos.length > 2) throw new UsageError(`man ack requires one decision key and an optional note\n\n${usageFor('man:ack')!}`);
      gateHelm(callerSession(opt('--session')), opt('--grounds'));
      let acked: HelmCardAck;
      try {
        acked = ackHelmCard(key, pos[1]);
      } catch (err) {
        if (err instanceof DecisionError) throw new UsageError(err.message);
        throw err;
      }
      const { ack } = acked;
      console.log(toonKV({
        key,
        acked: true,
        at: ack.ackedAt,
        ...(ack.note ? { note: ack.note } : {}),
        ...(acked.postedToThread ? { thread: acked.postedToThread } : {}),
        ...(acked.threadRefusal ? { warning: acked.threadRefusal } : {}),
      }));
      break;
    }
    case 'man:answer': {
      const key = pos[0];
      if (!key || pos.length > 1) throw new UsageError(`man answer requires one decision key\n\n${usageFor('man:answer')!}`);
      let result: ReturnType<typeof answerKey>;
      try {
        result = answerKey(key, { option: opt('--option'), text: opt('--text'), attach: values('--attach'), by: 'cli' });
      } catch (err) {
        if (err instanceof DecisionError) throw new UsageError(err.message);
        throw err;
      }
      const { decision, answer } = result;
      console.log(
        toonKV({
          key: decision.key,
          answered: true,
          request: answer.request,
          ...(decision.dispatch ? { dispatch: decision.dispatch } : {}),
          option: answer.option ?? '',
          text: answer.text ?? '',
          attachments: answer.attachments.map((a) => a.path).join(', '),
        }),
      );
      console.log(toonHelp(["the helm's man wait receives it as a decision-answer event"]));
      break;
    }
    case 'attention': {
      const sub = pos[0];
      const report = buildTendReport();
      const walking = walkingAttention(report, Date.now(), { boats: true });
      pruneStaleAcks(report.attention);
      if (sub === 'ack' || sub === 'unack') {
        const key = pos[1];
        if (!key) throw new UsageError(`attention ${sub} requires an item key\n\n${usageFor('attention')!}`);
        if (sub === 'unack') {
          if (!removeAck(key)) throw new UsageError(`no ack for "${key}" — \`lobstah attention\` lists items and their ack state`);
          console.log(toonKV({ key, acked: false }));
          break;
        }
        if (key.startsWith('review:')) {
          if (!acknowledgeReview(key)) throw new UsageError('no such review');
          console.log(toonKV({ key, acked: true })); break;
        }
        const filed = key.startsWith('report:') ? readReport(key) : undefined;
        const item = report.attention.find((a) => a.key === key) ?? (filed && { kind: 'report', stateHash: filed.stateHash });
        if (!item) throw new UsageError(`no standing attention item "${key}" — \`lobstah attention\` lists the keys`);
        const ack = { key, kind: item.kind, stateHash: item.stateHash, at: new Date().toISOString(), by: opt('--by') ?? 'terminal' };
        writeAck(ack);
        console.log(toonKV({ key, kind: item.kind, acked: true, by: ack.by, stateHash: ack.stateHash }));
        break;
      }
      if (has('--json')) {
        console.log(JSON.stringify({ attention: walking }));
        break;
      }
      console.log(
        toonTable(
          'attention',
          report.attention.map((a) => ({
            key: a.key,
            kind: attentionKindLabel(a),
            acked: a.acked ? `${a.acked.by} ${Math.round((Date.now() - Date.parse(a.acked.at)) / 60_000)}m ago` : '',
            held: a.held ? 'yes' : '',
            note: a.note ?? '',
          })),
          ['key', 'kind', 'acked', 'held', 'note'],
        ),
      );
      break;
    }
    case 'man:tend': {
      const report = buildTendReport();
      pruneStaleAcks(report.attention);
      console.log(has('--json') ? JSON.stringify(report, null, 2) : renderTend(report));
      break;
    }
    case 'man:throw': {
      const dry = has('--dry-run') || has('--plan');
      const cfgThrow = loadConfig();
      const callerThrow = callerSession(opt('--session'));
      const timeout = opt('--timeout');
      const timeoutSecs = timeout === undefined ? undefined : Number(timeout);
      if (timeoutSecs !== undefined && !(timeoutSecs > 0)) throw new UsageError('--timeout takes a number of seconds');
      const throwGrounds = (() => {
        const name = opt('--grounds') ?? (callerThrow?.id !== undefined ? helmOf(callerThrow.id)?.grounds : undefined);
        return name !== undefined ? resolveGrounds(cfgThrow, name) : undefined;
      })();
      const json = has('--json');
      const reason = opt('--reason')?.trim();
      if (has('--reason') && !reason) throw new UsageError('--reason must explain why a new trap is needed');
      const bypass = has('--bypass');
      if (bypass && !dry) {
        const { personOnly, BYPASS_WARNING } = await import('./grants-cli.js');
        try {
          personOnly('lobstah man throw --bypass');
        } catch (err) {
          throw new UsageError(err instanceof Error ? err.message : String(err));
        }
        console.log(`warning: ${BYPASS_WARNING}`);
      }
      const base = { cfg: cfgThrow, by: callerThrow?.id, timeoutSecs, reason, harness: opt('--harness'), ...(bypass ? { bypass } : {}), ...(has('--remote-control') ? { remoteControl: true } : {}) };
      const configuredThrowName = pos.length === 1 ? (pos[0]!.startsWith('trap:') ? pos[0]!.slice(5) : rosterByAddress(pos[0]!)?.configured?.profile) : undefined;
      if (configuredThrowName) {
        const name = configuredThrowName, profile = cfgThrow.traps?.[name];
        if (!profile) throw new UsageError(`unknown configured trap trap:${name}`);
        if (!callerThrow || helmOf(callerThrow.id)?.grounds !== profile.grounds) throw new UsageError('only the configured profile grounds helm may throw it');
        gateHelm(callerThrow, profile.grounds);
        if (dry) { console.log(toonKV({ profile: name, surface: profile.surface, state: profile.surface === 'claude-desktop' ? 'needs-app-start' : 'terminal', plan: 'dry run' })); break; }
        const { throwConfiguredTrap, configuredSignOnCommand } = await import('./configured-throw.js');
        const result = await throwConfiguredTrap(cfgThrow, name, callerThrow.id, { timeoutSecs, command: configuredSignOnCommand() });
        console.log(JSON.stringify(result, null, 2));
        if (result.state === 'needs-app-start') {
          const url = `${glassUrl(glassPort())}/${decisionHash(result.card.key)}`;
          console.log(toonHelp([`Point to it with [card](${url}); open the prefilled Code link on the Mac, then send the sign-on instruction`]));
        }
        break;
      }
      if (has('--new')) {
        if (pos.length > 0 || has('--all')) throw new UsageError(`--new starts fresh traps: no names, no --all\n\n${usageFor('man:throw')!}`);
        const requestId = opt('--request');
        const request = requestId !== undefined ? readRequest(requestId) : undefined;
        if (requestId !== undefined && (!request || request.kind !== 'trap-request')) throw new Error(`no trap request ${requestId}`);
        if (request?.closedAt) throw new Error(`trap request ${requestId} is already closed: ${request.outcome ?? 'no outcome recorded'}`);
        const asked = request?.payload as { repo?: string; harness?: string } | undefined;
        for (const [flag, value] of [['--repo', asked?.repo], ['--harness', asked?.harness]] as const) {
          if (value !== undefined && opt(flag) !== undefined && opt(flag) !== value) {
            throw new UsageError(`${flag} ${opt(flag)} contradicts trap request ${requestId} (${flag} ${value}): drop ${flag}`);
          }
        }
        const scope = throwGrounds?.repos ?? Object.keys(cfgThrow.repos);
        const repoKey = opt('--repo') ?? asked?.repo ?? (scope.length === 1 ? scope[0] : undefined);
        if (!repoKey) throw new UsageError(`--new needs --repo <key> (${scope.join(', ') || 'no repos configured'})\n\n${usageFor('man:throw')!}`);
        if (!cfgThrow.repos[repoKey]) throw new Error(`no repo "${repoKey}" is configured (configured: ${Object.keys(cfgThrow.repos).join(', ') || 'none'})`);
        const harness = opt('--harness') ?? asked?.harness;
        if (harness !== undefined && harness !== 'claude' && harness !== 'codex') throw new UsageError('--harness takes claude or codex');
        const count = Number(opt('--count') ?? '1');
        if (!Number.isInteger(count) || count < 1) throw new UsageError('--count takes a whole number, 1 or more');
        const existing = reusableTraps(cfgThrow, repoKey);
        if (existing.length) {
          if (json) console.error(JSON.stringify({ existing }));
          else console.log(toonTable('existing-traps', existing, ['name', 'trap', 'state', 'harness', 'why']));
        }
        guardNewTraps(cfgThrow, repoKey, count, reason);
        if (dry) {
          const profile = freshProfile(cfgThrow, repoKey, harness);
          const remote = has('--remote-control') || onCodexServer({ cfg: cfgThrow }, profile.harness);
          const command = harnessCommand({ ...profile, cwd: cfgThrow.repos[repoKey]!.path, ticket: '<ticket>', ...(bypass ? { bypass } : {}), ...(remote ? { remoteControl: '<name>' } : {}) });
          console.log(toonKV({ plan: 'dry run — launches nothing', new: `${count} fresh ${repoKey} trap(s)`, reason }));
          console.log(
            toonTable(
              'throw',
              Array.from({ length: count }, () => ({
                trap: '(new name)',
                repo: repoKey,
                action: 'new',
                harness: profile.harness,
                model: profile.model ?? '',
                config: Object.entries(profile.config ?? {}).map(([k, v]) => `${k}=${v}`).join(' '),
                mode: command.mode,
                terminal: terminalAppName(cfgThrow.soak.terminal ?? 'terminal'),
                command: launchShellText(command),
              })),
              ['trap', 'repo', 'action', 'harness', 'model', 'config', 'mode', 'terminal', 'command'],
            ),
          );
          break;
        }
        gateHelm(callerThrow);
        const results = await throwBatch({ ...base, repo: repoKey, count, ...(harness ? { harness } : {}) });
        if (request) closeRequest(request.id, `thrown: ${results.map((r) => `${r.trap} ${r.result}`).join(', ')}`);
        console.log(json ? JSON.stringify({ results }, null, 2) : batchText(results));
        if (results.some((r) => r.result === 'failed')) process.exitCode = 1;
        break;
      }
      if (has('--remote-control') && (has('--all') || opt('--repo') !== undefined)) {
        throw new UsageError(`--remote-control connects one chosen trap: name it, or use --new\n\n${usageFor('man:throw')!}`);
      }
      if (!dry && (has('--all') || opt('--repo') !== undefined)) {
        if (pos.length > 0) throw new UsageError(`name traps, or select with --all / --repo, not both\n\n${usageFor('man:throw')!}`);
        const repoSel = opt('--repo');
        if (repoSel !== undefined && !cfgThrow.repos[repoSel]) throw new Error(`no repo "${repoSel}" is configured (configured: ${Object.keys(cfgThrow.repos).join(', ') || 'none'})`);
        gateHelm(callerThrow);
        const rows = planThrow(cfgThrow, { all: has('--all'), ...(repoSel !== undefined ? { repo: repoSel } : {}) }, { repos: throwGrounds?.repos, harness: opt('--harness') });
        const results = await throwBatch({ ...base, rows });
        console.log(json ? JSON.stringify({ results }, null, 2) : batchText(results));
        if (results.some((r) => r.result === 'failed')) process.exitCode = 1;
        break;
      }
      if (!dry) {
        if (pos.length !== 1) throw new UsageError(`man throw launches one named trap, or --all / --repo / --new for a batch\n\n${usageFor('man:throw')!}`);
        gateHelm(callerThrow);
        let result: Awaited<ReturnType<typeof throwTrap>>;
        try {
          result = await throwTrap({
            ...base,
            address: pos[0]!,
            stopStale: has('--stop-stale'),
            onLaunch: (launched) => {
              if (!json) console.log(launchedText(launched, timeoutSecs));
            },
          });
        } catch (err) {
          if (err instanceof TrapStartingError) throw new Error(`refused: ${err.message} — one launch per trap`);
          throw err;
        }
        if (json) {
          console.log(JSON.stringify({ ...result, registration: undefined, session: result.registration.sessionId }, null, 2));
          break;
        }
        console.log(backText(result));
        break;
      }
      const all = has('--all');
      const repo = opt('--repo');
      if (pos.length === 0 && !all && repo === undefined) {
        throw new UsageError(`man throw --dry-run needs trap names, --all, --repo <key>, or --new\n\n${usageFor('man:throw')!}`);
      }
      if (pos.length > 0 && (all || repo !== undefined)) {
        throw new UsageError(`name traps, or select with --all / --repo, not both\n\n${usageFor('man:throw')!}`);
      }
      const cfg = loadConfig();
      if (repo !== undefined && !cfg.repos[repo]) {
        throw new Error(`no repo "${repo}" is configured (configured: ${Object.keys(cfg.repos).join(', ') || 'none'})`);
      }
      const caller = callerSession(opt('--session'));
      const groundsName = opt('--grounds') ?? (caller?.id !== undefined ? helmOf(caller.id)?.grounds : undefined);
      const grounds = groundsName !== undefined ? resolveGrounds(cfg, groundsName) : undefined;
      const rows = planThrow(cfg, { names: pos, all, repo }, { repos: grounds?.repos, harness: opt('--harness') });
      const capacity = repoTrapRows(cfg, [...new Set(rows.flatMap((r) => (r.repo && cfg.repos[r.repo] ? [r.repo] : [])))].sort());
      if (has('--json')) {
        console.log(JSON.stringify({ plan: 'dry-run', grounds: grounds ? displayGrounds(grounds.name, cfg) : 'all', traps: rows, capacity }, null, 2));
        break;
      }
      const count = (action: string) => rows.filter((r) => r.action === action).length;
      console.log(
        toonKV({
          plan: 'dry run — launches nothing',
          grounds: grounds ? `${displayGrounds(grounds.name, cfg)} (${grounds.repos.join(', ') || 'no repos'})` : 'all repos',
          resume: count('resume'),
          cold: count('cold'),
          skip: count('skip'),
          unresolved: count('unresolved'),
        }),
      );
      if (capacity.length) console.log(toonTable('repo-traps', capacity, ['repo', 'traps']));
      console.log(
        toonTable(
          'throw',
          rows.map((r) => ({
            trap: trapLabel({ trapId: r.trapId, name: r.name }),
            repo: r.repo ?? '',
            action: r.action,
            harness: r.harness ? `${r.harness} (${r.harnessFrom})` : '',
            model: r.model ?? '',
            config: Object.entries(r.config ?? {}).map(([k, v]) => `${k}=${v}`).join(' '),
            mode: startMode(r.config, bypass),
            terminal: throwTerminalText(r) ?? '',
            checkout: r.checkout ?? '',
            revision: r.revision ? `${r.revision.slice(0, 12)}${r.branch ? ` (${r.branch})` : ''}` : '',
            held: r.held ?? '',
            why: r.why,
          })),
          ['trap', 'repo', 'action', 'harness', 'model', 'config', 'mode', 'terminal', 'checkout', 'revision', 'held', 'why'],
        ),
      );
      console.log(
        toonHelp([
          'lobstah man roster   (every trap the roster keeps, with its saved profile)',
          'lobstah man roster set <trap> --harness|--model|--terminal|--config <value>   (save how a throw starts it)',
        ]),
      );
      break;
    }
    case 'man:roster': {
      if (pos[0] === 'forget') {
        const address = pos[1];
        if (!address || pos.length !== 2) throw new UsageError(`man roster forget needs one trap name\n\n${usageFor('man:roster')!}`);
        gateHelm(callerSession(opt('--session')));
        let gone: Awaited<ReturnType<typeof forgetTrap>>;
        try {
          gone = await forgetTrap(address, loadConfig(), { force: has('--force') });
        } catch (err) {
          if (err instanceof ForgetRefusedError) {
            console.log(err.message);
            process.exitCode = 1;
            break;
          }
          throw err;
        }
        console.log(
          toonKV({
            forgotten: gone.trap,
            worktree: gone.worktree,
            ...(gone.worktreeNote ? { worktreeNote: gone.worktreeNote } : {}),
            ref: gone.ref,
            ...(gone.branchDeleted ? { branchDeleted: gone.branchDeleted.join(', ') } : {}),
            ...(gone.branchKept ? { branchKept: gone.branchKept.join('; ') } : {}),
            ...(gone.dropped.length ? { dropped: `${gone.dropped.length} commit(s) on no remote (--force)` } : {}),
            ...(gone.bounced ? { bounced: `${gone.bounced} unread message(s) returned to the helm` } : {}),
            note: 'the roster record and the name are gone; a throw can no longer bring it back',
          }),
        );
        break;
      }
      if (pos[0] === 'set') {
        const address = pos[1];
        if (!address) throw new UsageError(`man roster set needs a trap name\n\n${usageFor('man:roster')!}`);
        gateHelm(callerSession(opt('--session')));
        const entry = rosterByAddress(address);
        if (!entry) throw new Error(`no roster record for ${address} — a trap joins the roster when it signs on`);
        const clear = (v: string | undefined) => (v === undefined ? undefined : v === 'default' ? null : v);
        const harness = clear(opt('--harness'));
        if (harness && harness !== 'claude' && harness !== 'codex') throw new UsageError('--harness takes claude, codex, or default');
        const terminal = clear(opt('--terminal'));
        if (terminal && !isTerminalApp(terminal)) throw new UsageError('--terminal takes terminal, iterm, tmux, or default');
        let config: Record<string, string | null>;
        const { rosterConfigPatch, BYPASS_WARNING } = await import('./grants-cli.js');
        try {
          const parsed = rosterConfigPatch(values('--config'));
          config = parsed.config;
          if (parsed.bypass) console.log(`warning: ${BYPASS_WARNING}`);
        } catch (err) {
          throw new UsageError(err instanceof Error ? err.message : String(err));
        }
        const patch = { harness, model: clear(opt('--model')), terminal: terminal as 'terminal' | 'iterm' | null | undefined, ...(Object.keys(config).length ? { config } : {}) };
        if (Object.values(patch).every((v) => v === undefined)) {
          throw new UsageError(`man roster set needs --harness, --model, --terminal, or --config\n\n${usageFor('man:roster')!}`);
        }
        const next = setRosterProfile(entry.trapId, patch)!;
        console.log(toonKV({ trap: trapLabel(next), profile: profileText(next.profile) || '(none: a throw uses what the trap last signed on with)' }));
        console.log(toonHelp([`lobstah man throw --plan ${next.name}   (see how a throw would start it)`]));
        break;
      }
      const repo = opt('--repo');
      const entries = listRoster().filter((e) => repo === undefined || e.repo === repo);
      if (repo === undefined) console.log(toonTable('configured-traps', configuredTrapViews(loadConfig()).map((profile) => ({ ...profile })), ['profile', 'grounds', 'surface', 'harness', 'capacity', 'state', 'cwd']));
      console.log(
        toonTable(
          'roster',
          entries.map((e) => {
            const live = readTrap(e.trapId);
            return {
              trap: trapLabel(e),
              repo: e.repo ?? 'none',
              configured: e.configured ? `trap:${e.configured.profile} (${e.configured.grounds}, ${e.configured.surface})` : '',
              cwd: e.configured ? e.worktree : '',
              state: live ? trapAvailability(live).text : e.state,
              harness: e.harness,
              model: e.model ?? '',
              mode: nextStartMode(loadConfig(), e),
              session: e.sessionId.slice(0, 8),
              revision: e.configured ? '' : e.head ? `${e.head.slice(0, 12)}${e.branch ? ` (${e.branch})` : ''}` : '',
              left: e.leftAt ? `${e.leftAt} (${e.leftReason ?? ''})` : '',
              profile: profileText(e.profile),
              creationReason: e.creationReason ?? '',
            };
          }),
          ['trap', 'repo', 'configured', 'cwd', 'state', 'harness', 'model', 'mode', 'session', 'revision', 'left', 'profile', 'creationReason'],
        ),
      );
      console.log(toonHelp(['lobstah man throw --plan --all   (what a throw would do for every eligible trap)']));
      break;
    }
    case 'man:report': {
      const cfgReport = loadConfig();
      const caller = callerSession(opt('--session'));
      const sid = caller?.id;
      let groundsName = opt('--grounds');
      gateHelm(caller, groundsName);
      if (groundsName === undefined && sid !== undefined) groundsName = helmOf(sid)?.grounds;
      const grounds = groundsName !== undefined ? resolveGrounds(cfgReport, groundsName) : undefined;
      noticeStaleThreads(grounds ? displayGrounds(grounds.name, cfgReport) : undefined);
      const noticeFilter = grounds ? noticeFilterForGrounds(grounds.name, cfgReport) : undefined;
      const staleNotices = unseenNotices(!has('--peek'), (notice) => notice.kind === 'thread-stale' && (!noticeFilter || noticeFilter(notice)), noticeWakes(sid ? helmOf(sid) : undefined));
      const cursor = storageGrounds(opt('--cursor') ?? grounds?.name ?? 'fleet', cfgReport);
      const digest = buildDigest({ cursor, grounds: grounds?.name, repos: grounds ? new Set(grounds.repos) : undefined });
      const todos = todoViews(Date.now(), grounds?.name);
      const openCards = openCardRows(cfgReport).filter((card) => !grounds || card.grounds === displayGrounds(grounds.name, cfgReport));
      if (has('--json')) console.log(JSON.stringify({ ...digest, todos, ...(openCards.length ? { openCards } : {}), ...(staleNotices.length ? { staleThreads: staleNotices.map(staleThreadNoticeFields) } : {}) }, null, 2));
      else if (digest.changed) console.log(renderDigest(digest));
      else console.log(toonKV({ digest: 'no change', since: digest.since, fleet: digest.verdict }));
      if (!has('--json') && todos.length > 0) console.log(todoTable(todos, grounds === undefined && new Set(todos.map((t) => t.grounds)).size > 1));
      if (!has('--json')) {
        const open = renderOpenCards(openCards);
        if (open) console.log(open);
        for (const notice of staleNotices) console.log(toonKV(staleThreadNoticeFields(notice)));
        const cards = answeredCardRows(cfgReport).filter((card) => !grounds || card.grounds === undefined || card.grounds === displayGrounds(grounds.name, cfgReport));
        const answered = renderAnsweredCards(cards);
        if (answered) console.log(answered);
      }
      if (digest.changed && !has('--peek')) advanceCursor(cursor, digest.now);
      break;
    }
    case 'man:chat': {
      const chat = pos[0];
      if (pos.length !== 1 || (chat !== 'brief' && chat !== 'full')) throw new UsageError('usage: lobstah man chat brief|full [--grounds <name>]');
      const cfg = loadConfig();
      const caller = callerSession(opt('--session'));
      if (caller && trapBySession(caller.id)) throw new Error('a trap cannot change helm chat');
      const grounds = resolveGrounds(cfg, opt('--grounds') ?? (caller ? helmOf(caller.id)?.grounds : undefined));
      if (caller) gateHelm(caller, grounds.name);
      const seat = setHelmChat(grounds.name, chat);
      console.log(toonKV({ grounds: displayGrounds(seat.grounds, cfg), chat, note: "takes effect on the helm's next turn" }));
      break;
    }
    case 'man:helm': {
      const sessionId = callerSession(opt('--session'), true)?.id;
      if (!sessionId) {
        throw new Error(
          'helm requires --session <id> — the harness session id, announced at session start ' +
            'by the lobstah plugin (`lobstah man brief`); Claude Code exports it as $CLAUDE_CODE_SESSION_ID',
        );
      }
      const cfg = loadConfig();
      const errs = groundsErrors(cfg);
      if (errs.length > 0) throw new Error(`fix [grounds.*] in ${configPath()} first:\n${errs.map((e) => `- ${e}`).join('\n')}`);
      const grounds = resolveGrounds(cfg, opt('--grounds'));
      const { harness } = detectHarness({ flag: opt('--harness'), sessionId });
      const identity = { harness, cwd: process.cwd(), host: os.hostname(), label: opt('--label'), window: captureWindow() };
      const ttlMs = cfg.helm.ttlSecs * 1000;
      const heldHere = !has('--take') && liveHelms(ttlMs).some((h) => h.grounds === grounds.name && h.sessionId !== sessionId);
      const { takeMirrorSeat } = await import('./wharf-mirror.js');
      const wharfSeat = heldHere ? undefined : await takeMirrorSeat(cfg, sessionId, displayGrounds(grounds.name, cfg), has('--take'));
      const res = takeHelm({ sessionId, grounds, ttlMs, take: has('--take'), identity });
      if ('held' in res) {
        const ageSecs = Math.max(0, Math.round((Date.now() - (Date.parse(res.held.heartbeatAt) || 0)) / 1000));
        throw new Error(
          `the helm for grounds "${displayGrounds(grounds.name, cfg)}" is held by ${helmLabel(res.held)} (session ${res.held.sessionId.slice(0, 8)}, ` +
            `heartbeat ${ageSecs}s ago). Relieve them deliberately with \`lobstah man helm --take\`, or leave it.`,
        );
      }
      deliverHelmPass(grounds.name, cfg, (details) => console.log(details));
      console.log(charter(grounds));
      console.log('');
      console.log(
        toonKV({
          helm: displayGrounds(grounds.name, cfg),
          man: helmLabel(res.ok),
          worker: workerLabel(res.ok),
          chat: helmChat(res.ok, cfg),
          session: sessionId,
          ...(res.ok.tookFrom
            ? { took: `from session ${res.ok.tookFrom.sessionId.slice(0, 8)} — they stand down at their next turn` }
            : {}),
          ...(res.ok.wakesFrom ? { wakesFrom: `${res.ok.wakesFrom} (older notices are not wakes; \`lobstah man tend\` lists them)` } : {}),
          ...(wharfSeat ? { slack: wharfSeat === 'taken' ? 'Slack DMs come to this helm' : 'Slack DMs come to this helm once the wharf answers' } : {}),
          note:
            res.ok.harness === 'claude'
              ? `arm \`lobstah man wait --session ${sessionId} --timeout 900\` as a background task`
              : 'Stop hook waits at turn end',
        }),
      );
      console.log(toonHelp([`lobstah man relieve --session ${sessionId}   (step down)`]));
      break;
    }
    case 'man:tidy-panes': {
      const apply = has('--apply');
      if (apply) gateHelm(callerSession(opt('--session')));
      const { tidyPanes } = await import('./tidy-panes.js');
      const { plan, done } = await tidyPanes(apply);
      if (plan.length === 0) {
        console.log(toonKV({ panes: 'nothing to tidy on lobstah\'s tmux server' }));
        break;
      }
      console.log(toonTable('tidy', plan.map((p) => ({ pane: p.pane, title: p.title, action: p.action === 'stop' ? `stop Codex ${p.codexPid}, close` : p.action, why: p.why })), ['pane', 'title', 'action', 'why']));
      if (apply) for (const line of done) console.log(line);
      else console.log(toonHelp(['lobstah man tidy-panes --apply   (stop those Codex processes and close the panes)']));
      break;
    }
    case 'man:relieve': {
      const sessionId = callerSession(opt('--session'), true)?.id;
      if (!sessionId) throw new Error('relieve requires --session <id> (or hook input on stdin, or $CLAUDE_CODE_SESSION_ID)');
      const relieved = relieveHelm(sessionId);
      console.log(toonKV({ relieved: sessionId, grounds: relieved.length > 0 ? relieved.map((g) => displayGrounds(g, loadConfig())).join(', ') : '(none held)' }));
      break;
    }
    case 'cancel': {
      const id = pos[0];
      if (!id) throw new Error('cancel requires a dispatch id');
      {
        gateHelm(callerSession(opt('--session')));
      }
      const lane = findLane(id);
      const repairHeld = () => {
        const keys = holdCancelledRepair(id);
        return keys.length > 0 ? { repairHeld: `${keys.join(', ')} (lobstah watch release <key> frees it)` } : {};
      };
      if (fs.existsSync(path.join(laneDirs(lane).active, id))) {
        const finalized = requestCancel(id, lane);
        console.log(toonKV({ id, cancel: finalized ? 'finalized' : 'requested', note: finalized ? 'cancelled; worktree kept' : 'the claimant (daemon or trap) winds it down at its next check', ...repairHeld() }));
        break;
      }
      if (cancelQueued(id, lane)) {
        console.log(toonKV({ id, cancel: 'finalized', note: 'cancelled before claim — recorded as failed in done/', ...repairHeld() }));
        break;
      }
      if (fs.existsSync(path.join(laneDirs(lane).active, id))) {
        const finalized = requestCancel(id, lane);
        console.log(toonKV({ id, cancel: finalized ? 'finalized' : 'requested', note: finalized ? 'cancelled; worktree kept' : 'claimed while cancelling — the claimant winds it down', ...repairHeld() }));
        break;
      }
      throw new Error(`${id} is neither queued nor active — already finished (\`lobstah catch ${id}\`)`);
    }
    case 'man:wait': {
      if (has('--peek') && opt('--timeout') !== undefined) {
        throw new UsageError(`--peek never blocks — drop --timeout\n\n${usageFor('man:wait')!}`);
      }
      const caller = callerSession(opt('--session'));
      const sid = caller?.id;
      const baseline = !has('--peek') ? captureWaitBaseline() : {};
      const waiter = !has('--peek') && sid ? armWatcher(sid, 'man') : undefined;
      const cfgWait = loadConfig();
      let groundsName = opt('--grounds');
      gateHelm(caller, groundsName);
      const callerHelm = sid !== undefined ? helmOf(sid) : undefined;
      const chatAtWait = helmChat(callerHelm, cfgWait);
      const currentChat = () => helmChat(sid ? helmOf(sid) : undefined, loadConfig());
      if (callerHelm) {
        heartbeatHelm(callerHelm.sessionId);
        groundsName ??= callerHelm.grounds;
      }
      try {
        const idle = new IdleWait(sid, cfgWait.wait, opt('--timeout'));
        const chatChange = callerHelm ? consumeHelmChatChange(callerHelm.grounds) : undefined;
        if (chatChange) {
          console.log(toonKV({ event: 'helm-chat', chat: chatChange }));
          console.log(`next: use the current chat mode, then re-arm a background \`${manWaitCommand(sid)}\`.`);
          break;
        }
        const emit = (evs: ReturnType<typeof attentionNow>) => {
          for (const e of evs) {
            console.log(toonKV({ id: e.id, lane: e.lane, verb: e.entry.verb, waitingOn: e.entry.waitingOn, link: e.entry.link, note: e.entry.note, at: e.entry.at }));
          }
          const ev = evs[0]!;
          console.log(
            `next: run \`lobstah status ${ev.id}\` for full state` +
              (ev.entry.verb === 'needs-decision' || ev.entry.verb === 'blocked'
                ? `, then send an answer with \`lobstah send ${ev.id} "<answer>"\` when you can decide, or frame it with \`lobstah man ask ${ev.id}\` when it needs the human`
                : ev.entry.verb === 'paused'
                  ? `, read the pause and decide if the human needs to act; put that choice on a card with \`lobstah man ask ${ev.id}\``
                  : `, collect the evidence, then \`lobstah send ${ev.id} "<instruction>"\` to wake a follow-up if needed`) +
              `, then re-arm a background \`lobstah man wait${sid ? ` --session ${sid}` : ''}\`.`,
          );
        };
        const remindMs = (loadConfig().remindSecs ?? 900) * 1000;
        const consume = !has('--peek');
        const requestedPass = (): boolean => {
          if (!callerHelm || !readHelmPassRequest(callerHelm.grounds)) return false;
          if (consume) {
            if (!deliverHelmPass(callerHelm.grounds, cfgWait, (details) => console.log(details))) return false;
            idle.woke();
          } else {
            const details = helmPassNotice(callerHelm.grounds, cfgWait);
            if (details) console.log(details);
          }
          return true;
        };
        if (requestedPass()) break;
        const delivered = (keys: string[], ...times: string[]) => {
          if (consume) idle.woke(keys);
          if (!consume || !callerHelm) return;
          const through = Math.max(0, ...times.map((at) => Date.parse(at) || 0));
          if (through > (Date.parse(readCursor(callerHelm.grounds) ?? '') || 0))
            advanceCursor(callerHelm.grounds, new Date(through).toISOString());
        };
        const groundsScope = groundsName !== undefined ? resolveGrounds(cfgWait, groundsName) : undefined;
        const groundsRepos = groundsScope ? new Set(groundsScope.repos) : undefined;
        const matchGrounds =
          groundsRepos !== undefined
            ? (id: string, lane: Lane) => {
                const descriptor = storedDescriptor(id, lane);
                const repo = repoOf(id, lane);
                return descriptor?.target ? descriptor.target.grounds === storageGrounds(groundsScope!.name, cfgWait) : repo === undefined || groundsRepos.has(repo);
              }
            : undefined;
        const noticeFilter = groundsScope ? noticeFilterForGrounds(groundsScope.name, cfgWait) : undefined;
        const wakes = noticeWakes(callerHelm);
        const floorMs = wakeFloorMs(callerHelm);
        const threadMaintenance = () => {
          const threadGrounds = groundsScope ? displayGrounds(groundsScope.name, cfgWait) : undefined;
          noticeStaleThreads(threadGrounds);
          expireIdleThreads(threadGrounds);
          trackThreads(threadGrounds);
          remindThreads(threadGrounds, remindMs);
        };
        threadMaintenance();
        if (consume) runDueManWatches();
        const todoGroundsName = groundsScope?.name ?? (groundsList(cfgWait).length === 1 ? resolveGrounds(cfgWait).name : undefined);
        const dueTodos = () => (todoGroundsName !== undefined ? takeTodoDue(todoGroundsName, consume) : []);
        const emitDueTodos = (events: TodoDueEvent[]) => emitTodoDue(events, (g) => displayGrounds(g, cfgWait));
        const standingTodos = dueTodos();
        const pausedDecisions = new Map<string, PausedDecisionWait>();
        const standing = attentionNow(consume, remindMs, Date.now(), matchGrounds, pausedDecisions);
        const standingWatches = pendingWatchEvents(consume, 'man', Date.now(), floorMs);
        const standingNotices = unseenNotices(consume, noticeFilter, wakes).filter((n) => n.by === undefined || n.by !== sid);
        const standingReplies = takeReplies(consume, matchGrounds);
        if (standing.length > 0 || standingWatches.length > 0 || standingNotices.length > 0 || standingReplies.length > 0 || standingTodos.length > 0) {
          console.log(wakeIndex({ events: standing, watches: standingWatches, notices: standingNotices, replies: standingReplies, todos: standingTodos }));
          if (standingTodos.length > 0) emitDueTodos(standingTodos);
          if (standing.length > 0) emit(standing);
          if (standingWatches.length > 0) emitWatchAttention(standingWatches, sid);
          if (standingNotices.length > 0) emitNotices(standingNotices, sid);
          if (standingReplies.length > 0) emitReplies(standingReplies, sid);
          delivered(helmWakeKeys({ events: standing, watches: standingWatches, notices: standingNotices, replies: standingReplies, todos: standingTodos }),
            ...standing.map((e) => e.entry.at),
            ...standingWatches.flatMap((a) => a.events.map((e) => e.at)),
            ...standingNotices.map((n) => n.at),
            ...standingReplies.map((r) => r.entry.at),
          );
          break;
        }
        const peekDigest = () => {
          const grounds = groundsName !== undefined ? resolveGrounds(cfgWait, groundsName) : undefined;
          const digest = buildDigest({ cursor: grounds?.name, repos: grounds ? new Set(grounds.repos) : undefined });
          if (digest.changed) console.log(renderDigest(digest));
          return digest;
        };
        if (!consume) {
          const passNotice = callerHelm ? helmPassNotice(callerHelm.grounds, cfgWait) : undefined;
          if (passNotice) console.log(passNotice);
          else console.log(toonKV({ standing: 'none' }));
          peekDigest();
          break;
        }
        while (idle.probe || !idle.expired()) {
          await new Promise((r) => setTimeout(r, idle.pollMs(1500)));
          if (callerHelm && currentChat() !== chatAtWait) {
            consumeHelmChatChange(callerHelm.grounds);
            console.log(toonKV({ event: 'helm-chat', chat: currentChat() }));
            console.log(`next: use the current chat mode, then re-arm a background \`${manWaitCommand(sid)}\`.`);
            idle.woke();
            return;
          }
          if (callerHelm) heartbeatHelm(callerHelm.sessionId);
          if (requestedPass()) return;
          let fresh = freshWakeEvents(baseline, undefined, matchGrounds);
          if (fresh.length === 0) fresh = pausedDecisionWakes(pausedDecisions, baseline, remindMs);
          const replies = takeReplies(true, matchGrounds);
          if (fresh.length > 0 || replies.length > 0) {
            console.log(wakeIndex({ events: fresh, replies }));
            if (fresh.length > 0) emit(fresh);
            if (replies.length > 0) emitReplies(replies, sid);
            delivered(helmWakeKeys({ events: fresh, replies }), ...fresh.map((e) => e.entry.at), ...replies.map((r) => r.entry.at));
            return;
          }
          runDueManWatches();
          const watched = pendingWatchEvents(true, 'man', Date.now(), floorMs);
          if (watched.length > 0) {
            console.log(wakeIndex({ watches: watched }));
            emitWatchAttention(watched, sid);
            delivered(helmWakeKeys({ watches: watched }), ...watched.flatMap((a) => a.events.map((e) => e.at)));
            return;
          }
          const freshTodos = dueTodos();
          if (freshTodos.length > 0) {
            console.log(wakeIndex({ todos: freshTodos }));
            emitDueTodos(freshTodos);
            delivered(helmWakeKeys({ todos: freshTodos }));
            return;
          }
          threadMaintenance();
          const freshNotices = unseenNotices(consume, noticeFilter, wakes).filter((n) => n.by === undefined || n.by !== sid);
          if (freshNotices.length > 0) {
            console.log(wakeIndex({ notices: freshNotices }));
            emitNotices(freshNotices, sid);
            delivered(helmWakeKeys({ notices: freshNotices }), ...freshNotices.map((n) => n.at));
            return;
          }
        }
        if (callerHelm) deliverHelmPass(callerHelm.grounds, cfgWait, (details) => console.log(details));
        const digest = peekDigest();
        if (digest.changed && callerHelm) {
          const nudge = quietGoalsNudge(callerHelm.grounds, callerHelm.sessionId);
          if (nudge) console.log(nudge);
        }
        const waitedSecs = idle.timeoutSecs;
        if (!idle.woke(digestWakeKeys(digest))) idle.timedOut();
        console.log(toonKV({ timeout: true, waitedSecs, emptyTimeouts: idle.emptyCount }));
        const flags = `${sid ? ` --session ${sid}` : ''}${groundsName ? ` --grounds ${displayGrounds(groundsName, loadConfig())}` : ''}`;
        console.log(
          toonHelp([
            `lobstah man wait${opt('--timeout') === undefined ? '' : ` --timeout ${opt('--timeout')}`}${flags}   (re-arm and keep waiting)`,
            ...(digest.changed
              ? [`lobstah man report${flags}   (acknowledge the delta above once handled — until then it re-surfaces)`]
              : []),
          ]),
        );
        process.exitCode = MAN_WAIT_TIMEOUT_EXIT_CODE;
        break;
      } finally {
        const rule = helmChatRule(callerHelm?.grounds ?? groundsName);
        if (rule) console.log(`next: ${rule}`);
        waiter?.stop();
      }
    }
    case 'man:init': {
      const file = has('--global')
        ? path.join(os.homedir(), '.claude', 'settings.json')
        : path.join('.claude', has('--shared') ? 'settings.json' : 'settings.local.json');
      let existing: unknown;
      try {
        existing = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        existing = undefined;
      }
      const { settings, changed } = mergeHaulHook(existing);
      if (changed) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
      }
      if (has('--marker')) fs.writeFileSync('.lobstah-man', '');
      console.log(
        toonKV({
          hook: 'lobstah man haul',
          file,
          installed: changed || 'already present',
          gate: has('--marker')
            ? '.lobstah-man (this directory)'
            : has('--global')
              ? 'touch .lobstah-man in a project (or LOBSTAH_MAN=1) to arm it there'
              : 'launch with LOBSTAH_MAN=1 claude',
        }),
      );
      break;
    }
    case 'man:haul': {
      let stopHelm: ReturnType<typeof helmOf>;
      let stopBlocked = false;
      let stopLine: string = HELM_STOP_REMINDER;
      try {
        const hook = readHookStdin();
        const trapReg = hook?.session_id ? trapBySession(hook.session_id) : undefined;
        stopHelm = !trapReg && hook?.session_id ? helmOf(hook.session_id) : undefined;
        if (stopHelm) stopLine = helmStopLine(stopHelm, hook?.transcript_path);
        if (trapReg) {
          if (hasOpenCatch(trapReg)) {
            const last = readStatusLog(trapReg.claimed!, findLane(trapReg.claimed!)).at(-1);
            if (last?.verb === 'working' && last.reported && (await soakPark(trapReg.trapId, '0')) === 'woke') {
              resumeTrapTurn(trapReg);
              break;
            }
          }
          const stop = trapWorkingStop(trapReg, hook?.stop_hook_active);
          if (stop) {
            if (stop.reason) console.log(JSON.stringify({ decision: 'block', reason: stop.reason }));
            break;
          }
        }
        if (trapReg?.titlePending && !hook?.stop_hook_active && (trapReg.titleReminders ?? 0) < TITLE_REMINDERS) {
          const n = countTitleReminder(trapReg.trapId);
          if (n !== undefined) {
            console.log(JSON.stringify({ decision: 'block', reason: titleReminder(trapReg.titlePending, n >= TITLE_REMINDERS) }));
            break;
          }
        }
        if (trapReg) {
          await soakPark(trapReg.trapId, opt('--timeout'), false, hook?.transcript_path);
          break;
        }
        const cardsAtStop = (): string => {
          const helmNow = hook?.session_id ? helmOf(hook.session_id) : undefined;
          return helmNow ? openItemsAtStop(helmNow, loadConfig()) : '';
        };
        const answeredCardsDue = (): boolean => {
          const helmNow = hook?.session_id ? helmOf(hook.session_id) : undefined;
          return helmNow ? answeredCardsDueAtStop(helmNow, loadConfig()) : false;
        };
        const emit = (reason: string) => {
          const helmNow = hook?.session_id ? helmOf(hook.session_id) : undefined;
          const rule = helmChatRule(helmNow?.grounds);
          stopBlocked = true;
          console.log(JSON.stringify({ decision: 'block', reason: [reason, cardsAtStop(), rule, helmNow ? stopLine : ''].filter(Boolean).join('\n') }));
        };
        const relievedNotice = hook?.session_id ? consumeRelievedNotice(hook.session_id) : undefined;
        if (relievedNotice) {
          emit(
            `You were relieved of the helm for grounds "${displayGrounds(relievedNotice.grounds, loadConfig())}" by session ` +
              `${relievedNotice.by.slice(0, 8)} at ${relievedNotice.at}. Stand down: stop dispatching, ` +
              'and do not re-take the helm without the human.',
          );
          break;
        }
        const helm = hook?.session_id ? helmOf(hook.session_id) : undefined;
        if (helm) heartbeatHelm(helm.sessionId);
        if (helm) releaseHeldQuestions(helm);
        const cfgHaul = loadConfig();
        const chatAtPark = helmChat(helm, cfgHaul);
        const chatChange = helm ? consumeHelmChatChange(helm.grounds) : undefined;
        if (chatChange) {
          emit(`Helm chat: ${chatChange}. Use the current mode; the Stop hook re-parks at turn end.`);
          break;
        }
        if (!helm && liveHelms(cfgHaul.helm.ttlSecs * 1000).length > 0) break;
        if (!helm && process.env.LOBSTAH_MAN !== '1' && !fs.existsSync('.lobstah-man')) break;
        const blockPass = (): boolean => {
          return helm ? deliverHelmPass(helm.grounds, cfgHaul, emit) : false;
        };
        const blockTodos = (): boolean => {
          if (!helm) return false;
          const due = takeTodoDue(helm.grounds, true);
          if (due.length === 0) return false;
          new IdleWait(helm.sessionId, cfgHaul.wait).woke(helmWakeKeys({ todos: due }));
          emit(['A todo has come due:', ...due.map(todoDueLine), 'The Stop hook checks again at turn end.'].join('\n'));
          return true;
        };
        if (blockPass()) break;
        if (blockTodos()) break;
        const staleThreadsAtStop = (): void => {
          noticeStaleThreads(helm ? displayGrounds(helm.grounds, cfgHaul) : undefined);
        };
        staleThreadsAtStop();
        const dueDigest = () => (helm ? dueHelmDigest(helm, cfgHaul.helm.reportSecs) : undefined);
        const blockDigest = (d: NonNullable<ReturnType<typeof dueDigest>>) => {
          if (helm) new IdleWait(helm.sessionId, cfgHaul.wait).woke(digestWakeKeys(d));
          advanceCursor(helm!.grounds, d.now);
          emit(
            `Fleet report for grounds "${displayGrounds(helm!.grounds, cfgHaul)}":\n${renderDigest({ ...d, traps: [] })}\n` +
              'Handle anything actionable; the Stop hook checks again at turn end.',
          );
        };
        if (!anythingInFlight()) {
          const idleNotices = unseenNotices(
            true,
            helm ? noticeFilterForGrounds(helm.grounds, cfgHaul) : undefined,
            noticeWakes(helm),
            STOP_TRAP_CHANGES,
          ).filter((n) => n.by === undefined || n.by !== hook?.session_id);
          if (idleNotices.length > 0) {
            if (helm) new IdleWait(helm.sessionId, cfgHaul.wait).woke(helmWakeKeys({ notices: idleNotices }));
            emit(
              [
                'Fleet notices need a decision:',
                ...idleNotices.map((n) => noticeLine(n, '')),
                'Each notice names its own remedy. The Stop hook checks again at turn end.',
              ].join('\n'),
            );
            break;
          }
          const d = dueDigest();
          if (d) blockDigest(d);
          else if (answeredCardsDue()) emit('');
          break;
        }
        const remindMs = (cfgHaul.remindSecs ?? 900) * 1000;
        const helmRepos = helm ? new Set(helm.repos) : undefined;
        const matchHelm =
          helmRepos !== undefined
            ? (id: string, lane: Lane) => {
                const descriptor = storedDescriptor(id, lane);
                const repo = repoOf(id, lane);
                return descriptor?.target ? descriptor.target.grounds === helm?.grounds : repo === undefined || helmRepos.has(repo);
              }
            : undefined;
        const helmNoticeFilter = helm ? noticeFilterForGrounds(helm.grounds, cfgHaul) : undefined;
        const progressLines = () => dispatchProgress().filter((p) => !helmRepos || !p.repo || helmRepos.has(p.repo)).map((p) => `- ${p.text}`);
        const helmWakes = noticeWakes(helm);
        const helmFloorMs = wakeFloorMs(helm);
        if (!has('--park') && hookParkMode(cfgHaul.helm.park, helm?.harness) === 'arm' && hook?.session_id) {
          const evs = attentionNow(false, remindMs, Date.now(), matchHelm);
          const watched = pendingWatchEvents(false, 'man', Date.now(), helmFloorMs);
          const notices = unseenNotices(false, helmNoticeFilter, helmWakes, STOP_TRAP_CHANGES).filter((n) => n.by === undefined || n.by !== hook.session_id);
          const replies = takeReplies(false, matchHelm);
          const progress = progressLines();
          const blocking = evs.length > 0 || watched.length > 0 || notices.length > 0 || replies.length > 0 || progress.length > 0 || answeredCardsDue();
          const unanswered = blocking ? dueUnanswered(true, remindMs, Date.now(), matchHelm) : [];
          if (blocking) {
            new IdleWait(hook.session_id, cfgHaul.wait).woke(helmWakeKeys({ events: evs, watches: watched, notices, replies }));
            emit(
              [
                'A lobstah dispatch, watched source, or fleet notice needs attention:',
                ...evs.map(stopAttentionLine),
                ...watched.flatMap((a) => a.events.map((e) => `- watch ${a.watch.key}${e.summary ? ` — ${e.summary}` : ''}`)),
                ...notices.filter((n) => n.kind !== 'dispatch-progress' && n.kind !== 'trap-idle-working').map((n) => noticeLine(n)),
                ...progress,
                ...replies.map(replyLine),
                ...unanswered.map(sentLine),
                ...(replies.length || unanswered.length ? [SENT_HINT] : []),
                ...(evs.length || replies.length ? [STOP_DISPATCH_NEXT] : []),
                ...(watched.length ? [STOP_WATCH_NEXT] : []),
                'Handle the standing item. The Stop hook will enforce a watcher at the next turn end.',
              ].join('\n'),
            );
            attentionNow(true, remindMs, Date.now(), matchHelm);
            unseenNotices(true, helmNoticeFilter, helmWakes, STOP_TRAP_CHANGES);
            break;
          }
          const graceSecs = cfgHaul.helm.armGraceSecs;
          if (await awaitWatcher(hook.session_id, 'man', graceSecs * 1000)) break;
          const sent = dueUnanswered(true, remindMs, Date.now(), matchHelm);
          emit(
            [
              ...(sent.length ? ['A send still waits on its reply:', ...sent.map(sentLine), SENT_HINT] : []),
              ...progressLines(),
              `Arm the watcher: run \`lobstah man wait --session ${hook.session_id} --timeout 900\` as a background task ` +
                '(it wakes this session when the fleet needs you), then end your turn. ' +
                armGraceNote(graceSecs),
            ].join('\n'),
          );
          break;
        }
        const idle = new IdleWait(helm?.sessionId, cfgHaul.wait, opt('--timeout'));
        runDueManWatches();
        let evs = attentionNow(true, remindMs, Date.now(), matchHelm);
        let watched = pendingWatchEvents(true, 'man', Date.now(), helmFloorMs);
        const notEcho = (n: Notice) => n.by === undefined || n.by !== hook?.session_id;
        let fleetNotices = unseenNotices(true, helmNoticeFilter, helmWakes, STOP_TRAP_CHANGES).filter(notEcho);
        let replies = takeReplies(true, matchHelm);
        let unanswered = dueUnanswered(true, remindMs, Date.now(), matchHelm);
        const quiet = () =>
          evs.length === 0 && watched.length === 0 && fleetNotices.length === 0 && replies.length === 0 && unanswered.length === 0 && progressLines().length === 0 && !answeredCardsDue();
        if (quiet()) {
          const baseline = captureWaitBaseline();
          while (!idle.expired()) {
            await new Promise((r) => setTimeout(r, idle.pollMs(1500)));
            if (helm && helmChat(helmOf(helm.sessionId)) !== chatAtPark) {
              consumeHelmChatChange(helm.grounds);
              emit(`Helm chat: ${helmChat(helmOf(helm.sessionId))}. Use the current mode; the Stop hook re-parks at turn end.`);
              idle.woke();
              return;
            }
            if (blockPass()) return;
            if (blockTodos()) return;
            staleThreadsAtStop();
            if (helm) heartbeatHelm(helm.sessionId, { parked: true });
            evs = freshWakeEvents(baseline, undefined, matchHelm);
            if (evs.length === 0) evs = attentionNow(true, remindMs, Date.now(), matchHelm);
            runDueManWatches();
            watched = pendingWatchEvents(true, 'man', Date.now(), helmFloorMs);
            fleetNotices = unseenNotices(true, helmNoticeFilter, helmWakes, STOP_TRAP_CHANGES).filter(notEcho);
            replies = takeReplies(true, matchHelm);
            unanswered = dueUnanswered(true, remindMs, Date.now(), matchHelm);
            if (!quiet()) break;
          }
        }
        if (quiet()) {
          if (blockPass()) break;
          idle.timedOut();
          const d = dueDigest();
          if (d) blockDigest(d);
          break;
        }
        idle.woke(helmWakeKeys({ events: evs, watches: watched, notices: fleetNotices, replies }));
        const lines = [
          ...evs.map(stopAttentionLine),
          ...watched.flatMap((a) => a.events.map((e) => `- watch ${a.watch.key}${e.summary ? ` — ${e.summary}` : ` (seq ${e.seq})`}`)),
          ...fleetNotices.filter((n) => n.kind !== 'dispatch-progress' && n.kind !== 'trap-idle-working').map((n) => noticeLine(n)),
          ...progressLines(),
          ...replies.map(replyLine),
          ...unanswered.map(sentLine),
          ...(replies.length || unanswered.length ? [SENT_HINT] : []),
        ];
        emit(
          [
            'A lobstah dispatch, watched source, or fleet notice needs attention:',
            ...lines,
            STOP_DISPATCH_NEXT,
            STOP_WATCH_NEXT,
            'A notice line names its own decision or remedy.',
            'Handle it now. This session re-parks automatically at turn end — do not arm any watcher.',
          ].join('\n'),
        );
      } catch {
      } finally {
        if (stopHelm && !stopBlocked) console.log(JSON.stringify({ systemMessage: [openItemsAtStop(stopHelm, loadConfig()), stopLine].filter(Boolean).join('\n') }));
      }
      break;
    }
    case 'hook': {
      console.log(usageFor('hook')!);
      break;
    }
    case 'man:brief': {
      const hook = readHookStdin();
      if (!hook?.session_id) break;
      const behind = pluginBehindLine(lobstahVersion());
      const context = (await buildBriefContext(hook.session_id, hook.cwd ?? process.cwd())) + (behind ? `\n${behind}` : '');
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }));
      break;
    }
    case 'soak': {
      if (pos[0] === 'title-set') {
        confirmTitle(opt('--session'));
        break;
      }
      if (pos[0] === 'remember-window') {
        const ticket = opt('--ticket');
        if (ticket === undefined) throw new UsageError(`soak remember-window requires --ticket <t>\n\n${usageFor('soak')!}`);
        if (!rememberReservationWindow(ticket, captureWindow(), captureProcess(process.ppid))) throw new Error('This start ticket is no longer valid. Ask the helm to throw the trap again.');
        break;
      }
      if (pos[0] === 'stop-listener') {
        const here = trapIdAbove(process.cwd());
        const sid = callerSession(opt('--session'))?.id ?? (here !== undefined ? readTrap(here)?.sessionId : undefined);
        if (!sid) throw new Error("no session to stop a listener for — pass --session <id>, or run from the trap's worktree");
        const res = await stopWatcher(sid, 'trap');
        if (!res) {
          console.log(toonKV({ session: sid, listener: 'none', note: 'no soak --wait listener is running for this session' }));
          break;
        }
        if (!res.exited) throw new Error(`sent SIGTERM to this session's listener (pid ${res.watcher.pid}), but it is still running after 3s`);
        console.log(
          toonKV({
            session: sid,
            listener: `stopped (pid ${res.watcher.pid})`,
            note: 'only this session\'s listener was stopped. End your turn to wait in the Stop hook; hookless sessions run `lobstah soak --wait`.',
          }),
        );
        break;
      }
      if (opt('--link') !== undefined && !validSessionLink(opt('--link'))) {
        throw new UsageError('invalid --link: use a supported claude://, vscode://, or codex:// session URL');
      }
      if (opt('--remote-link') !== undefined && !validRemoteLink(opt('--remote-link'))) {
        throw new UsageError('invalid --remote-link: use the https://claude.ai/code/… URL Claude printed');
      }
      const cfg = loadConfig();

      const configuredSession = callerSession(opt('--session'))?.id;
      const currentConfigured = configuredSession ? (trapBySession(configuredSession)?.configured ?? (rosterTrapForSession(configuredSession)?.state !== 'stowed' ? rosterTrapForSession(configuredSession)?.configured : undefined)) : undefined;
      const configuredName = opt('--trap') ?? currentConfigured?.profile;
      if (configuredName) {
        const profile = cfg.traps?.[configuredName];
        if (!profile) throw new UsageError(`configured trap ${configuredName} is missing from [traps]; its existing catch remains addressed`);
        if (!configuredSession) throw new UsageError('configured sign-on needs --session <id>');
        for (const flag of ['--repo', '--ticket', '--name']) if (has(flag)) throw new UsageError(`${flag} cannot be combined with --trap`);
        if (has('--wait') && sessionWatcher(configuredSession)) throw new Error(alreadyArmed(sessionWatcher(configuredSession)!));
        const window = captureWindow();
        const harness = detectHarness({ flag: opt('--harness'), prior: currentConfigured ? trapBySession(configuredSession)?.harness : undefined, sessionId: configuredSession }).harness;
        if (harness !== profile.harness) throw new UsageError(`trap:${configuredName} requires harness ${profile.harness}; detected ${harness ?? 'unknown'}`);
        const desktop = window?.entrypoint === 'claude-desktop';
        if ((profile.surface === 'claude-desktop') !== desktop) throw new UsageError(`trap:${configuredName} requires surface ${profile.surface}; this session is ${desktop ? 'claude-desktop' : 'terminal'}`);
        const reg = withConfiguredTrapSlot(configuredName, profile, configuredSession, (slot) => {
          const result = signOnTrap({ worktree: slot.cwd, cwd: slot.cwd, configured: { profile: configuredName, grounds: profile.grounds, surface: profile.surface }, trapId: slot.trapId,
            harness: profile.harness, sessionId: configuredSession, window, harnessProcess: captureHarnessProcess(harness), link: opt('--link'), ttlMs: cfg.soak.ttlSecs * 1000 });
          if ('held' in result) throw new Error(`trap:${configuredName} is held by a live session`);
          return result.ok;
        });
        console.log(toonKV({ trap: `wt:${reg.trapId}`, profile: configuredName, grounds: profile.grounds, surface: profile.surface, harness, cwd: reg.cwd, repo: 'none', state: 'signed on' }));
        if (has('--wait')) {
          const waiter = armWatcher(reg.sessionId, 'trap', reg.trapId);
          try { await soakPark(reg.trapId, opt('--timeout'), true); } finally { waiter.stop(); }
        }
        break;
      }
      const site = inspectSoakSite(process.cwd(), cfg.repos);
      const repoFlag = opt('--repo');
      if (repoFlag !== undefined && !cfg.repos[repoFlag]) {
        throw new Error(
          `no repo "${repoFlag}" is configured (configured: ${Object.keys(cfg.repos).join(', ') || 'none'}) — \`lobstah repos\` lists them`,
        );
      }
      const ticketFlag = opt('--ticket');
      const ticket = ticketFlag ?? (process.env[TRAP_TICKET_ENV] || undefined);
      const reservation = ticket !== undefined ? reservationForTicket(ticket) : undefined;
      if (ticketFlag !== undefined && !reservation) {
        const redeemedBy = TRAP_TICKET_RE.exec(ticketFlag)?.[1];
        const own = redeemedBy !== undefined ? readTrap(redeemedBy) : undefined;
        if (!own || own.sessionId !== callerSession(opt('--session'), true)?.id) {
          throw new Error('this ticket redeems no reserved trap: it is malformed, already redeemed, or withdrawn — `lobstah man throw` issues a new one');
        }
      }
      if (reservation) {
        if (repoFlag !== undefined && repoFlag !== reservation.repo) {
          throw new Error(`--repo ${repoFlag} does not match the reserved trap ${trapLabel(reservation)} (repo ${reservation.repo}): drop --repo`);
        }
        if (!cfg.repos[reservation.repo]) {
          throw new Error(`the reserved trap ${trapLabel(reservation)} is for repo ${reservation.repo}, which is no longer configured`);
        }
      }
      let worktree: string | undefined;
      let repoKey: string | undefined;
      let prior: ReturnType<typeof readTrap>;
      let sessionId: string | undefined;
      let create: { key: string; repo: RepoConfig } | undefined;
      if (reservation) {
        sessionId = callerSession(opt('--session'), true)?.id;
        if (!sessionId) {
          throw new Error(
            'redeeming a ticket needs --session <id> — the harness session id, announced at session start ' +
              'by the lobstah plugin (`lobstah man brief`).',
          );
        }
        const mine = trapBySession(sessionId);
        if (mine) {
          throw new Error(
            `this session already mans trap ${trapLabel(mine)}. Sign it off with \`lobstah stow\` before you redeem the ticket for ${trapLabel(reservation)}.`,
          );
        }
        repoKey = reservation.repo;
        if (reservation.worktree !== undefined) {
          if (!fs.existsSync(reservation.worktree) || trapIdAt(reservation.worktree) !== reservation.trapId) {
            throw new Error(`the thrown trap ${trapLabel(reservation)} has no checkout anchoring it at ${reservation.worktree} — withdraw it with \`lobstah stow --wt ${reservation.name}\` and throw it again`);
          }
          worktree = canon(reservation.worktree);
        } else if (site && !site.primary && site.repoKey === reservation.repo && trapIdAt(site.worktree) === undefined) {
          worktree = site.worktree;
        } else {
          create = { key: reservation.repo, repo: cfg.repos[reservation.repo]! };
        }
      } else if (site && !site.primary) {
        if (repoFlag !== undefined && repoFlag !== site.repoKey) {
          throw new Error(
            `--repo ${repoFlag} does not match this linked worktree (repo ${site.repoKey ?? 'not configured'}). ` +
              'In a linked worktree soak signs on right here: drop --repo.',
          );
        }
        worktree = site.worktree;
        repoKey = site.repoKey;
        const priorId = trapIdAt(site.worktree);
        prior = priorId !== undefined ? readTrap(priorId) : undefined;
        sessionId = callerSession(opt('--session'), true)?.id ?? prior?.sessionId;
        if (!sessionId) {
          throw new Error(
            'first sign-on needs --session <id> — the harness session id, announced at session start ' +
              'by the lobstah plugin (`lobstah man brief`). Re-runs in this worktree need no flags.',
          );
        }
        const owner = rosterTrapForSession(sessionId);
        if (owner && owner.trapId !== priorId && owner.state !== 'stowed' && !trapBySession(sessionId)) {
          throw new Error(
            `this session belongs to trap ${trapLabel(owner)}: run \`lobstah soak\` from ${owner.worktree} to bring it back, or \`lobstah stow --wt ${owner.name}\` first to release it.`,
          );
        }
      } else {
        sessionId = callerSession(opt('--session'), true)?.id;
        if (!sessionId) {
          throw new Error(
            'soak outside a linked worktree needs --session <id> — the harness session id, announced at session start ' +
              'by the lobstah plugin (`lobstah man brief`).',
          );
        }
        const mine = trapBySession(sessionId);
        if (mine) {
          if (repoFlag !== undefined && repoFlag !== mine.repo) {
            throw new Error(
              `this session already mans trap wt:${mine.trapId} (repo ${mine.repo ?? 'none'}) at ${mine.worktree}. ` +
                `Sign it off with \`lobstah stow\` before you soak for repo ${repoFlag}.`,
            );
          }
          if (!fs.existsSync(mine.worktree)) {
            throw new Error(
              `this session's trap wt:${mine.trapId} is anchored at ${mine.worktree}, which no longer exists. ` +
                'Run `lobstah stow`, then soak again.',
            );
          }
          worktree = mine.worktree;
          repoKey = mine.repo;
          prior = mine;
        } else {
          const key = repoFlag ?? (site?.primary ? site.repoKey : undefined);
          if (key === undefined) {
            throw new Error(
              site
                ? `this primary checkout belongs to no configured repo — pass --repo <key> to name the repo soak creates a worktree for ` +
                    `(configured: ${Object.keys(cfg.repos).join(', ') || 'none'}), or add it with \`lobstah repos add\``
                : `this directory is not inside a configured repo — pass --repo <key> to name the repo soak creates a worktree for ` +
                    `(configured: ${Object.keys(cfg.repos).join(', ') || 'none'})`,
            );
          }
          repoKey = key;
          const owner = rosterTrapForSession(sessionId, key);
          const existing = soakWorktreeFor(worktreesDir(), sessionId, key);
          const ownerHere = owner && fs.existsSync(owner.worktree) && trapIdAt(owner.worktree) === owner.trapId;
          if (owner && !ownerHere && owner.state !== 'stowed') {
            throw new Error(
              `this session belongs to trap ${trapLabel(owner)}, whose checkout at ${owner.worktree} is gone or anchors another trap. End this session, then \`lobstah man throw ${owner.name}\` restores it.`,
            );
          }
          if (owner && ownerHere) {
            worktree = canon(owner.worktree);
            prior = readTrap(owner.trapId);
          } else if (existing) {
            worktree = canon(existing);
            const id = trapIdAt(existing);
            prior = id !== undefined ? readTrap(id) : undefined;
          } else {
            create = { key, repo: cfg.repos[key]! };
          }
        }
      }
      const sameSession = prior?.sessionId === sessionId;
      let resolved = detectHarness({ flag: opt('--harness'), prior: sameSession ? prior?.harness : undefined, sessionId });
      if (!resolved.harness && reservation?.harness) resolved = detectHarness({ prior: reservation.harness, sessionId });
      if (!resolved.harness) {
        throw new UsageError(
          `cannot tell which harness this session is: ${resolved.reason}. Pass --harness claude|codex.\n\n${usageFor('soak')!}`,
        );
      }
      const harnessChanged = prior && prior.harness !== resolved.harness ? prior.harness : undefined;
      if (has('--wait')) {
        const live = sessionWatcher(sessionId);
        if (live) throw new Error(alreadyArmed(live));
      }
      const made = create
        ? await createSoakWorktree({
            repoKey: create.key,
            repo: create.repo,
            sessionId,
            minFreeGB: cfg.limits.minFreeGB,
            ...(reservation ? { trapId: reservation.trapId } : {}),
          })
        : undefined;
      if (made) worktree = canon(made.dir);
      const onCodexSharedServer = reservation?.codexServer ?? listTraps().find((t) => t.sessionId === sessionId)?.codexServer ?? false;
      const window = onCodexSharedServer ? reservation?.window : captureWindow();
      const linkFlag = opt('--link');
      const linkIgnored = linkFlag !== undefined ? linkMismatch(linkFlag, window) : undefined;
      let res: ReturnType<typeof signOnTrap>;
      try {
        res = signOnTrap({
          worktree: worktree!,
          cwd: made || !site || site.primary ? worktree! : process.cwd(),
          repo: repoKey,
          harness: resolved.harness,
          sessionId,
          one: has('--one') || undefined,
          name: opt('--name'),
          window,
          ...(!onCodexSharedServer ? { harnessProcess: captureHarnessProcess(resolved.harness) ?? reservation?.harnessProcess } : {}),
          ...(onCodexSharedServer ? { codexServer: true } : {}),
          link: linkIgnored ? undefined : linkFlag,
          ...(reservation ? { trapId: reservation.trapId, startDeadline: reservation.deadline } : {}),
          ...(reservation?.batch ? { batch: reservation.batch } : {}),
          ...(reservation?.creationReason ? { creationReason: reservation.creationReason } : {}),
          ...(reservation?.startMode ? { startMode: reservation.startMode } : {}),
          ...(reservation?.remoteControlSince ? { remoteControlSince: reservation.remoteControlSince } : {}),
          ...(opt('--remote-link') !== undefined ? { remoteLink: opt('--remote-link') } : {}),
          ttlMs: cfg.soak.ttlSecs * 1000,
        });
      } catch (err) {
        if (made && create) await discardSoakWorktree(create.repo, made);
        throw err;
      }
      if ('held' in res) {
        throw new Error(
          `another session (${res.held.sessionId.slice(0, 8)}) is manning this worktree's trap and is live — ` +
            'one worker per worktree. Sign it off there (`lobstah stow`), or wait for it to go stale.',
        );
      }
      const reg = askTrapTitle(res.ok.trapId, res.ok.name ?? `wt:${res.ok.trapId}`) ?? res.ok;
      if (reg.codexServer && reg.name) await nameCodexThread(reg.sessionId, `lobstah ${reg.name}`);
      if (reservation) dropReservation(reservation.trapId);
      applyHeavyHooks(reg.worktree);
      const shownTitle = reg.name ? trapTabTitle(reg.name, reg.repo) : undefined;
      const titled = shownTitle ? await setTerminalTitle(reg.window, shownTitle) : undefined;
      const inside = (() => {
        const rel = path.relative(reg.worktree, canon(process.cwd()));
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      })();
      const sessionFlag = inside ? '' : ` --session ${sessionId}`;
      console.log(
        toonKV({
          name: reg.name,
          title: reg.name,
          trap: `wt:${reg.trapId}`,
          label: trapLabel(reg),
          worker: workerLabel(reg),
          session: sessionId,
          harness: `${reg.harness} (${resolved.source === 'flag' ? '--harness' : resolved.source === 'prior' ? (sameSession ? 'as signed on' : 'as reserved') : resolved.source === 'env' ? 'from the environment' : 'from the session id format'})`,
          ...(harnessChanged ? { harnessChanged: `${harnessChanged} → ${reg.harness} (registration updated)` } : {}),
          repo: reg.repo ?? '(none configured — addressed work only)',
          worktree: reg.worktree,
          replyMarker: hiddenMarker(),
          ...(made ? { created: true, branch: made.branch } : {}),
          ...(linkIgnored ? { link: `ignored — ${linkIgnored}` } : {}),
          ...(reservation ? { ticket: `redeemed — signed on as the reserved trap` } : {}),
          ...(titled?.named ? { terminal: `${titled.target === 'tmux' ? 'pane' : 'tab'} named ${shownTitle}` } : {}),
          ...(reg.one ? { one: true } : {}),
          ...(inside ? {} : { instruction: `cd ${reg.worktree} and work in that directory from now on` }),
          ...(reg.titlePending
            ? {
                step: `Apply this title: ${reg.titlePending} (skip this if you have no tool that sets the session title). Then run \`lobstah soak title-set${sessionFlag}\`. Sign-on is complete after that.`,
              }
            : {}),
          note: 'End your turn after reporting. The Stop hook waits for work and renews quiet deadlines without waking the model. Never man wait; that is the helm command.',
        }),
      );
      console.log(
        toonHelp([
          ...(inside ? [] : [`cd ${reg.worktree}   (do this first: every task runs in the trap's worktree)`]),
          `lobstah soak --wait --timeout 600${sessionFlag}   (hookless: listen until work or sign-off; quiet deadlines renew without a model turn)`,
          `lobstah stow${sessionFlag}   (sign off; keeps this worktree${reg.createdWorktree ? ', --remove removes it when it holds no unpushed work' : ''})`,
        ]),
      );
      if (has('--wait')) {
        const waiter = armWatcher(reg.sessionId, 'trap', reg.trapId);
        try {
          await soakPark(reg.trapId, opt('--timeout'), true);
        } finally {
          waiter.stop();
        }
      }
      break;
    }
    case 'stow': {
      if (has('--remove') && has('--keep')) throw new UsageError(`--remove and --keep contradict each other\n\n${usageFor('stow')!}`);
      if (has('--force') && !has('--remove')) throw new UsageError(`--force only goes with --remove (it lets removal discard unsaved files)\n\n${usageFor('stow')!}`);
      const quiet = has('--quiet');
      let hook: ReturnType<typeof readHookStdin>;
      let hookRead = false;
      const hookInput = () => {
        if (!hookRead) {
          hook = readHookStdin();
          hookRead = true;
        }
        return hook;
      };
      const wtFlag = opt('--wt');
      const caller = resolveSessionId({ flag: opt('--session'), stdin: () => hookInput()?.session_id });
      const sessionId = caller?.id;
      const sessionEnd = hookRead && hook?.hook_event_name === 'SessionEnd';
      const site = inspectSoakSite(process.cwd(), loadConfig().repos);
      const configuredOwner = sessionId ? trapBySession(sessionId) : undefined;
      const trapId =
        (!wtFlag && configuredOwner?.configured ? configuredOwner.trapId : undefined) ??
        (wtFlag ? trapIdForName(wtFlag.startsWith('wt:') ? wtFlag.slice(3) : wtFlag) ?? (/^(?:wt:)?[0-9a-f]{8}$/.test(wtFlag) ? wtFlag.replace(/^wt:/, '') : undefined) : undefined) ??
        (site && !site.primary ? trapIdAt(site.worktree) : undefined) ??
        (sessionId !== undefined ? soleTrapForStow(sessionId, quiet) : undefined);
      if (trapId && readTrap(trapId)?.configured && has('--remove')) throw new UsageError('configured traps keep their working folder; use stow without --remove');
      if (trapId === undefined) {
        if (quiet) break;
        if (wtFlag) throw new Error(unknownTrapMessage(wtFlag));
        throw new Error("nothing to stow here — run from the trap's worktree, or pass --wt <trap-id> / --session <id>");
      }
      if (sessionEnd && readTrap(trapId)?.sessionId !== sessionId) break;
      if (!readTrap(trapId) && reservationByAddress(trapId)) {
        gateHelm(caller);
        const withdrawn = (await withdrawReservation(trapId, sessionId))!;
        if (!quiet) {
          console.log(
            toonKV({
              name: withdrawn.name,
              label: trapLabel(withdrawn),
              withdrawn: `wt:${trapId}`,
              note: 'reservation withdrawn; its ticket no longer redeems. Work addressed to it stays queued.',
            }),
          );
        }
        break;
      }
      if ((quiet || sessionEnd) && readTrap(trapId) && readTrap(trapId)!.sessionId !== sessionId) break;
      if (sessionEnd && !endingProcessOwnsTrap(readTrap(trapId)?.harnessProcess, harnessAncestorPid())) break;
      const own =
        sessionId !== undefined
          ? trapBySession(sessionId)?.trapId === trapId
          : !!site && !site.primary && trapIdAt(site.worktree) === trapId;
      if (!own) {
        gateHelm(caller);
      }
      const manned = readTrap(trapId);
      const listener = manned ? liveWatcher(manned.sessionId, 'trap', trapId) : undefined;
      const reg = stowTrap(trapId, own ? 'signed off' : 'stowed by the helm', sessionId);
      releaseTrapDevices(trapId);
      if (reg?.window) await setTerminalTitle(reg.window, '');
      const harnessEnding: HarnessEnding | undefined =
        reg?.harnessProcess && !own && !sessionEnd ? await endHarnessProcess(reg.harnessProcess) : undefined;
      if (harnessEnding && harnessEnding !== 'survived') reapDeadTrapPanes();
      const threadStop: CodexThreadStop | undefined = reg?.codexServer && !own && !sessionEnd ? await stopCodexThread(reg.sessionId) : undefined;
      const released = reg ? releaseCatch(reg) : {};
      const graceSecs = loadConfig().soak.signOffGraceSecs;
      let held = reg ? unhandledTrapMessages(trapId).length : 0;
      let bounced = 0;
      const wtDir =
        reg?.worktree ??
        (site && !site.primary && trapIdAt(site.worktree) === trapId ? site.worktree : undefined) ??
        anchoredWorktree(worktreesDir(), trapId);
      const anchor = wtDir !== undefined ? readTrapAnchor(wtDir) : undefined;
      const created = !reg?.configured && (reg?.createdWorktree === true || anchor?.createdBy === 'soak');
      let worktreeOut: Record<string, unknown> = {};
      if (wtDir !== undefined && fs.existsSync(wtDir)) {
        const keepReason = !has('--remove')
          ? 'stow keeps the worktree; --remove removes it'
          : sessionEnd
            ? 'the session ended; the SessionEnd hook keeps the worktree'
            : !created
              ? 'soak did not create this worktree; stow leaves it in place'
              : undefined;
        if (keepReason) {
          worktreeOut = reg?.configured ? { folder: 'kept', path: wtDir, reason: 'configured working folders are kept' } : { worktree: 'kept', path: wtDir, reason: keepReason };
        } else {
          recordRosterRevision(trapId, protectTrapRevision(wtDir, trapId));
          if (listener && process.platform === 'win32') await processGone(listener.pid, 5_000);
          const removal = await removeIfSafe(wtDir, {
            ignore: [TRAP_ANCHOR_FILE],
            branches: anchor?.branch ? [anchor.branch] : [],
            force: has('--force'),
          });
          worktreeOut = removal.removed
            ? {
                worktree: 'removed',
                path: wtDir,
                returnTo: removal.primary,
                ...(removal.deletedBranches.length > 0 ? { branchDeleted: removal.deletedBranches.join(', ') } : {}),
                ...(removal.keptBranches.length > 0
                  ? { branchKept: removal.keptBranches.map((b) => `${b.branch} (${b.reason})`).join('; ') }
                  : {}),
              }
            : { worktree: 'kept', path: wtDir, reason: removal.reason };
        }
      }
      if (reg && (worktreeOut.worktree === 'removed' || graceSecs <= 0)) {
        bounced = bounceTrapMessages(trapId);
        held = 0;
        releaseSignedOff(trapId);
      }
      if (!quiet) {
        console.log(
          toonKV({
            ...(reg?.name ? { name: reg.name, label: trapLabel(reg) } : {}),
            ...(reg ? { stowed: `wt:${trapId}` } : { trap: `wt:${trapId}`, soaking: false }),
            ...(harnessEnding ? { process: `${harnessEnding} (${reg!.harness} pid ${reg!.harnessProcess!.pid})` } : {}),
            ...(threadStop ? { thread: threadStop } : {}),
            ...(released.requeued ? { requeued: released.requeued } : {}),
            ...(released.finalized ? { finalized: released.finalized } : {}),
            ...(bounced > 0 ? { bounced: `${bounced} undelivered message(s) — returned to the helm as notices` } : {}),
            ...(held > 0
              ? { held: `${held} unread message(s) — delivered if this worktree re-soaks within ${Math.round(graceSecs / 60)}m, else returned to the helm` }
              : {}),
            ...worktreeOut,
          }),
        );
        if (worktreeOut.worktree === 'removed') {
          console.log(toonHelp([`cd ${String(worktreeOut.returnTo)}   (the worktree is gone: work from here)`]));
        }
      }
      break;
    }
    case 'daemon':
    case 'pick': {
      const kind = cmd as 'daemon' | 'pick';
      if (pos[0] === 'install') {
        if (kind === 'pick') {
          const { loadPickupConfig, pickupPlan } = await import('@lobstah/pick');
          for (const line of pickupPlan(loadPickupConfig())) console.log(line);
        }
        const res = installService(kind);
        console.log(toonKV({ service: kind, file: res.file, loaded: res.loaded, detail: res.detail }));
        break;
      }
      if (pos[0] === 'uninstall') {
        const res = uninstallService(kind);
        console.log(toonKV({ service: kind, file: res.file, removed: res.removed }));
        break;
      }
      if (pos[0] === 'status') {
        if (kind !== 'daemon') throw new UsageError(`pick has no status subverb\n\n${usageFor('pick')!}`);
        console.log(toonKV(daemonStatus(serviceInstalled('daemon'))));
        break;
      }
      if (pos[0] === 'restart') {
        const usage = kind === 'daemon' ? activeDispatchCounts() : { headless: 0, traps: 0 };
        const active = usage.headless;
        const refusal = restartRefusal({ kind, installed: serviceInstalled(kind), active, traps: usage.traps, force: has('--force') });
        if (refusal) throw new Error(refusal);
        const oldPid = kind === 'daemon' ? readHeartbeat()?.pid : undefined;
        const started = Date.now();
        const res = restartService(kind);
        if (!res.ok) throw new Error(`\`${res.command}\` failed: ${res.out || 'no output'}`);
        if (kind === 'pick') {
          console.log(toonKV({ service: kind, restarted: res.command }));
          break;
        }
        const hb = await awaitHeartbeat(started, oldPid);
        console.log(
          toonKV({
            service: kind,
            restarted: res.command,
            ...(kind === 'daemon' ? { headless: usage.headless, trapCatches: `${usage.traps} unaffected` } : {}),
            ...(active > 0 ? { interrupted: `${active} headless dispatch(es) (--force)` } : {}),
            ...(hb
              ? { running: `v${hb.version ?? '?'}`, ...(hb.pid !== undefined ? { pid: hb.pid } : {}) }
              : { heartbeat: `none within ${RESTART_WAIT_MS / 1000}s — see ${path.join(lobstahHome(), 'logs', 'daemon.err')}` }),
          }),
        );
        if (!hb) process.exitCode = 1;
        await (await import('./codex-hook-autotrust.js')).promptTrustHooksOnUpgrade();
        break;
      }
      let hostedBroker: Awaited<ReturnType<typeof import('./wharf-trap-broker.js').startWharfBroker>> | undefined;
      if (kind === 'daemon') {
        void refreshStaleGlass().then(
          (r) => r && console.log(`glass restarted on ${glassUrl(r.port)}: v${r.from} → v${r.to}`),
          (err: unknown) => console.log(`glass refresh failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        try {
          const pet = refreshStalePet();
          if (pet) console.log(`pet rebuilding in the background: ${pet.from} → v${pet.to} (logs/pet-install.log)`);
        } catch (err) {
          console.log(`pet refresh failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        await daemon(Number(opt('--interval') ?? '5000'), console.log, {
          automaticUpgrade: createAutomaticUpgradeWatch(),
          hostedStart: async () => {
            if (!loadConfig().wharves || !Object.keys(loadConfig().wharves!).length) return;
            try {
              const { startWharfMirror } = await import('./wharf-mirror.js');
              startWharfMirror(loadConfig());
            } catch (err) {
              console.log(`wharf mirror: ${err instanceof Error ? err.message : String(err)}`);
            }
            const { openChannel } = await import('./wharf-channel.js');
            for (const s of backendScopes(loadConfig())) if (s.kind === 'wharf') openChannel(s);
            const { startWharfBroker, daemonBrokerOptions } = await import('./wharf-trap-broker.js');
            hostedBroker = await startWharfBroker(daemonBrokerOptions(loadConfig));
          },
          hostedRefresh: (() => {
            let refresh: import('@lobstah/core').HostedRefresh | undefined;
            return async () => {
              const { hostedRefresh, openChannel } = await import('./wharf-channel.js');
              const config = loadConfig();
              for (const s of backendScopes(config)) if (s.kind === 'wharf') openChannel(s);
              await refreshHostedViews(config, refresh ??= hostedRefresh());
            };
          })(),
          hostedPoll: async () => {
            await hostedBroker?.broker.poll();
            await (await import('./wharf-cards.js')).publishBoatCards(Date.now(), console.log);
          },
          idleTraps: createIdleTrapWatch(),
          prQuestions: createPrQuestionWatch(),
          trapPanes: createTrapPaneWatch(),
          trapStarts: createTrapDispatchScheduler(),
          culler: backgroundCuller,
          choreWorktrees: createChoreWorktreeHooks(),
          prWatches: (now, log) => {
            syncPrWatches(now);
            observeWaitedPrs({ everySecs: pollSecs(), now });
            finishResolvedWaits(log);
            deliverPrRepairs(log, loadConfig().watch.maxForksPerCycle);
            mergeRequestedPrs(log);
            mergeRequestedStacks(log);
            stampRepairerBeat(now);
          },
          todoFiring: createTodoFiring(),
          runCleanup: createRunCleanup(),
          codexServerWatch: createCodexServerWatch(),
          codexClaimWatch: createCodexClaimWatch(),
          codexTrapWatch: createCodexTrapWatch(),
          usageLimits: createUsageLimitWatch(),
          turnWaits: createTurnWaits().pass,
          codexHookWatch: createCodexHookWatch(),
        });
      } else await runPickup(pos[0] === 'once' ? 'once' : 'daemon', { glassRunning: async () => !!(await probeGlass(glassPort())) });
      break;
    }
    case 'pet': {
      if (pos[0] === 'install') {
        const res = installPet({ binary: opt('--binary') });
        console.log(toonKV({ pet: 'installed', binary: res.binary, source: res.source, version: res.version, file: res.file, loaded: res.loaded, detail: res.detail, ...(res.warning ? { warning: res.warning } : {}) }));
        break;
      }
      if (pos[0] === 'uninstall') {
        const res = uninstallPet();
        console.log(toonKV({ pet: 'uninstalled', file: res.file, removed: res.removed }));
        break;
      }
      throw new UsageError(`pet requires a subverb: install | uninstall\n\n${usageFor('pet')!}`);
    }
    case 'glass': {
      readGlassState();
      const requestedPort = opt('--port') === undefined ? undefined : Number(opt('--port'));
      if (requestedPort !== undefined && (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535)) {
        throw new UsageError('glass --port must be an integer from 1 to 65535');
      }
      if (pos[0] === 'stop') {
        const stopped = await stopGlass();
        console.log(toonKV({ glass: stopped.stopped ? 'stopped' : 'not running', ...stopped }));
        break;
      }
      if (pos[0] === 'status') {
        const status = await glassStatus(requestedPort ?? glassPort());
        console.log(
          toonKV({
            glass: status.info ? 'running' : 'stopped',
            port: status.port,
            ...(status.info ? { ...(status.info.pid ? { pid: status.info.pid } : {}), version: status.info.version } : {}),
            ...(status.info && status.info.version !== lobstahVersion() ? { stale: `CLI is v${lobstahVersion()}: run lobstah glass restart` } : {}),
          }),
        );
        break;
      }
      if (pos[0] === 'deliver') {
        const { deliverPending } = await import('./glass-submissions.js');
        await deliverPending((status) => process.stdout.write(`${JSON.stringify(status)}\n`));
        break;
      }
      const port = requestedPort ?? glassPort();
      if (pos[0] === 'show') {
        const hash = pos[1] ?? '';
        if (!validShowHash(hash) || pos.length > 2) {
          throw new UsageError('glass show takes one hash: #<tab>, #decision/<key>, or #report/<key>');
        }
        const shown = await requestShow(port, hash, 2000, has('--app'));
        if (has('--json')) console.log(JSON.stringify(shown));
        else
          console.log(
            toonKV(
              shown.delivered
                ? { shown: hash || '(as it is)', page: shown.page, host: shown.host, visible: shown.visible, seenAgo: `${Math.round((shown.seenAgoMs ?? 0) / 1000)}s` }
                : { shown: 'no — no glass page was seen recently', glass: glassUrl(port) },
            ),
          );
        break;
      }
      if (pos[0] === 'restart') {
        if (serviceInstalled('glass')) {
          const before = await probeGlass(port);
          const res = restartService('glass');
          if (!res.ok) throw new Error(`\`${res.command}\` failed: ${res.out || 'no output'}`);
          const deadline = Date.now() + RESTART_WAIT_MS;
          let info = await probeGlass(port);
          while (Date.now() < deadline && (!info || (before?.pid !== undefined && info.pid === before.pid))) {
            await new Promise((r) => setTimeout(r, 250));
            info = await probeGlass(port);
          }
          const fresh = info && !(before?.pid !== undefined && info.pid === before.pid);
          console.log(
            toonKV({
              service: 'glass',
              restarted: res.command,
              ...(fresh
                ? { glass: glassUrl(port), running: `v${info!.version}` }
                : { glass: `${glassUrl(port)} not answering within ${RESTART_WAIT_MS / 1000}s` }),
            }),
          );
          if (!fresh) process.exitCode = 1;
          break;
        }
        const detached = readGlassState();
        if (!detached) {
          throw new Error(
            `${restartRefusal({ kind: 'glass', installed: false, active: 0, force: false })}, or start a detached glass with \`lobstah glass --detach\``,
          );
        }
        await stopGlass();
        const { info } = await startDetachedGlass(detached.port);
        console.log(toonKV({ glass: glassUrl(detached.port), restarted: 'detached (stop, then --detach)', running: `v${info.version}` }));
        break;
      }
      if (pos[0] === 'install') {
        const res = installService('glass', port);
        console.log(toonKV({ service: 'glass', ...res }));
        break;
      }
      if (pos[0] === 'uninstall') {
        const res = uninstallService('glass');
        console.log(toonKV({ service: 'glass', ...res }));
        break;
      }
      if (has('--detach')) {
        const refreshed = await refreshStaleGlass();
        const { info, already } = await startDetachedGlass(port);
        console.log(toonKV({ ...glassLines(port, info, already && !refreshed), ...(refreshed ? { restarted: `v${refreshed.from} → v${refreshed.to}` } : {}) }));
        break;
      }
      const existing = await probeGlass(port);
      if (existing) {
        console.log(toonKV(glassLines(port, existing, true)));
        break;
      }
      const server = serveGlass(port);
      await new Promise<void>((resolve, reject) => {
        server.once('listening', () => resolve());
        server.once('error', reject);
      });
      console.log(
        toonKV({
          glass: glassUrl(port),
          mode: 'read-only — looking consumes nothing',
          stop: 'ctrl-c',
        }),
      );
      return;
    }
    case 'doctor': {
      const rows = await runDoctor();
      console.log(toonTable('doctor', rows as unknown as Array<Record<string, unknown>>, ['check', 'status', 'detail']));
      if (rows.some((r) => r.status === 'fail')) process.exitCode = 1;
      break;
    }
    case 'upgrade': {
      const { gatherUpgradeFacts, upgradeDeps, upgradeLobstah } = await import('./upgrade.js');
      const scriptPath = process.argv[1] ?? '';
      if (has('--codex-plugin')) {
        const { codexPluginInstallCommands } = await import('./codex-plugin-install.js');
        const commands = codexPluginInstallCommands(lobstahVersion());
        if (!commands) throw new Error('Codex is not installed. Install Codex, then run `lobstah upgrade --codex-plugin`.');
        for (const command of commands) {
          if (has('--dry-run')) console.log([command.file, ...command.args].join(' '));
          else if (!await upgradeDeps(scriptPath).run(command)) {
            process.exitCode = 1;
            break;
          }
        }
        break;
      }
      const facts = gatherUpgradeFacts({ scriptPath, cliVersion: lobstahVersion(), force: has('--force') });
      const report = await upgradeLobstah(facts, { dryRun: has('--dry-run') }, upgradeDeps(scriptPath));
      console.log(report.lines.join('\n'));
      if (report.failed) process.exitCode = 1;
      break;
    }
    case 'repos': {
      if (pos[0] === 'add') {
        const target = pos[1];
        if (!target) throw new Error('repos add requires a path');
        const detected = detectRepo(target);
        if (!detected) throw new Error(`${target} is not the root of a git repository`);
        const key = opt('--key') ?? detected.key;
        if (configuredRepoKeys().has(key)) throw new Error(`repos.${key} already configured — edit ${configPath()} directly`);
        appendRepoBlock({ ...detected, key }, { pickup: has('--pickup') });
        console.log(toonKV({ key, path: detected.path, trunk: detected.trunk, origin: detected.origin, pickup: has('--pickup') }));
        break;
      }
      const repos = loadConfig().repos;
      const rows = Object.entries(repos).map(([key, r]) => ({
        key,
        path: r.path,
        trunk: r.trunk,
        pickup: r.pickup ?? false,
        exists: fs.existsSync(r.path),
      }));
      console.log(toonTable('repos', rows, ['key', 'path', 'trunk', 'pickup', 'exists']));
      break;
    }
    case 'version': {
      console.log(lobstahVersion());
      break;
    }
    case 'telemetry': {
      console.log(telemetryCommand(pos[0] ?? 'status', { json: has('--json') }));
      break;
    }
    case 'watch': {
      const sub = pos[0];
      if (sub === 'check-pr') {
        const ref = pos[1];
        if (!ref) throw new Error('watch check-pr requires pr:<owner>/<repo>#<n>');
        console.log(runPrCheck(ref, opt('--cursor'), opt('--for')));
        break;
      }
      if (sub === 'add') {
        const key = pos[1];
        const check = opt('--check');
        const forId = opt('--for');
        const every = opt('--every');
        const prRef = !check && key ? parsePrRef(key) : undefined;
        if (prRef) {
          const w = addPrWatch(prRef, { forId, everySecs: every ? Number(every) : undefined });
          console.log(toonKV({ key: w.key, owner: w.owner, cursor: w.cursor, registered: true }));
          console.log(
            toonHelp([
              w.owner === 'man'
                ? 'lobstah man wait   (its events wake you)'
                : 'lobstah catch ' + forId + '   (the pr object once observed; CI-fix continuations need `lobstah pick`)',
              'lobstah watch   (list watches)',
            ]),
          );
          break;
        }
        if (!key || !check) throw new Error('watch add requires a key and --check <command>');
        const w = addWatch(key, check, {
          owner: forId ? `dispatch:${forId}` : 'man',
          cursor: opt('--cursor'),
          everySecs: every ? Number(every) : undefined,
          brief: opt('--brief'),
          stream: opt('--stream'),
        });
        console.log(toonKV({ key: w.key, owner: w.owner, cursor: w.cursor, registered: true }));
        console.log(
          toonHelp(
            w.owner === 'man'
              ? ['lobstah man wait   (its events wake you)', 'lobstah watch   (list watches)']
              : ['lobstah watch   (list watches; events fork the owning chain)'],
          ),
        );
        break;
      }
      if (sub === 'backfill') {
        const apply = has('--apply');
        const rows = backfillPrWatches({ apply });
        console.log(
          toonTable(
            'backfill',
            rows.map((r) => ({ ...r })),
            rows.some((r) => r.error) ? ['key', 'action', 'owner', 'error'] : ['key', 'action', 'owner'],
          ),
        );
        console.log(
          toonKV({
            applied: apply,
            register: rows.filter((r) => r.action === 'register').length,
            retire: rows.filter((r) => r.action === 'retire').length,
            title: rows.filter((r) => r.action === 'title' && !r.error).length,
          }),
        );
        if (!apply && rows.length > 0) console.log('dry run — pass --apply to write');
        break;
      }
      if (sub === 'hold') {
        const raw = pos[1];
        if (!raw) throw new Error('watch hold requires a key');
        const key = parsePrRef(raw)?.key ?? raw;
        const forId = opt('--for');
        if (forId) findLane(forId);
        const w = holdWatch(key, new Date(), {
          reason: forId ? `held for dispatch ${forId.slice(0, 8)}` : 'held by `lobstah watch hold`',
          ...(forId ? { forId } : {}),
          by: forId ? `dispatch:${forId.slice(0, 8)}` : 'hold',
        });
        if (!w) throw new Error(`no watch ${key} (\`lobstah watch\` lists them)`);
        console.log(toonKV({ key: w.key, heldAt: w.heldAt, reason: w.heldReason, ...(w.heldFor ? { until: `dispatch ${w.heldFor} ends` } : {}) }));
        console.log(toonHelp([`lobstah watch release ${w.key}   (end the hold)`]));
        break;
      }
      if (sub === 'release') {
        const key = pos[1];
        if (!key && !has('--all')) throw new Error('watch release requires a key or --all');
        const released = releaseHeldWatches(has('--all') ? undefined : key);
        const resumed = resetRepairStreaks(has('--all') ? undefined : key);
        const { readWorkerHolds, repairHold } = await import('./repair-holds.js');
        const workers = readWorkerHolds(), records = readPrs();
        const held = records.filter((pr) => has('--all') || pr.key === key).flatMap((pr) => {
          const hold = repairHold(pr, records, workers);
          return hold ? [`${pr.key}: ${hold.reason}`] : [];
        });
        console.log(toonKV({ released: released.length, ...(resumed.length ? { repairsResumed: resumed.join(', ') } : {}),
          ...(held.length ? { repairsHeld: held.join('; ') } : {}) }));
        break;
      }
      if (sub === 'rm') {
        const key = pos[1];
        if (!key) throw new Error('watch rm requires a key');
        const prRef = parsePrRef(key);
        if (prRef) {
          const { removed, stale } = removePrWatch(prRef);
          const recordCleared = !removed && clearUntrackedPrRecord(prRef.key);
          console.log(toonKV({ key: prRef.key, removed, ...(recordCleared ? { recordCleared } : {}) }));
          if (stale) console.log(`warning: could not refresh ${prRef.key} before removing its watch; its record may be stale (${stale})`);
          break;
        }
        console.log(toonKV({ key, removed: removeWatch(key) }));
        break;
      }
      const rows = listWatches().map((w) => ({
        key: w.key,
        owner: w.owner,
        cursor: w.cursor,
        pending: readWatchEvents(w.key).length - w.seen,
        lastChecked: w.lastCheckedAt ?? '-',
        held: w.heldAt ? `held: ${w.heldReason ?? 'held'}` : '',
        error: watchErrorCell(w),
      }));
      console.log(toonTable('watches', rows, ['key', 'owner', 'cursor', 'pending', 'lastChecked', 'held', 'error']));
      break;
    }
    case 'init': {
      if (!fs.existsSync(configPath())) {
        const exampleRepo = has('--scan')
          ? ''
          : `# [repos.example]
# path  = "~/src/example"
# trunk = "main"
# origin = "git@github.com:you/example.git"
# setup  = ["pnpm install"]
# pickup = true   # opt into [pickup.github] multi-repo tracker pickup

`;
        fs.writeFileSync(
          configPath(),
          `# lobstah workspace definitions — the descriptor's repo key resolves here.
# Top-level keys must come before any [section].

${exampleRepo}[harness]
default = "claude"

[limits]
# Headless daemon runners only; trap catches do not use these slots.
maxConcurrent      = 2
choreConcurrent    = 1
wedgeThresholdSecs = 600
maxRestartAttempts = 2
wallClockSecs      = 3600

# [hooks.notify]
# command = 'ntfy pub my-topic "$LOBSTAH_VERB $LOBSTAH_ID: $LOBSTAH_NOTE"'
# verbs   = ["needs-decision", "blocked", "paused", "done", "failed"]   # the default
`,
        );
      }

      const added: string[] = [];
      const unmarked: string[] = [];
      const skipped: string[] = [];
      if (has('--scan')) {
        const roots = pos;
        if (roots.length === 0) throw new Error('--scan requires at least one directory');
        const known = configuredRepoPaths();
        const pickup = has('--pickup');
        for (const repo of scanForRepos(roots)) {
          const taken = known.get(repo.key);
          if (taken !== undefined) {
            const expandedPath = (p: string) => path.resolve(p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
            const anotherRepoHasKey = expandedPath(taken) !== expandedPath(repo.path);
            if (anotherRepoHasKey) skipped.push(`${repo.path} (key "${repo.key}" is taken; lobstah repos add ${repo.path} --key <other-name>)`);
            continue;
          }
          known.set(repo.key, repo.path);
          appendRepoBlock(repo, { pickup });
          added.push(repo.key);
          if (!pickup) unmarked.push(repo.key);
        }
      }
      let reference = 'https://github.com/aequitas-labs/lobstah/blob/main/docs/configuration.md';
      try {
        const local = fileURLToPath(new URL('../docs/configuration.md', import.meta.url));
        if (fs.existsSync(local)) reference = local;
      } catch {
      }
      console.log(
        toonKV({
          home: path.dirname(configPath()),
          config: configPath(),
          ...(added.length > 0 ? { added: added.join(', ') } : {}),
          ...(skipped.length > 0 ? { skipped: skipped.join('; ') } : {}),
          ...(unmarked.length > 0 ? { note: `none marked pickable — set pickup = true in each [repos.<key>] block to opt in` } : {}),
          reference,
          initialized: true,
        }),
      );
      console.log(toonHelp(['lobstah permissions apply   (add lobstah\'s auto-mode profile to your Claude Code settings; shows the diff and asks)']));
      await (await import('./codex-hook-autotrust.js')).promptTrustHooksOnUpgrade();
      break;
    }
    case 'setup': {
      if (pos[0] !== 'reviews') throw new UsageError(usageFor('setup')!);
      const { setupReviews } = await import('./reviews-setup.js');
      await setupReviews(opt('--identity'));
      break;
    }
    case '__upgrade-restart': {
      await (await import('./automatic-upgrade.js')).restartAutomaticUpgradeDaemon();
      break;
    }
    case '__heavy-push': {
      if (has('--probe')) break;
      const { heavyPushHook } = await import('./heavy.js');
      await heavyPushHook(pos);
      break;
    }
    case '__cull': {
      await runCullWorker();
      break;
    }
    case '__pool-warm': {
      if (!pos[0]) throw new Error('__pool-warm requires the pool name');
      const { runPoolWarm } = await import('@lobstah/runner');
      runPoolWarm(pos[0]);
      break;
    }
    case '__runner': {
      if (!pos[0]) throw new Error('__runner requires the active dispatch directory');
      const { runRunner } = await import('@lobstah/runner');
      runRunner(pos[0], pos[1]);
      break;
    }
    case '--version':
    case '-v':
      console.log(lobstahVersion());
      break;
    case undefined: {
      console.log(`lobstah ${lobstahVersion()} — supervision for coding agents (home: ${lobstahHome()})`);
      console.log('');
      console.log(renderTend(buildTendReport()));
      const reviews = statusReviewRows();
      if (reviews.length > 0) console.log(toonTable('reviews', reviews, ['key', 'state', 'execution', 'attempts', 'nextRetry', 'reason']));
      console.log('');
      console.log(
        toonHelp([
          'lobstah dispatch --repo <key> --brief-text "<brief>"   queue work',
          'lobstah status <id>                                    one dispatch',
          'lobstah man tend                                       full fleet pass',
          'lobstah help                                           every command',
        ]),
      );
      break;
    }
    case '--help':
    case 'help':
      console.log(HELP);
      break;
    default:
      throw new UsageError(`unknown command "${cmd}" — run \`lobstah help\``);
  }
}

mainCli().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  const [first, ...rest] = msg.split('\n');
  if (process.argv[2] === 'hook') {
    recordHookFailure(process.argv.slice(3), first ?? '');
    process.stderr.write(`lobstah hook ${process.argv[3] ?? ''}: ${first} (ignored; \`lobstah doctor\` shows it)\n`);
    process.exit(0);
  }
  console.log(toonKV({ error: first }));
  if (rest.length > 0) console.log(rest.join('\n').trimStart());
  process.exit(err instanceof UsageError ? USAGE_MISTAKE_EXIT_CODE : 1);
});
