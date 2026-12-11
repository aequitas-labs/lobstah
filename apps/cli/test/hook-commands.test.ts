import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { enqueue, ensureLayout, listNotices, postNotice, readBeat, readTrap, readHelm, sendTrapMessage, signOnTrap, takeHelm,
  noticeDispatchProgress, recordCodexIdleWake, unseenNotices, expectReply, claimNext, appendStatus, laneDirs, statusPath, trapWorkingStop, baitBrief, askDecision } from '@lobstah/core';
import { DEFAULT_HELM, recordHelmPass } from '@lobstah/core';
import { buildTendReport, renderTend } from '../src/tend.js';
import { removeTempDir } from '../../../test/temp-dir.js';
import {
  charter,
  DISPATCH_UNBLOCKED_RULE,
  FILE_REPORT_RULE,
  CARD_RULE,
  HELM_REMINDER,
  HELM_STOP_REMINDER,
  RUN_CARD_RULE,
  REVIEW_DRAFT_RULE,
  DOCUMENT_REVIEW_RULE,
  PARKED_TODO_RULE,
  TODO_COMMITMENT_RULE,
  WITHDRAW_CARD_RULE,
} from '../src/charter.js';
import { attentionNow } from '@lobstah/supervisor';
import { DEFAULT_WAIT, IdleWait } from '@lobstah/core';

const cli = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const HELM = 'helm-session';
const NOBODY = 'no-role-session';
let home: string;

const hook = (args: string[], input: Record<string, unknown>) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('CODEX')));
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: home,
    encoding: 'utf8',
    env: { ...env, LOBSTAH_HOME: home },
    input: JSON.stringify({ cwd: home, ...input }),
    timeout: 20_000,
  });
};

function trap(session: string, harness: 'claude' | 'codex' = 'codex'): string {
  const worktree = path.join(home, `wt-${session}`);
  fs.mkdirSync(worktree, { recursive: true });
  const signed = signOnTrap({ sessionId: session, harness, repo: 'web', worktree, cwd: worktree, ttlMs: 60_000 });
  if (!('ok' in signed)) throw new Error('unexpected hold');
  return signed.ok.trapId;
}

const PAIRS = {
  'session-start': [['hook', 'session-start'], ['man', 'brief']],
  stop: [['hook', 'stop'], ['man', 'haul']],
  'post-tool-use': [['hook', 'post-tool-use'], ['soak', 'beat']],
  'session-end': [['hook', 'session-end'], ['stow', '--quiet']],
} as const;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-hook-cmds-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  recordHelmPass('fleet', DEFAULT_HELM);
  fs.writeFileSync(path.join(home, 'config.toml'), '[helm]\narmGraceSecs = 0.2\n');
});
afterEach(() => {
  delete process.env.LOBSTAH_HOME;
  removeTempDir(home);
});

describe('lobstah hook session-start (alias: man brief)', () => {
  it('shows the Claude response model at sign-on and in tend when hook metadata omits it', () => {
    const session = '19a4f6e4-1341-492c-86a2-0d9261f5c632';
    const transcript = path.join(home, 'claude.jsonl');
    fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', sessionId: session, message: { model: 'claude-opus-5-5' } }) + '\n');
    const result = hook(['hook', 'pre-tool-use'], { session_id: session, transcript_path: transcript, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'lobstah soak' } });
    expect(result.status, result.stderr).toBe(0);
    const id = trap(session, 'claude');
    expect(readTrap(id)?.model).toBe('claude-opus-5-5');
    expect(listNotices().find(notice => notice.kind === 'trap-signed-on')?.text).toContain('claude · claude-opus-5-5');
    expect(buildTendReport().traps.find(row => row.trap === `wt:${id}`)?.worker).toBe('claude · claude-opus-5-5');
    fs.appendFileSync(transcript, JSON.stringify({ type: 'assistant', sessionId: session, message: { model: 'claude-fable-5-2' } }) + '\n');
    expect(hook(['hook', 'post-tool-use'], { session_id: session, transcript_path: transcript, hook_event_name: 'PostToolUse' }).status).toBe(0);
    expect(buildTendReport().traps.find(row => row.trap === `wt:${id}`)?.worker).toBe('claude · claude-fable-5-2');
  });
  for (const [label, args] of [['hook session-start', PAIRS['session-start'][0]], ['man brief', PAIRS['session-start'][1]]] as const) {
    it(`${label}: the helm, a trap, and a session with neither role each get their brief`, () => {
      takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
      trap('trap-session');
      const brief = (session: string) => {
        const res = hook([...args], { session_id: session, hook_event_name: 'SessionStart' });
        expect(res.status, res.stderr).toBe(0);
        return (JSON.parse(res.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
      };
      expect(brief(HELM)).toContain('you hold the helm for grounds "home"');
      expect(brief('trap-session')).toContain('this session mans trap');
      expect(brief(NOBODY)).toContain(`lobstah: session id ${NOBODY}.`);
    });
  }
});

describe('lobstah hook user-prompt-submit', () => {
  it('resets only the prompted helm or trap session; other sessions stay inert', () => {
    takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000 });
    trap('prompted-trap');
    for (const session of [HELM, 'prompted-trap']) {
      for (let i = 0; i < 7; i++) new IdleWait(session, DEFAULT_WAIT, undefined, 0).timedOut(14_400_000);
    }
    for (const session of [HELM, 'prompted-trap']) {
      expect(new IdleWait(session, DEFAULT_WAIT).timeoutSecs).toBe(14400);
      expect(hook(['hook', 'user-prompt-submit'], { session_id: session }).status).toBe(0);
      expect(new IdleWait(session, DEFAULT_WAIT).timeoutSecs).toBe(900);
    }
    const before = fs.readdirSync(path.join(home, 'wait-backoff')).sort();
    expect(hook(['hook', 'user-prompt-submit'], { session_id: NOBODY }).status).toBe(0);
    expect(fs.readdirSync(path.join(home, 'wait-backoff')).sort()).toEqual(before);
  });
  for (const role of ['helm', 'trap'] as const) {
    it(`a finished background task keeps the ${role}'s backoff; quiet cycles double; a person's prompt resets`, () => {
      takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000 });
      trap('quiet-trap');
      const notice = (id: string) =>
        `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_01</tool-use-id>\n<output-file>/tmp/tasks/${id}.output</output-file>\n` +
        `<status>failed</status>\n<summary>Background command "Re-arm the watcher" failed with exit code 3</summary>\n</task-notification>`;
      const session = role === 'helm' ? HELM : 'quiet-trap';
      const timeouts: number[] = [];
      for (let i = 0; i < 5; i++) {
        const wait = new IdleWait(session, DEFAULT_WAIT, undefined, 0);
        timeouts.push(wait.timeoutSecs);
        wait.timedOut(wait.timeoutSecs * 1000);
        expect(hook(['hook', 'user-prompt-submit'], { session_id: session, hook_event_name: 'UserPromptSubmit', prompt: notice(`b${i}`) }).status).toBe(0);
      }
      expect(timeouts).toEqual([900, 900, 900, 1800, 3600]);
      const wrapped = `<system-reminder>\nAn automated background-task event.\n</system-reminder>\n${notice('w')}`;
      expect(hook(['hook', 'user-prompt-submit'], { session_id: session, prompt: wrapped }).status).toBe(0);
      expect(new IdleWait(session, DEFAULT_WAIT).timeoutSecs).toBe(7200);
      expect(hook(['hook', 'user-prompt-submit'], { session_id: session, prompt: 'what is the fleet doing?' }).status).toBe(0);
      expect(new IdleWait(session, DEFAULT_WAIT).timeoutSecs).toBe(900);
    }, 30_000);
  }

  for (const harness of ['claude', 'codex'] as const) {
    it(`${harness}: captures only observed fields on hooks for both registered roles`, () => {
      takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: [] }, ttlMs: 60_000, identity: { harness } });
      const id = trap('trap-session', harness);
      for (const session of [HELM, 'trap-session']) {
        const r = hook(['hook', 'user-prompt-submit'], { session_id: session, hook_event_name: 'UserPromptSubmit', model: 'custom/local-model', permission_mode: 'plan', effort: 'high', prompt: 'do not save', env: { token: 'secret' } });
        expect(r.status, r.stderr).toBe(0);
      }
      expect(readHelm('fleet')).toMatchObject({ model: 'custom/local-model', config: { effort: null, permissionMode: 'plan' } });
      expect(readTrap(id)).toMatchObject({ model: 'custom/local-model', config: { effort: null, permissionMode: 'plan' } });
      expect(fs.readFileSync(path.join(home, 'session-workers', `${HELM}.json`), 'utf8')).not.toMatch(/do not save|secret|token|high/);
    });
  }
  for (const harness of ['claude', 'codex'] as const) {
    it(`${harness}: adds the card reminder each turn for the helm, but not traps or other sessions`, () => {
      takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness } });
      trap('trap-session', harness);
      for (const prompt of ['First turn', 'Another turn']) {
        const res = hook(['hook', 'user-prompt-submit'], { session_id: HELM, hook_event_name: 'UserPromptSubmit', prompt });
        expect(res.status, res.stderr).toBe(0);
        const context = JSON.parse(res.stdout).hookSpecificOutput;
        expect(context.hookEventName).toBe('UserPromptSubmit');
        expect(context.additionalContext).toContain(HELM_REMINDER);
        expect(context.additionalContext).toContain(CARD_RULE);
        expect(context.additionalContext.includes('First message of the day')).toBe(prompt === 'First turn');
        expect(context.prompt).toBeUndefined();
      }
      for (const session of ['trap-session', NOBODY]) {
        const res = hook(['hook', 'user-prompt-submit'], { session_id: session, hook_event_name: 'UserPromptSubmit', prompt: 'A question?' });
        expect(res.status, res.stderr).toBe(0);
        expect(res.stdout).toBe('');
      }
    });
  }

  it("the day's goals prompt waits for the person's first message: a task notification neither gets it nor uses it up", () => {
    takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
    const notice = `<task-notification>\n<task-id>b1</task-id>\n<status>failed</status>\n<summary>Background command "man wait" failed with exit code 3</summary>\n</task-notification>`;
    const turn = (prompt: string) => {
      const res = hook(['hook', 'user-prompt-submit'], { session_id: HELM, hook_event_name: 'UserPromptSubmit', prompt });
      expect(res.status, res.stderr).toBe(0);
      return JSON.parse(res.stdout).hookSpecificOutput.additionalContext as string;
    };
    const goalsDir = path.join(home, 'goals');
    const claimed = () => (fs.existsSync(goalsDir) ? fs.readdirSync(goalsDir, { recursive: true }).filter((f) => String(f).endsWith('.md')) : []);
    for (const prompt of [notice, `<system-reminder>\nautomated\n</system-reminder>\n${notice}`]) {
      const context = turn(prompt);
      expect(context).toContain(HELM_REMINDER);
      expect(context).not.toContain('First message of the day');
      expect(claimed()).toEqual([]);
    }
    expect(turn('good morning')).toContain('First message of the day');
    expect(claimed()).toHaveLength(1);
    expect(turn(notice)).not.toContain('First message of the day');
    expect(turn('next')).not.toContain('First message of the day');
  });

  it('tells the helm, in its charter Role and both man skills, to file its own pages with man file', () => {
    expect(charter({ name: 'fleet', repos: ['web'] }).split('Role:')[1]?.split('Fences:')[0]).toContain(FILE_REPORT_RULE);
    for (const plugin of ['claude-code', 'codex']) {
      const skill = fs.readFileSync(fileURLToPath(new URL(`../../../plugins/${plugin}/skills/man/SKILL.md`, import.meta.url)), 'utf8');
      expect(skill).toContain(FILE_REPORT_RULE);
      expect(skill.split('## Working set')[1]?.split('## Rules')[0]).toContain('lobstah man file <file.md> [--attach <img>] [--title <t>]');
    }
  });

  it('the charter Role and both man skills carry the keep-work-moving, nothing-stalls, todo and withdraw rules', () => {
    const role = charter({ name: 'fleet', repos: ['web'] }).split('Role:')[1]?.split('Fences:')[0];
    for (const rule of [DISPATCH_UNBLOCKED_RULE, PARKED_TODO_RULE, TODO_COMMITMENT_RULE, WITHDRAW_CARD_RULE]) {
      expect(role).toContain(rule);
      for (const plugin of ['claude-code', 'codex']) {
        expect(fs.readFileSync(fileURLToPath(new URL(`../../../plugins/${plugin}/skills/man/SKILL.md`, import.meta.url)), 'utf8')).toContain(rule);
      }
    }
  });

  it('includes the same reminder in the helm charter Role section', () => {
    expect(charter({ name: 'fleet', repos: ['web'] }).split('Role:')[1]?.split('Fences:')[0]).toContain(HELM_REMINDER);
    expect(CARD_RULE).toBe('Every question, choice or action for the human (answer, approve, review, run a command, click, sign in, test) goes on a card, with exact steps and any command in the card. Saying it in chat too is fine; chat alone is not. When a card is answered, act on it in the same turn or put the follow-up on a todo.');
    expect(HELM_REMINDER).toContain(CARD_RULE);
    expect(HELM_REMINDER).toContain(RUN_CARD_RULE);
    expect(HELM_STOP_REMINDER).toBe('If this reply requires human action, put it on a card.');
    expect(HELM_REMINDER).not.toContain(REVIEW_DRAFT_RULE);
    expect(HELM_STOP_REMINDER).not.toContain(REVIEW_DRAFT_RULE);
    expect(charter({ name: 'fleet', repos: ['web'] }).split(REVIEW_DRAFT_RULE)).toHaveLength(2);
    expect(HELM_REMINDER).not.toContain(DOCUMENT_REVIEW_RULE);
    expect(charter({ name: 'fleet', repos: ['web'] }).split(DOCUMENT_REVIEW_RULE)).toHaveLength(2);
    expect(charter({ name: 'fleet', repos: ['web'] }).split(CARD_RULE)).toHaveLength(2);
    expect(charter({ name: 'fleet', repos: ['web'] })).not.toContain('any question or choice for the human');
  });
});

describe('lobstah hook stop (alias: man haul)', () => {
  for (const harness of ['claude', 'codex'] as const) {
    for (const blocking of [false, true]) {
      it(`${harness}: swaps the card reminder for an uncarded chat question on a ${blocking ? 'blocking' : 'quiet'} Stop`, () => {
        takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness } });
        if (blocking) {
          enqueue({ id: 'question-work', repo: 'web', brief: 'b' });
          claimNext('work');
          appendStatus('question-work', 'work', 'needs-decision', 'Choose a release');
        }
        const startedAt = Date.now() - 2000;
        const transcript = path.join(home, 'transcript.jsonl');
        const assistant = (text: string, timestamp: number) => harness === 'claude'
          ? { type: 'assistant', sessionId: HELM, timestamp: new Date(timestamp).toISOString(), message: { content: [{ type: 'text', text }] } }
          : { type: 'response_item', timestamp: new Date(timestamp).toISOString(), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } };
        const writeReply = (text: string) => fs.writeFileSync(transcript, [assistant('I will inspect this.', startedAt), assistant(text, startedAt + 1000)].map((record) => JSON.stringify(record)).join('\n'));
        const stop = (): string => {
          const result = hook(['hook', 'stop', '--timeout', '0'], { session_id: HELM, transcript_path: transcript });
          expect(result.status, result.stderr).toBe(0);
          const output = JSON.parse(result.stdout);
          if (harness === 'claude') expect(output.decision).toBe(blocking ? 'block' : undefined);
          return output.reason ?? output.systemMessage;
        };
        const uncardedAskLine = 'You may have posted a question without a card: "Want me to send a trap to add that?" — use lobstah man ask.';
        writeReply('The fix is ready. Want me to send a trap to add that?');
        const askedStop: string = stop();
        expect(askedStop.split('\n').at(-1)).toBe(uncardedAskLine);
        expect(askedStop).not.toContain(HELM_STOP_REMINDER);
        askDecision({ title: 'An old card', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt - 1000), maxBytes: 1024 });
        askDecision({ title: 'A worker card', askedBy: 'worker', grounds: 'fleet', maxBytes: 1024 });
        expect(stop()).toContain(uncardedAskLine);
        writeReply('The fix is ready.');
        const quietStop: string = stop();
        expect(quietStop.split('\n').at(-1)).toBe(HELM_STOP_REMINDER);
        expect(quietStop).not.toContain('without a card');
        writeReply('Should I send it?');
        askDecision({ title: 'Send the trap', askedBy: 'helm', grounds: 'fleet', now: new Date(startedAt + 500), maxBytes: 1024 });
        expect(stop().split('\n').at(-1)).toBe(HELM_STOP_REMINDER);
      }, 20_000);
    }
  }

  it('lists a pause once, scopes it to the helm, and leaves the full roster in tend', () => {
    takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
    for (const [id, repo] of [['pause', 'web'], ['foreign', 'other']]) {
      enqueue({ id, repo, brief: 'b' }); claimNext('work');
      appendStatus(id, 'work', 'paused', `${id} note`, '2026-10-01T00:00:00Z', { waitingOn: 'external' });
    }
    const stopped = hook(['hook', 'stop'], { session_id: HELM });
    expect(stopped.status, stopped.stderr).toBe(0);
    const reason = JSON.parse(stopped.stdout).reason;
    expect(reason).toMatch(/paused pause · waiting on external for \S+ — pause note/);
    expect(reason).not.toContain('foreign note');
    expect(reason).not.toContain('repo-traps[');
    expect(reason).not.toContain('traps[');
    expect(JSON.parse(hook(['hook', 'stop'], { session_id: HELM }).stdout).reason ?? '').not.toContain('pause note');
    expect(renderTend(buildTendReport())).toContain('pause note');
    appendStatus('pause', 'work', 'working', 'resumed');
    expect(hook(['hook', 'stop'], { session_id: HELM }).stdout).not.toContain('pause note');
  });

  it('prints one line for a trap state change, including a quiet sign-off, then stays quiet', () => {
    takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
    postNotice({ kind: 'trap-stowed', text: 'trap web · amber-gull signed off' });
    const first = JSON.parse(hook(['hook', 'stop'], { session_id: HELM }).stdout).reason as string;
    const changeLines = first.split('\n').filter((line) => line.includes('trap-stowed'));
    expect(changeLines).toHaveLength(1);
    expect(changeLines[0]).toContain('amber-gull');
    const second = JSON.parse(hook(['hook', 'stop'], { session_id: HELM }).stdout).reason ?? '';
    expect(second).not.toContain('trap-stowed');
  });

  it('keeps acknowledgements and working reports in the same turn in both trap skills', () => {
    for (const plugin of ['codex', 'claude-code']) {
      const text = fs.readFileSync(new URL(`../../../plugins/${plugin}/skills/trap/SKILL.md`, import.meta.url), 'utf8');
      expect(text).toContain('continue the task in the same turn');
      expect(text).not.toContain('after every completion or report, end your turn');
    }
  });

  it('keeps the human-wait rule in bait and both plugins, and pause triage in the charter', () => {
    const rule = 'Waiting on a human is `needs-decision` with the question or the thing to look at, never `paused`.';
    expect(baitBrief('job', { repo: 'web', brief: 'work' })).toContain(rule);
    for (const plugin of ['codex', 'claude-code']) {
      for (const skill of ['trap', 'man']) {
        expect(fs.readFileSync(fileURLToPath(new URL(`../../../plugins/${plugin}/skills/${skill}/SKILL.md`, import.meta.url)), 'utf8')).toContain(rule);
      }
    }
    expect(charter({ name: 'fleet', repos: ['web'] })).toContain('Read each pause and decide if the human needs to act.');
  });

  for (const harness of ['claude', 'codex'] as const) {
    it(`${harness}: working blocks once, then passes without an arm/park loop`, () => {
      const trapId = trap('working-session', harness);
      const id = '77777777-7777-4777-8777-777777777777';
      enqueue({ id, repo: 'web', brief: 'b' }); claimNext('work');
      fs.writeFileSync(path.join(laneDirs('work').active, id, 'claim.json'), JSON.stringify({ by: `wt:${trapId}`, sessionId: 'working-session', at: new Date().toISOString() }));
      const reg = readTrap(trapId)!;
      fs.writeFileSync(path.join(home, 'soaking', `${trapId}.json`), JSON.stringify({ ...reg, claimed: id }));
      appendStatus(id, 'work', 'working', 'still executing', undefined, undefined, true);
      const first = hook(['hook', 'stop'], { session_id: 'working-session', stop_hook_active: harness === 'codex' });
      expect(first.status, first.stderr).toBe(0);
      expect(JSON.parse(first.stdout).reason).toContain('about to go idle');
      expect(JSON.parse(first.stdout).reason).toContain('waiting on an external await, report paused and name it');
      expect(hook(['hook', 'stop'], { session_id: 'working-session' }).stdout).toBe('');
      expect(hook(['hook', 'stop'], { session_id: 'working-session', stop_hook_active: true }).stdout).toBe('');
    });

  }
  for (const [label, args] of [['hook stop', PAIRS.stop[0]], ['man haul', PAIRS.stop[1]]] as const) {
    it(`${label}: a trap wakes on its message; the helm is asked to arm; neither role is inert`, () => {
      const trapId = trap('trap-session');
      sendTrapMessage(trapId, 'check the fleet', 'helm');
      const woke = hook([...args, '--timeout', '1'], { session_id: 'trap-session', hook_event_name: 'Stop' });
      expect(woke.status, woke.stderr).toBe(0);
      expect(JSON.parse(woke.stdout)).toMatchObject({ decision: 'block' });
      expect(woke.stdout).toContain('check the fleet');

      takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
      enqueue({ id: '99999999-9999-4999-8999-999999999999', repo: 'web', brief: 'b' });
      const helm = hook([...args], { session_id: HELM, hook_event_name: 'Stop' });
      expect(helm.stdout).toContain(`lobstah man wait --session ${HELM}`);

      const none = hook([...args], { session_id: NOBODY, hook_event_name: 'Stop' });
      expect(none.status).toBe(0);
      expect(none.stdout).toBe('');
    });
  }
});

it('idle-working attention appears after Codex recovery in helm Stop, tend and status with the full note', () => {
  const trapId = trap('idle-session');
  const id = '77777777-7777-4777-8777-777777777777';
  enqueue({ id, repo: 'web', brief: 'b' }); claimNext('work');
  fs.writeFileSync(path.join(laneDirs('work').active, id, 'claim.json'), JSON.stringify({ by: `wt:${trapId}`, sessionId: 'idle-session', at: new Date().toISOString() }));
  const reg = { ...readTrap(trapId)!, claimed: id };
  fs.writeFileSync(path.join(home, 'soaking', `${trapId}.json`), JSON.stringify(reg));
  const note = 'Holding both PRs until Chris says the design is settled; full final question?';
  appendStatus(id, 'work', 'working', note, undefined, undefined, true);
  trapWorkingStop(reg, true, Date.now() - 120_000);
  trapWorkingStop(reg, true, Date.now() - 120_000);
  expect(buildTendReport().attention.some(a => a.id === id)).toBe(false);
  recordCodexIdleWake(reg, Date.now() - 60_001);
  takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
  noticeDispatchProgress(); unseenNotices(true);
  const stopped = hook(['hook', 'stop'], { session_id: HELM });
  expect(stopped.status, stopped.stderr).toBe(0);
  expect(stopped.stdout).toContain('idle-while-working');
  expect(stopped.stdout).toContain(note);
  expect(renderTend(buildTendReport())).toContain(note);
  expect(buildTendReport().attention.find((a) => a.id === id)?.verb).toBe('idle-while-working');
  const status = hook(['status', id], {});
  expect(status.status, status.stderr).toBe(0);
  expect(status.stdout).toContain('attention: idle-while-working');
  expect(status.stdout).toContain(note);
  expect(hook(['status'], {}).stdout).toContain('idle-while-working');
  expect(hook(['status', `wt:${trapId}`], {}).stdout).toContain('idle-while-working');
});

it('Stop lists overdue queues and stalls beside send expectations even after the wake was consumed', () => {
  takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
  const queued = '99999999-9999-4999-8999-999999999999';
  enqueue({ id: queued, repo: 'web', brief: 'b', for: 'wt:absent', queuedAt: new Date(Date.now() - 200_000).toISOString() });
  const silent = '88888888-8888-4888-8888-888888888888';
  enqueue({ id: silent, repo: 'web', brief: 'b' });
  expect(claimNext('work', (d) => d.id !== silent)).toBe(silent);
  fs.writeFileSync(statusPath(silent, 'work'), JSON.stringify({ at: new Date(Date.now() - 1300_000).toISOString(), verb: 'working', note: 'old note' }) + '\n');
  expectReply({ dispatchId: queued, lane: 'work', from: HELM, text: 'do it' });
  noticeDispatchProgress(); unseenNotices(true);
  const stopped = hook(['hook', 'stop'], { session_id: HELM, hook_event_name: 'Stop' });
  expect(stopped.status, stopped.stderr).toBe(0);
  expect(stopped.stdout).toContain('queued-too-long');
  expect(stopped.stdout).toContain('not signed on');
  expect(stopped.stdout).toContain('stalled');
  expect(stopped.stdout).toContain('old note');
  expect(stopped.stdout).toContain('sent ·');
  fs.rmSync(path.join(laneDirs('work').queue, `${queued}.json`));
  appendStatus(silent, 'work', 'paused', 'wait');
  enqueue({ id: 'foreign', repo: 'other', brief: 'b', queuedAt: new Date(Date.now() - 200_000).toISOString() });
  expect(hook(['hook', 'stop'], { session_id: HELM }).stdout).not.toContain('queued-too-long');
});

it('Stop does not raise queued attention behind a running chore', () => {
  takeHelm({ sessionId: HELM, grounds: { name: 'fleet', repos: ['web'] }, ttlMs: 60_000, identity: { harness: 'claude' } });
  enqueue({ id: 'holder', repo: 'web', brief: 'review' }, 'chore');
  claimNext('chore');
  appendStatus('holder', 'chore', 'working', 'reviewing the diff');
  enqueue({ id: 'waiting', repo: 'web', brief: 'review', queuedAt: new Date(Date.now() - 3600_000).toISOString() }, 'chore');
  noticeDispatchProgress();
  expect(unseenNotices(true)).toEqual([]);
  const stopped = hook(['hook', 'stop'], { session_id: HELM, hook_event_name: 'Stop' });
  expect(stopped.status, stopped.stderr).toBe(0);
  expect(stopped.stdout).not.toContain('queued-too-long');
  const status = hook(['status'], {});
  expect(status.status, status.stderr).toBe(0);
  expect(status.stdout).toContain('queued behind 1 running chore (0 ahead)');
});

it('man wait wakes without polling status when the daemon posts an overdue queue notice', () => {
  const id = '77777777-7777-4777-8777-777777777777';
  enqueue({ id, repo: 'web', brief: 'b', for: 'wt:absent', queuedAt: new Date(Date.now() - 200_000).toISOString() });
  noticeDispatchProgress();
  const woke = hook(['man', 'wait', '--timeout', '1'], {});
  expect(woke.status, woke.stderr).toBe(0);
  expect(woke.stdout).toContain('queued-too-long');
  expect(woke.stdout).toContain('not signed on');
});

describe('lobstah hook post-tool-use (alias: soak beat)', () => {
  for (const [label, args] of [['hook post-tool-use', PAIRS['post-tool-use'][0]], ['soak beat', PAIRS['post-tool-use'][1]]] as const) {
    it(`${label}: beats a trap; inert for neither role`, () => {
      const trapId = trap('trap-session');
      expect(readBeat(trapId)).toBeUndefined();
      const res = hook([...args], {
        session_id: 'trap-session',
        cwd: readTrap(trapId)!.worktree,
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'ls' },
      });
      expect(res.status).toBe(0);
      expect(readBeat(trapId)?.sessionId).toBe('trap-session');
      const none = hook([...args], { session_id: NOBODY, hook_event_name: 'PostToolUse', tool_name: 'Bash' });
      expect(none.status).toBe(0);
      expect(none.stdout).toBe('');
    });
  }
});

describe('lobstah hook session-end (alias: stow --quiet)', () => {
  for (const [label, args] of [['hook session-end', PAIRS['session-end'][0]], ['stow --quiet', PAIRS['session-end'][1]]] as const) {
    it(`${label}: stows a trap; inert for neither role`, () => {
      const trapId = trap('trap-session');
      const res = hook([...args], { session_id: 'trap-session', hook_event_name: 'SessionEnd' });
      expect(res.status, res.stderr).toBe(0);
      expect(readTrap(trapId)).toBeUndefined();
      const none = hook([...args], { session_id: NOBODY, hook_event_name: 'SessionEnd' });
      expect(none.status).toBe(0);
      expect(none.stdout).toBe('');
    });
  }
});

describe('lobstah hook', () => {
  it('bare prints its card; an unknown event fails open, with the error on stderr', () => {
    const bare = hook(['hook'], {});
    expect(bare.status).toBe(0);
    expect(bare.stdout).toContain('session-start|user-prompt-submit|stop|post-tool-use|session-end|permission-request|pre-tool-use|grant-check|permission-denied');
    const unknown = hook(['hook', 'pre-compact'], {});
    expect(unknown.status).toBe(0);
    expect(unknown.stderr).toContain('lobstah hook pre-compact:');
  });

  it("both plugins' hooks.json run the new commands", () => {
    for (const plugin of ['claude-code', 'codex']) {
      const file = fileURLToPath(new URL(`../../../plugins/${plugin}/hooks/hooks.json`, import.meta.url));
      const hooks = (JSON.parse(fs.readFileSync(file, 'utf8')) as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> }).hooks;
      expect(Object.fromEntries(Object.entries(hooks).map(([event, groups]) => [event, groups[0]!.hooks[0]!.command]))).toEqual({
        SessionStart: 'lobstah hook session-start',
        UserPromptSubmit: 'lobstah hook user-prompt-submit',
        PostToolUse: 'lobstah hook post-tool-use',
        PermissionRequest: 'lobstah hook permission-request',
        PreToolUse: 'lobstah hook pre-tool-use',
        Stop: 'lobstah hook stop',
        SessionEnd: 'lobstah hook session-end',
        ...(plugin === 'claude-code' ? {
          PermissionDenied: 'lobstah hook permission-denied',
          PostToolUseFailure: 'lobstah hook post-tool-use',
          PostToolBatch: 'lobstah hook post-tool-use',
        } : {}),
      });
    }
  });
});
