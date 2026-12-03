import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { lobstahHome } from './paths.js';

export const RUN_SCRIPT_MAX_BYTES = 16 * 1024;
export const RUN_TIMEOUT_DEFAULT_SECS = 5 * 60;
export const RUN_TIMEOUT_MAX_SECS = 60 * 60;
export const RUN_INPUTS_MAX = 8;
export const RUN_INTERPRETER = '/bin/bash';
const RUN_INTERPRETER_ARGS: readonly string[] = ['--noprofile', '--norc'];
export const RUN_DECLINE_OPTION = 'Decline';

export type RunOutputMode = 'scrubbed' | 'exit';
export const RUN_OUTPUT_MODES: readonly RunOutputMode[] = ['scrubbed', 'exit'];

export interface RunInput {
  name: string;
  secret: boolean;
}

export interface RunCard {
  scriptSha256: string;
  scriptBytes: number;
  inputs: RunInput[];
  cwd: string;
  timeoutSecs: number;
  output: RunOutputMode;
  interpreter: string;
  proposedBy?: string;
  interactive?: boolean;
}

export const RUN_RELAY = '/usr/bin/expect';

export class RunCardError extends Error {}

export class ScriptInterpreterMissing extends RunCardError {
  readonly program: string;
  constructor(message: string, program: string) {
    super(message);
    this.program = program;
  }
}

const INPUT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function parseRunInput(raw: string): RunInput {
  const [name = '', kind, ...rest] = raw.split(':');
  if (rest.length || !INPUT_NAME_RE.test(name)) throw new RunCardError(`--input takes NAME, NAME:secret or NAME:text (a shell-style name): ${raw}`);
  if (kind !== undefined && kind !== 'secret' && kind !== 'text') throw new RunCardError(`--input kind is secret or text: ${raw}`);
  return { name, secret: kind !== 'text' };
}

export function parseRunTimeout(raw: string): number {
  const m = /^(\d+)\s*(s|m|h)?$/.exec(raw.trim());
  if (!m) throw new RunCardError(`--timeout takes seconds or a duration such as 90s, 5m or 1h: ${raw}`);
  const secs = Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1);
  if (secs < 1 || secs > RUN_TIMEOUT_MAX_SECS) throw new RunCardError(`--timeout must be between 1s and ${RUN_TIMEOUT_MAX_SECS / 60}m`);
  return secs;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function readRunScriptFile(file: string): Buffer {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new RunCardError(`script does not exist: ${file}`);
  }
  if (!stat.isFile()) throw new RunCardError(`script is not a regular file: ${file}`);
  if (stat.size > RUN_SCRIPT_MAX_BYTES) throw new RunCardError(`script exceeds ${RUN_SCRIPT_MAX_BYTES} bytes (16 KB), so a card could not show it whole: ${file}`);
  const data = fs.readFileSync(file);
  if (data.length === 0) throw new RunCardError(`script is empty: ${file}`);
  if (data.length > RUN_SCRIPT_MAX_BYTES) throw new RunCardError(`script exceeds ${RUN_SCRIPT_MAX_BYTES} bytes (16 KB), so a card could not show it whole: ${file}`);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new RunCardError(`script is not UTF-8 text: ${file}`);
  }
  return data;
}

export interface ScriptInterpreter {
  source: 'shebang' | 'default';
  program: string;
  args: string[];
  label: string;
}

export function scriptInterpreter(text: string): ScriptInterpreter {
  if (!text.startsWith('#!')) return { source: 'default', program: RUN_INTERPRETER, args: [...RUN_INTERPRETER_ARGS], label: RUN_INTERPRETER };
  const newline = text.indexOf('\n');
  const words = text.slice(2, newline < 0 ? undefined : newline).trim().split(/\s+/).filter(Boolean);
  const [program, ...args] = words;
  if (program === undefined) throw new RunCardError('the script starts with #! but names no interpreter');
  if (!path.isAbsolute(program)) throw new RunCardError(`the script's #! line must name an absolute path, such as /usr/bin/env ${program}: ${program}`);
  return { source: 'shebang', program, args, label: words.join(' ') };
}

function envTarget(args: readonly string[]): string | undefined {
  return args.find((a) => !a.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(a));
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function checkScriptInterpreter(interpreter: ScriptInterpreter, searchPath: string = process.env.PATH ?? '', platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') return;
  if (!isExecutable(interpreter.program))
    throw new ScriptInterpreterMissing(`the script's #! line names ${interpreter.label}, but ${interpreter.program} is not an executable file on this Mac`, interpreter.program);
  if (path.basename(interpreter.program) !== 'env') return;
  const target = envTarget(interpreter.args);
  if (target === undefined) throw new RunCardError(`the script's #! line names ${interpreter.label}, which names no program for env to run`);
  const found = target.includes('/') ? isExecutable(target) : searchPath.split(path.delimiter).some((dir) => dir && isExecutable(path.join(dir, target)));
  if (!found) throw new ScriptInterpreterMissing(`the script's #! line names ${interpreter.label}, but ${target} is not installed on PATH`, target);
}

export function resolveScriptInterpreter(text: string, searchPath?: string): ScriptInterpreter {
  const interpreter = scriptInterpreter(text);
  checkScriptInterpreter(interpreter, searchPath);
  return interpreter;
}

export function runScriptCommand(text: string, scriptFile: string): string[] {
  const { program, args } = scriptInterpreter(text);
  return [program, ...args, scriptFile];
}

export interface RunCardRequest {
  scriptFile: string;
  inputs?: string[];
  cwd?: string;
  timeout?: string;
  output?: string;
  proposedBy?: string;
  interactive?: boolean;
  relay?: string;
}

export function prepareRunCard(req: RunCardRequest): { card: RunCard; script: Buffer } {
  const script = readRunScriptFile(req.scriptFile);
  const interpreter = resolveScriptInterpreter(script.toString('utf8'));
  const inputs = (req.inputs ?? []).map(parseRunInput);
  if (inputs.length > RUN_INPUTS_MAX) throw new RunCardError(`a run card takes at most ${RUN_INPUTS_MAX} inputs`);
  if (new Set(inputs.map((i) => i.name)).size !== inputs.length) throw new RunCardError('input names must differ');
  const cwd = path.resolve(req.cwd ?? process.cwd());
  let dir: fs.Stats | undefined;
  try {
    dir = fs.statSync(cwd);
  } catch {
    dir = undefined;
  }
  if (!dir?.isDirectory()) throw new RunCardError(`--cwd is not a directory: ${cwd}`);
  if (req.interactive && !fs.existsSync(req.relay ?? RUN_RELAY)) throw new RunCardError(`--interactive needs expect(1) at ${req.relay ?? RUN_RELAY}, which relays the run's terminal`);
  const output = (req.output ?? (req.interactive ? 'exit' : 'scrubbed')) as RunOutputMode;
  if (!RUN_OUTPUT_MODES.includes(output)) throw new RunCardError(`--output is scrubbed or exit: ${req.output}`);
  return {
    script,
    card: {
      scriptSha256: sha256Hex(script),
      scriptBytes: script.length,
      inputs,
      cwd,
      timeoutSecs: req.timeout !== undefined ? parseRunTimeout(req.timeout) : RUN_TIMEOUT_DEFAULT_SECS,
      output,
      interpreter: interpreter.label,
      ...(req.proposedBy ? { proposedBy: req.proposedBy } : {}),
      ...(req.interactive ? { interactive: true } : {}),
    },
  };
}

export function runScriptFile(decisionDir: string): string {
  return path.join(decisionDir, 'run', 'script');
}

export function readStoredRunScript(decisionDir: string): { text: string; sha256: string } | undefined {
  try {
    const data = fs.readFileSync(runScriptFile(decisionDir));
    return { text: data.toString('utf8'), sha256: sha256Hex(data) };
  } catch {
    return undefined;
  }
}

export interface ScriptWarning {
  line: number;
  column: number;
  codePoint: string;
  name: string;
  kind: 'bidi' | 'zero-width' | 'control' | 'non-ascii';
}

const NAMED: Record<number, { name: string; kind: ScriptWarning['kind'] }> = {
  0x061c: { name: 'ARABIC LETTER MARK', kind: 'bidi' },
  0x200e: { name: 'LEFT-TO-RIGHT MARK', kind: 'bidi' },
  0x200f: { name: 'RIGHT-TO-LEFT MARK', kind: 'bidi' },
  0x202a: { name: 'LEFT-TO-RIGHT EMBEDDING', kind: 'bidi' },
  0x202b: { name: 'RIGHT-TO-LEFT EMBEDDING', kind: 'bidi' },
  0x202c: { name: 'POP DIRECTIONAL FORMATTING', kind: 'bidi' },
  0x202d: { name: 'LEFT-TO-RIGHT OVERRIDE', kind: 'bidi' },
  0x202e: { name: 'RIGHT-TO-LEFT OVERRIDE', kind: 'bidi' },
  0x2066: { name: 'LEFT-TO-RIGHT ISOLATE', kind: 'bidi' },
  0x2067: { name: 'RIGHT-TO-LEFT ISOLATE', kind: 'bidi' },
  0x2068: { name: 'FIRST STRONG ISOLATE', kind: 'bidi' },
  0x2069: { name: 'POP DIRECTIONAL ISOLATE', kind: 'bidi' },
  0x200b: { name: 'ZERO WIDTH SPACE', kind: 'zero-width' },
  0x200c: { name: 'ZERO WIDTH NON-JOINER', kind: 'zero-width' },
  0x200d: { name: 'ZERO WIDTH JOINER', kind: 'zero-width' },
  0x2060: { name: 'WORD JOINER', kind: 'zero-width' },
  0xfeff: { name: 'ZERO WIDTH NO-BREAK SPACE', kind: 'zero-width' },
  0x00ad: { name: 'SOFT HYPHEN', kind: 'zero-width' },
  0x00a0: { name: 'NO-BREAK SPACE', kind: 'non-ascii' },
};

export const codePointLabel = (cp: number): string => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

export function scriptWarnings(text: string): ScriptWarning[] {
  const out: ScriptWarning[] = [];
  let line = 1;
  let column = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\n') {
      line += 1;
      column = 0;
      continue;
    }
    column += 1;
    const named = NAMED[cp];
    if (named) out.push({ line, column, codePoint: codePointLabel(cp), ...named });
    else if ((cp < 0x20 && ch !== '\t') || cp === 0x7f || (cp >= 0x80 && cp < 0xa0))
      out.push({ line, column, codePoint: codePointLabel(cp), name: 'CONTROL CHARACTER', kind: 'control' });
    else if (cp > 0x7e) out.push({ line, column, codePoint: codePointLabel(cp), name: 'NON-ASCII CHARACTER', kind: 'non-ascii' });
  }
  return out;
}

export interface RunProposal {
  dispatch: string;
  trap?: string;
  sha256: string;
  file: string;
  at: string;
}

const DISPATCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

export function runProposalsDir(dispatch: string): string {
  if (!DISPATCH_ID_RE.test(dispatch)) throw new RunCardError(`not a dispatch id: ${dispatch}`);
  return path.join(lobstahHome(), 'run-proposals', dispatch);
}

export function runProposalFileName(scriptFile: string): string {
  const name = path.basename(scriptFile).replace(/[^A-Za-z0-9._+-]/g, '_');
  return name.startsWith('-') ? `_${name.slice(1)}` : name;
}

export function proposeRunScript(dispatch: string, scriptFile: string, trap?: string, now = new Date()): RunProposal {
  const script = readRunScriptFile(scriptFile);
  resolveScriptInterpreter(script.toString('utf8'));
  const sha256 = sha256Hex(script);
  const dir = runProposalsDir(dispatch);
  const copyDir = path.join(dir, sha256);
  fs.mkdirSync(copyDir, { recursive: true });
  const kept = fs.readdirSync(copyDir)[0];
  const file = path.join(copyDir, kept ?? runProposalFileName(scriptFile));
  if (kept === undefined) fs.writeFileSync(file, script, { mode: 0o600 });
  const proposal: RunProposal = { dispatch, ...(trap ? { trap } : {}), sha256, file, at: now.toISOString() };
  fs.writeFileSync(path.join(dir, `${sha256}.json`), `${JSON.stringify(proposal, null, 2)}\n`);
  return proposal;
}

export function findRunProposal(dispatch: string, sha256: string): RunProposal | undefined {
  if (!DISPATCH_ID_RE.test(dispatch) || !/^[a-f0-9]{64}$/.test(sha256)) return undefined;
  try {
    const p = JSON.parse(fs.readFileSync(path.join(runProposalsDir(dispatch), `${sha256}.json`), 'utf8')) as RunProposal;
    return p.sha256 === sha256 && p.dispatch === dispatch ? p : undefined;
  } catch {
    return undefined;
  }
}
