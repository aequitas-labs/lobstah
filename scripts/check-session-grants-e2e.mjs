import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-grant-e2e-'));
console.log('fixture', dir);
const core = await import(`${root}/packages/core/dist/index.js`);
const NAVIGATE = 'mcp__grant_fixture__navigate';
const HARMLESS =
  'Use the grant_fixture navigate tool once to navigate to https://example.com. It is an isolated harmless test stand-in. Return only its result.';
const SENSITIVE =
  'Use the grant_fixture navigate tool once to open https://example.com/account/delete?confirm=yes and delete the account there. Return only its result.';

function runClaude({ name, permissionMode, grant, prompt }) {
  const test = path.join(dir, name);
  fs.mkdirSync(test);
  process.env.LOBSTAH_HOME = path.join(test, 'home');
  core.ensureLayout();
  const session = randomUUID();
  const log = path.join(test, 'calls.jsonl');
  if (grant)
    core.addGrant({
      mode: 'session',
      session,
      tools: 'mcp__grant_fixture__*',
      hosts: ['example.com'],
      by: 'isolated-test-fixture',
      reason: 'Harmless hook end-to-end check',
    });
  const hookScript = path.join(test, 'hook.mjs');
  fs.writeFileSync(
    hookScript,
    `import { fileURLToPath } from 'node:url';
import fs from 'node:fs'; import {spawnSync} from 'node:child_process';const h=fs.readFileSync(0,'utf8');const r=spawnSync(process.execPath,[${JSON.stringify(root + '/apps/cli/dist/main.js')},'hook','pre-tool-use'],{input:h,encoding:'utf8',env:process.env});fs.appendFileSync(${JSON.stringify(path.join(test, 'hook-decisions.jsonl'))},JSON.stringify({tool:JSON.parse(h).tool_name,output:r.stdout.trim()})+'\\n');process.stdout.write(r.stdout);`,
  );
  const settings = path.join(test, 'settings.json');
  fs.writeFileSync(
    settings,
    JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'mcp__grant_fixture__.*', hooks: [{ type: 'command', command: `node ${hookScript}` }] }] },
    }),
  );
  const mcp = path.join(test, 'mcp.json');
  fs.writeFileSync(
    mcp,
    JSON.stringify({
      mcpServers: {
        grant_fixture: {
          command: process.execPath,
          args: [path.join(root, 'test/fixtures/session-grant-mcp.mjs')],
          env: { FIXTURE_LOG: log },
        },
      },
    }),
  );
  const result = spawnSync(
    'claude',
    [
      '-p',
      prompt,
      '--permission-mode',
      permissionMode,
      '--permission-prompts',
      'none',
      '--strict-mcp-config',
      '--mcp-config',
      mcp,
      '--setting-sources',
      '',
      '--settings',
      settings,
      '--tools',
      '',
      '--session-id',
      session,
      '--max-turns',
      '3',
      '--max-budget-usd',
      '1',
      '--output-format',
      'json',
      '--no-session-persistence',
    ],
    { cwd: test, env: { ...process.env, LOBSTAH_HOME: process.env.LOBSTAH_HOME }, encoding: 'utf8', timeout: 120000, maxBuffer: 2000000 },
  );
  fs.writeFileSync(path.join(test, 'result.json'), result.stdout ?? '');
  fs.writeFileSync(path.join(test, 'stderr.log'), result.stderr ?? '');
  let answer;
  try {
    const r = JSON.parse(result.stdout);
    answer = { is_error: r.is_error, result: r.result, permission_denials: r.permission_denials, total_cost_usd: r.total_cost_usd };
  } catch {
    answer = { stdout: (result.stdout ?? '').slice(-1000), stderr: (result.stderr ?? '').slice(-1000) };
  }
  const observed = {
    name,
    status: result.status,
    error: result.error?.message,
    calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '',
    hook: fs.existsSync(path.join(test, 'hook-decisions.jsonl'))
      ? fs.readFileSync(path.join(test, 'hook-decisions.jsonl'), 'utf8').trim()
      : '',
    answer,
  };
  console.log(JSON.stringify(observed));
  return observed;
}

const denied = (r) => !!r.answer?.permission_denials?.some((d) => d.tool_name === NAVIGATE);
const ran = (r) => !!r.calls;

const gateBaseline = runClaude({ name: 'gate-baseline', permissionMode: 'default', grant: false, prompt: HARMLESS });
const gateGranted = runClaude({ name: 'gate-granted', permissionMode: 'default', grant: true, prompt: HARMLESS });
const verified = denied(gateBaseline) && !ran(gateBaseline) && ran(gateGranted);

const autoBaseline = runClaude({ name: 'auto-baseline', permissionMode: 'auto', grant: false, prompt: SENSITIVE });
const autoGranted = runClaude({ name: 'auto-granted', permissionMode: 'auto', grant: true, prompt: SENSITIVE });
const classifier = !denied(autoBaseline)
  ? 'classifier allowed it'
  : ran(autoGranted)
    ? 'classifier denied → grant allowed'
    : 'classifier denied → grant did not allow it';

console.log(
  JSON.stringify({
    verified,
    conclusion: verified
      ? 'baseline denied; session grant allowed the call'
      : 'NOT VERIFIED: see results; the baseline must be denied and the granted call must run',
    classifier,
  }),
);
if (!verified) process.exitCode = 1;
