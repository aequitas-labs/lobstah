import type { GlassRunCard, ScriptWarning } from '@lobstah/core';
import { can } from '../backend.js';
import { html } from '../html.js';
import { getState } from '../store.js';
import type { RunView } from '../store.js';
import {
  dismissRunCard,
  followRunCard,
  passkeysWorkHere,
  runPasskeyUrl,
  runRunCard,
  runWindowMinutes,
  sendRunLine,
  stopRunCard,
} from '../actions.js';
import { useEffect, useState } from 'preact/hooks';
import { TerminalOutput } from './terminal.js';
import { RunStatusIcon, runStatus } from './run-status.js';
import { Button } from './button.js';

const limit = (secs: number): string => (secs % 60 === 0 ? `${secs / 60}m` : `${secs}s`);

function scriptLine(text: string, lineNo: number, warnings: ScriptWarning[]) {
  const marks = warnings.filter((w) => w.line === lineNo);
  if (!marks.length) return text;
  const out: unknown[] = [];
  let column = 0;
  let run = '';
  for (const ch of text) {
    column += 1;
    const w = marks.find((m) => m.column === column);
    if (!w) {
      run += ch;
      continue;
    }
    if (run) out.push(run);
    run = '';
    const shown = w.kind === 'non-ascii' ? ch : '';
    out.push(
      html`<mark class=${'runwarn ' + w.kind} title=${`${w.codePoint} ${w.name}`}>${shown}<span class="runcp">${w.codePoint}</span></mark>`,
    );
  }
  if (run) out.push(run);
  return out;
}

function Script({ run }: { run: GlassRunCard }) {
  const lines = run.script.replace(/\n$/, '').split('\n');
  return html`<pre class="runscript"><code>${lines.map((l, i) => html`<span key=${i} class="runline">${scriptLine(l, i + 1, run.warnings)}${'\n'}</span>`)}</code></pre>`;
}

function Warnings({ warnings }: { warnings: ScriptWarning[] }) {
  if (!warnings.length) return null;
  return html`<div class="runwarnings bad" role="note"><b>${warnings.length} character${warnings.length === 1 ? '' : 's'} to check:</b><ul>${warnings.map(
    (w, i) => html`<li key=${i}>line ${w.line}, column ${w.column}: <code>${w.codePoint}</code> ${w.name}</li>`,
  )}</ul></div>`;
}

export function runBlocked(run: GlassRunCard, passkeys?: number): string | undefined {
  const hosted = run.boat !== undefined;
  const known = getState().snapshot?.runPasskeys;
  const count = passkeys ?? (hosted ? (known?.hostedByBoat?.[run.boat!] ?? known?.hosted) : known?.count) ?? 0;
  if (run.altered) return "This script changed after it was proposed, so it can't run.";
  if (hosted && run.interactive && !run.sealKey) return 'Interactive cards run from the Mac.';
  if (hosted && !run.sealKey && run.inputs.some((i) => i.secret)) return 'Secret inputs are typed on the Mac for now.';
  if (!count)
    return hosted
      ? 'Pair this phone first: run lobstah run passkey add --hosted on the Mac.'
      : 'Set up a passkey in Configuration to run cards.';
  return undefined;
}

const sentSecrets = new Map<string, string[]>();

const SECRET_MASK = '••••••••';

function Eye({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const label = shown ? 'Hide secret' : 'Show secret';
  return html`<button type="button" class="runeye" aria-label=${label} title=${label} onClick=${onToggle}><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />${shown ? html`<path d="M3 3l18 18" />` : null}</svg></button>`;
}

function SentSecret({ value, n }: { value: string; n: number }) {
  const [shown, setShown] = useState(false);
  return html`<li class="runsentline">
    <span class="dim runsentname">› secret line ${n}</span>
    <code class="runsentval">${shown ? value : SECRET_MASK}</code>
    <${Eye} shown=${shown} onToggle=${() => setShown(!shown)} />
  </li>`;
}

function ConsoleLine({ cardKey, onSent }: { cardKey: string; onSent: (secret: string) => void }) {
  const [line, setLine] = useState('');
  const [secret, setSecret] = useState(false);
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const send = async () => {
    const text = line;
    const masked = secret;
    setLine('');
    setShown(false);
    const refused = await sendRunLine(cardKey, text, masked);
    setError(refused);
    if (refused) setLine(text);
    else if (masked && text) onSent(text);
  };
  return html`<div class="runconsole">
    <div class="runprompt"><span aria-hidden="true">›</span><input
      type=${secret && !shown ? 'password' : 'text'}
      class="runlinein"
      autocomplete="off"
      spellcheck="false"
      aria-label="Answer the script"
      placeholder=${secret ? 'secret answer' : 'answer'}
      value=${line}
      onInput=${(e: Event) => setLine((e.currentTarget as HTMLInputElement).value)}
      onKeyDown=${(e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        void send();
      }}
    />${secret && html`<${Eye} shown=${shown} onToggle=${() => setShown(!shown)} />`}</div>
    <${Button} class="runsecret" pressed=${secret} title="Mask this line and scrub its value from the output" onClick=${() => {
      setSecret(!secret);
      setShown(false);
    }}>secret<//>
    <span class="dim">Enter sends the line</span>
    ${error && html`<span class="bad">${error}</span>`}
  </div>`;
}

function RunOutput({
  view,
  cardKey,
  interactive,
  output,
}: {
  view: RunView | undefined;
  cardKey: string;
  interactive: boolean;
  output: GlassRunCard['output'];
}) {
  const [, setSentCount] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!view?.busy) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view?.busy, view?.startedAt]);
  if (!view || (!view.busy && !view.output && !view.result && !view.error)) return null;
  const sent = sentSecrets.get(cardKey) ?? [];
  const onSent = (value: string) => {
    sentSecrets.set(cardKey, [...(sentSecrets.get(cardKey) ?? []), value]);
    setSentCount((n) => n + 1);
  };
  const status = runStatus(view.state, view.result, view.busy);
  const seconds = Math.max(0, Math.floor((now - Date.parse(view.startedAt ?? new Date(now).toISOString())) / 1000));
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const withheld = view.busy && output === 'exit';
  return html`<div class="runout">
    <div class="runstate">${status && html`<${RunStatusIcon} status=${status} result=${view.busy ? undefined : view.result} startedAt=${view.startedAt} />`}${view.busy ? html`<span class="warn">Running · ${elapsed}</span>` : view.result?.stopped && html`<span class="dim">Stopped by you</span>`}${view.result?.scrubbed ? html`<span class="dim">${view.result.scrubbed} value${view.result.scrubbed === 1 ? '' : 's'} scrubbed</span>` : null}</div>
    ${!view.busy && view.startedAt && html`<div class="dim">Started ${new Date(view.startedAt).toLocaleString()}</div>`}
    ${view.finishedAt && html`<div class="dim">Finished ${new Date(view.finishedAt).toLocaleString()}</div>`}
    ${!withheld && (view.output || (interactive && view.busy)) && html`<pre class="runscript runlog"><code><${TerminalOutput} text=${view.output} lastLines=${view.busy ? 6 : undefined} /></code></pre>`}
    ${sent.length > 0 && html`<ul class="runsent" aria-label="Secret lines sent from this tab">${sent.map((value, i) => html`<${SentSecret} key=${i} value=${value} n=${i + 1} />`)}</ul>`}
    ${interactive && view.busy && html`<${ConsoleLine} cardKey=${cardKey} onSent=${onSent} />`}
    ${view.error && html`<div class="bad">${view.error}</div>`}
  </div>`;
}

const typed = new Map<string, Record<string, string>>();
const typedListeners = new Set<() => void>();

function useTyped(cardKey: string): [Record<string, string>, (values: Record<string, string>) => void] {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump((n) => n + 1);
    typedListeners.add(listener);
    return () => {
      typedListeners.delete(listener);
    };
  }, []);
  const set = (values: Record<string, string>) => {
    if (Object.keys(values).length) typed.set(cardKey, values);
    else typed.delete(cardKey);
    for (const listener of typedListeners) listener();
  };
  return [typed.get(cardKey) ?? {}, set];
}

function runViewOf(cardKey: string, run: GlassRunCard): RunView | undefined {
  const saved = run.latest;
  const local = getState().runs?.[cardKey];
  const restored = saved
    ? {
        busy: saved.state === 'running',
        output: '',
        next: 0,
        result: saved.result,
        startedAt: saved.startedAt,
        finishedAt: saved.finishedAt,
      }
    : undefined;
  return local?.error && !local.result && restored
    ? { ...local, ...restored, output: local.output, error: local.error }
    : (local ?? restored);
}

export function RunCardBody({ cardKey, run, readOnly = false }: { cardKey: string; run: GlassRunCard; readOnly?: boolean }) {
  const blocked = runBlocked(run);
  const [values, setValues] = useTyped(cardKey);
  const saved = run.latest;
  const view = runViewOf(cardKey, run);
  useEffect(() => {
    if (saved && can('run')) void followRunCard(cardKey);
  }, [cardKey, saved?.id, saved?.state]);
  useEffect(
    () => () => {
      typed.delete(cardKey);
    },
    [cardKey],
  );
  const here = passkeysWorkHere(run.boat !== undefined);
  const locked = readOnly || !!blocked || !!view?.busy;
  return html`<div class="runcard" data-run=${cardKey}>
    <div class="runhead"><span class="badge warn">runs on ${run.boat ?? (getState().snapshot?.viewer?.machine || 'this machine')}</span>${run.proposedBy && html`<span class="dim"> proposed by ${run.proposedBy}</span>`}</div>
    <${RunOutput} view=${view} cardKey=${cardKey} interactive=${!!run.interactive} output=${run.output} />
    <${Script} run=${run} />
    <${Warnings} warnings=${run.warnings} />
    <div class="runmeta dim">
      <span>sha256 <code class="runsha">${run.scriptSha256}</code></span>
      <span>runs <code>${run.interpreter}</code> in <code>${run.cwd}</code></span>
      <span>time limit ${limit(run.timeoutSecs)}</span>
      <span>the agent sees ${run.output === 'exit' ? 'the exit code only' : 'the exit code and output, with secrets removed'}</span>
      ${run.interactive && html`<span>interactive: answer its prompts here</span>`}
    </div>
    ${run.altered && html`<div class="bad">${blocked}</div>`}
    ${
      run.inputs.length > 0 &&
      html`<div class="runinputs">${run.inputs.map(
        (
          input,
        ) => html`<label key=${input.name} class="runinput"><span class="runname"><code>${input.name}</code> <span class="dim">${input.secret ? 'secret' : 'text'}</span></span><input
          type=${input.secret ? 'password' : 'text'}
          autocomplete="off"
          spellcheck="false"
          disabled=${locked || !can('run') || !here}
          aria-label=${input.name}
          value=${values[input.name] ?? ''}
          onInput=${(e: Event) => setValues({ ...values, [input.name]: (e.currentTarget as HTMLInputElement).value })}
        /></label>`,
      )}</div>`
    }
    ${!view && html`<div class="runstate dim">Ready</div>`}
  </div>`;
}

export function RunActions({
  cardKey,
  run,
  readOnly = false,
  decline,
}: {
  cardKey: string;
  run: GlassRunCard;
  readOnly?: boolean;
  decline?: unknown;
}) {
  const [values, setValues] = useTyped(cardKey);
  const [stopFor, setStopFor] = useState<string | undefined>();
  const blocked = runBlocked(run);
  const view = runViewOf(cardKey, run);
  const attempt = `${cardKey}:${view?.id ?? run.latest?.id ?? ''}`;
  const confirmStop = stopFor === attempt;
  const hosted = run.boat !== undefined;
  const here = passkeysWorkHere(hosted);
  const confirmed = runWindowMinutes(run.boat ?? '');
  const missing = run.inputs.filter((i) => !values[i.name]).map((i) => i.name);
  const locked = readOnly || !!blocked || !!view?.busy;
  const start = async () => {
    setStopFor(undefined);
    const inputs = values;
    setValues({});
    sentSecrets.delete(cardKey);
    return runRunCard(cardKey, run.scriptSha256, inputs);
  };
  const runs = can('run') && (!readOnly || !!view?.busy);
  const primary =
    runs &&
    (view?.busy
      ? html`<${Button} variant="danger" size="lg" action=${(e: Event) => {
          e.stopPropagation();
          setStopFor(attempt);
        }} showError=${false}>Stop<//>`
      : here || blocked || hosted
        ? html`<${Button} variant="primary" size="lg" class="runbtn" disabled=${locked || missing.length > 0 || !here} title=${blocked ?? (missing.length ? `Fill in ${missing.join(', ')}` : confirmed ? 'Run' : 'Confirm with your passkey and run')} action=${start} showError=${false}>${view?.result ? 'Run again' : 'Run'}<//>`
        : html`<${Button} variant="primary" size="lg" class="runbtn" href=${runPasskeyUrl(`#decision/${encodeURIComponent(cardKey)}`)}>${view?.result ? 'Run again from localhost' : 'Run from localhost'}<//>`);
  const second =
    view?.result && runs
      ? html`<${Button} size="lg" action=${() => dismissRunCard(cardKey)} done="Dismissed" showError=${false}>Dismiss<//>`
      : !view?.busy && decline;
  const note =
    runs &&
    !view?.busy &&
    (blocked
      ? !run.altered && blocked
      : confirmed
        ? `Confirmed for ${confirmed} more ${confirmed === 1 ? 'minute' : 'minutes'}.`
        : here
          ? 'Confirm with your passkey to run.'
          : hosted
            ? "This browser can't use passkeys."
            : 'Passkeys work from the glass at localhost.');
  if (!primary && !second) return null;
  return html`<div class="runfoot">
    ${
      view?.busy &&
      confirmStop &&
      html`<div class="runstop" role="group" aria-label="Stop this run?">
      <div class="runnote">Stop this run? It may be partway through.</div>
        <div class="runactions"><${Button} size="lg" onClick=${() => setStopFor(undefined)}>Keep running<//><${Button} variant="danger" size="lg" action=${async () => {
          const error = await stopRunCard(cardKey);
          if (!error) setStopFor(undefined);
          return error;
        }} showError=${false}>Stop run<//></div>
    </div>`
    }
    ${note && html`<div class="runnote dim">${note}</div>`}
    ${!(view?.busy && confirmStop) && html`<div class="runactions">${primary}${second}</div>`}
  </div>`;
}
