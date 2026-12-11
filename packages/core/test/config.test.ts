import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { configPermissionMode, ensureLayout, loadConfig, resolveDispatch, TRAP_PERMISSION_MODES } from '../src/index.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-test-'));
  process.env.LOBSTAH_HOME = home;
  ensureLayout();
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    `[repos.myapp]
path = "/tmp/myapp"
trunk = "main"
env = { A = "repo" }

[repos.myapp.harness]
model = "opus"

[harness]
default = "claude"
model = "sonnet"

[limits]
wallClockSecs = 100
`,
  );
});
afterEach(() => {
  removeTempDir(home);
  delete process.env.LOBSTAH_HOME;
});

describe('config precedence: descriptor > repo > global > default', () => {
  it('parses repo cache limits and refuses unsafe paths or invalid limits', () => {
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, '[repos.myapp]\ncaches = [{ path = ".turbo/cache", maxGB = 10, maxDays = 7 }]\n');
    expect(loadConfig().repos.myapp?.caches).toEqual([{ path: '.turbo/cache', maxGB: 10, maxDays: 7 }]);
    for (const cachePath of ['../cache', 'out/../cache', '/cache', '.', '.git', 'out/.git', 'out/*', 'out//cache', 'C:/cache']) {
      fs.writeFileSync(file, `[repos.myapp]\ncaches = [{ path = "${cachePath}", maxGB = 10, maxDays = 7 }]\n`);
      expect(() => loadConfig(), cachePath).toThrow('[repos.myapp].caches.path');
    }
    for (const value of ['0', '-1', 'inf', 'nan', '"10"', 'true']) for (const field of ['maxGB', 'maxDays']) {
      fs.writeFileSync(file, `[repos.myapp]\ncaches = [{ path = ".turbo/cache", maxGB = ${field === 'maxGB' ? value : '10'}, maxDays = ${field === 'maxDays' ? value : '7'} }]\n`);
      expect(() => loadConfig()).toThrow(`[repos.myapp].caches.${field}`);
    }
    for (const value of ['"cache"', '[2]', '[{}]']) {
      fs.writeFileSync(file, `[repos.myapp]\ncaches = ${value}\n`);
      expect(() => loadConfig()).toThrow('[repos.myapp].caches');
    }
  });
  it('loads exact cleanup exclusions and rejects broad or unsafe ignoreDirty settings', () => {
    expect(loadConfig().repos.myapp?.ignoreDirty).toBeUndefined();
    fs.writeFileSync(path.join(home, 'config.toml'), '[repos.myapp]\nignoreDirty = ["apps/design/generated.ts", "cache/"]\n');
    expect(loadConfig().repos.myapp?.ignoreDirty).toEqual(['apps/design/generated.ts', 'cache/']);
    for (const value of ['"cache"', '[2]', '[""]', '["."]', '["/"]', '["../src"]', '["out/../src"]', '["/tmp"]', '["C:/tmp"]', '[".git"]', '["out/.git/config"]', '["**"]', '["out/*"]', '["out//files"]']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[repos.myapp]\nignoreDirty = ${value}\n`);
      expect(() => loadConfig(), value).toThrow('[repos.myapp].ignoreDirty must be');
    }
  });
  it('resolves repo+harness, repo, global+harness and global permission defaults in order', () => {
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, '[repos.myapp]\npath = "/tmp/app"\n');
    expect(configPermissionMode(loadConfig(), 'myapp', 'codex')).toBeUndefined();
    fs.appendFileSync(file, '[harness]\npermissionMode = "default"\n');
    expect(configPermissionMode(loadConfig(), 'myapp', 'codex')).toBe('default');
    fs.appendFileSync(file, '[harness.codex]\npermissionMode = "plan"\n[harness.claude]\npermissionMode = "auto"\n');
    expect(configPermissionMode(loadConfig(), 'myapp', 'codex')).toBe('plan');
    expect(configPermissionMode(loadConfig(), 'myapp', 'claude')).toBe('auto');
    fs.appendFileSync(file, '[repos.myapp.harness]\npermissionMode = "acceptEdits"\n');
    expect(configPermissionMode(loadConfig(), 'myapp', 'codex')).toBe('acceptEdits');
    expect(configPermissionMode(loadConfig(), 'myapp', 'claude')).toBe('acceptEdits');
    fs.appendFileSync(file, '[repos.myapp.harness.codex]\npermissionMode = "bypass"\n');
    expect(configPermissionMode(loadConfig(), 'myapp', 'codex')).toBe('bypassPermissions');
    expect(configPermissionMode(loadConfig(), 'myapp', 'claude')).toBe('acceptEdits');
    expect(configPermissionMode(loadConfig(), 'missing', 'codex')).toBe('plan');
    expect(configPermissionMode(loadConfig(), 'myapp', 'other')).toBe('acceptEdits');
  });

  it('validates every permission scope against the same list, even for an unused harness', () => {
    const scopes = ['harness', 'harness.codex', 'harness.claude', 'repos.myapp.harness', 'repos.myapp.harness.codex', 'repos.myapp.harness.claude'];
    for (const scope of scopes) {
      for (const mode of TRAP_PERMISSION_MODES) {
        fs.writeFileSync(path.join(home, 'config.toml'), `[${scope}]\npermissionMode = "${mode}"\n`);
        expect(() => loadConfig(), `${scope}: ${mode}`).not.toThrow();
      }
      for (const value of ['"sometimes"', '""', '42', 'true', '["auto"]']) {
        fs.writeFileSync(path.join(home, 'config.toml'), `[${scope}]\npermissionMode = ${value}\n`);
        expect(() => loadConfig(), `${scope}: ${value}`).toThrow(`[${scope}].permissionMode must be one of`);
      }
    }
    fs.writeFileSync(path.join(home, 'config.toml'), '[harness]\ncodex = "bypass"\n');
    expect(() => loadConfig()).toThrow('[harness.codex] must be a table');
  });
  it('defaults and validates the brief todo cap and quiet goals interval', () => {
    expect(loadConfig().helm.briefTodoLimit).toBe(5);
    expect(loadConfig().helm.goalsNudgeSecs).toBe(7200);
    expect(loadConfig().helm.passIntervalSecs).toBe(7200);
    fs.writeFileSync(path.join(home, 'config.toml'), '[helm]\nbriefTodoLimit = 2\ngoalsNudgeSecs = 60\n');
    expect(loadConfig().helm.briefTodoLimit).toBe(2);
    expect(loadConfig().helm.goalsNudgeSecs).toBe(60);
    for (const key of ['briefTodoLimit', 'goalsNudgeSecs', 'passIntervalSecs']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[helm]\n${key} = 0\n`);
      expect(loadConfig().helm[key as 'briefTodoLimit' | 'goalsNudgeSecs' | 'passIntervalSecs']).toBe(0);
      for (const value of ['-1', '1.5', '"5"', 'true', 'inf', 'nan']) {
        fs.writeFileSync(path.join(home, 'config.toml'), `[helm]\n${key} = ${value}\n`);
        expect(() => loadConfig()).toThrow(`[helm].${key} must be a non-negative whole number`);
      }
    }
  });
  it('validates the optional repo trap count', () => {
    expect(loadConfig().repos.myapp?.traps).toBeUndefined();
    for (const traps of ['0', '2', '10']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[repos.myapp]\npath = '/tmp/app'\ntraps = ${traps}\n`);
      expect(loadConfig().repos.myapp?.traps).toBe(Number(traps));
    }
    for (const traps of ['-1', '2.5', '"2"', 'true']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[repos.myapp]\npath = '/tmp/app'\ntraps = ${traps}\n`);
      expect(() => loadConfig()).toThrow('[repos.myapp].traps must be a non-negative whole number');
    }
  });
  it('validates repo review presets and templates', () => {
    expect(loadConfig().repos.myapp?.reviewTool).toBeUndefined();
    for (const review of ['github', 'graphite', 'linear', 'linear-app', 'https://review.example/{owner}/{repo}/{number}']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[repos.myapp]\npath = "/tmp/app"\nreviewTool = "${review}"\n`);
      expect(loadConfig().repos.myapp?.reviewTool).toBe(review);
    }
    fs.writeFileSync(path.join(home, 'config.toml'), '[repos.myapp]\nreviewTool = "javascript:alert(1)"\n');
    expect(() => loadConfig()).toThrow('[repos.myapp].reviewTool must be');
  });
  it('defaults pet clicks to tabs and validates all explicit routes', () => {
    expect(loadConfig().pet.open).toBe('tab');
    for (const open of ['tab', 'app', 'helm']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[pet]\nopen = "${open}"\n`);
      expect(loadConfig().pet.open).toBe(open);
    }
    fs.writeFileSync(path.join(home, 'config.toml'), '[pet]\nopen = "browser"\n');
    expect(() => loadConfig()).toThrow('[pet].open must be');
  });
  it('validates the Codex sign-on window', () => {
    expect(loadConfig().soak.codexStartSecs).toBe(600);
    fs.writeFileSync(path.join(home, 'config.toml'), '[soak]\ncodexStartSecs = 900\n');
    expect(loadConfig().soak.codexStartSecs).toBe(900);
    for (const value of ['0', '-1', '1.5', '"600"', 'true']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[soak]\ncodexStartSecs = ${value}\n`);
      expect(() => loadConfig()).toThrow('codexStartSecs must be a positive whole number');
    }
  });
  it('defaults hosted starts off and accepts only an explicit boolean opt-in', () => {
    expect(loadConfig().soak.acceptWharfStarts).toBe(false);
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[soak]\nacceptWharfStarts = true\n');
    expect(loadConfig().soak.acceptWharfStarts).toBe(true);
    fs.writeFileSync(path.join(home, 'config.toml'), '[soak]\nacceptWharfStarts = "yes"\n');
    expect(() => loadConfig()).toThrow('acceptWharfStarts must be true or false');
  });
  it('defaults repair cooldown off and validates the watch override', () => {
    expect(loadConfig().watch.repairCooldownSecs).toBe(0);
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[watch]\nrepairCooldownSecs = 3600\n');
    expect(loadConfig().watch.repairCooldownSecs).toBe(3600);
    for (const value of ['-1', '"later"', 'true', 'inf', 'nan']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[watch]\nrepairCooldownSecs = ${value}\n`);
      expect(() => loadConfig()).toThrow(/repairCooldownSecs must be a non-negative number/);
    }
  });
  it('keeps review repairs enabled by default and accepts a boolean override', () => {
    expect(loadConfig().watch.reviews).toBe(true);
    fs.writeFileSync(path.join(home, 'config.toml'), '[watch]\nreviews = false\n');
    expect(loadConfig().watch.reviews).toBe(false);
    fs.writeFileSync(path.join(home, 'config.toml'), '[watch]\nreviews = "yes"\n');
    expect(() => loadConfig()).toThrow('[watch].reviews must be true or false');
  });
  it('defaults merge-when-green settling to two minutes and validates overrides', () => {
    expect(loadConfig().repairs.mergeWhenGreenSettleSecs).toBe(120);
    for (const secs of [0, 30]) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[repairs]\nmergeWhenGreenSettleSecs = ${secs}\n`);
      expect(loadConfig().repairs.mergeWhenGreenSettleSecs).toBe(secs);
    }
    for (const value of ['-1', '"soon"', 'true', 'inf', 'nan']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[repairs]\nmergeWhenGreenSettleSecs = ${value}\n`);
      expect(() => loadConfig()).toThrow('[repairs].mergeWhenGreenSettleSecs must be a non-negative number');
    }
  });
  it('defaults ready settling to 600 seconds, accepts 0, and rejects invalid periods', () => {
    expect(loadConfig().readySettleSecs).toBe(600);
    for (const secs of [0, 30]) {
      fs.writeFileSync(path.join(home, 'config.toml'), `readySettleSecs = ${secs}\n`);
      expect(loadConfig().readySettleSecs).toBe(secs);
    }
    for (const value of ['-1', '"soon"', 'true', 'inf', 'nan']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `readySettleSecs = ${value}\n`);
      expect(() => loadConfig()).toThrow(/readySettleSecs must be a non-negative number/);
    }
  });
  it('[permissions] lists extend the auto-mode profile; a mistyped key or rule is refused', () => {
    expect(loadConfig().permissions).toEqual({ environment: [], allow: [], deny: [], codex: { forbidden: [], prompt: [], allow: [] } });
    fs.writeFileSync(
      path.join(home, 'config.toml'),
      `[permissions]\nenvironment = ["**Trusted orgs**: acme"]\nallow = ["Bash(wrangler dev *)", "Bash(wrangler dev *)"]\ndeny = ["Bash(vercel env pull *)"]\n`,
    );
    expect(loadConfig().permissions).toEqual({
      environment: ['**Trusted orgs**: acme'],
      allow: ['Bash(wrangler dev *)'],
      deny: ['Bash(vercel env pull *)'],
      codex: { forbidden: [], prompt: [], allow: [] },
    });
    fs.writeFileSync(path.join(home, 'config.toml'), `[permissions.codex]\nforbidden = [["vercel", "env", "pull"], ["vercel", "env", "pull"]]\nallow = [["wrangler", "dev"]]\n`);
    expect(loadConfig().permissions.codex).toEqual({ forbidden: [['vercel', 'env', 'pull']], prompt: [], allow: [['wrangler', 'dev']] });
    for (const [body, error] of [
      ['allows = ["Read"]', /\[permissions\]\.allows is not a key/],
      ['allow = "Read"', /\[permissions\]\.allow must be a list of non-empty strings/],
      ['allow = ["wrangler dev"]', /"wrangler dev" is not a permission rule/],
      ['codex = { allow = ["wrangler dev"] }', /\[permissions\.codex\]\.allow must be a list of command prefixes/],
      ['codex = { allows = [] }', /\[permissions\.codex\]\.allows is not a key/],
    ] as const) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[permissions]\n${body}\n`);
      expect(() => loadConfig()).toThrow(error);
    }
  });
  it('defaults auto-stow to 60 minutes and validates its override', () => {
    expect(loadConfig().soak.idleStowMins).toBe(60);
    for (const minutes of [0, 30, 120]) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[soak]\nidleStowMins = ${minutes}\n`);
      expect(loadConfig().soak.idleStowMins).toBe(minutes);
    }
    for (const value of ['-1', '0.5', '"60"']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[soak]\nidleStowMins = ${value}\n`);
      expect(() => loadConfig()).toThrow('soak.idleStowMins must be a nonnegative whole number');
    }
  });
  it('defaults the idle-claim notice grace to 180 seconds and honors the soak override', () => {
    expect(loadConfig().soak.claimIdleNoticeSecs).toBe(180);
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[soak]\nclaimIdleNoticeSecs = 240\n');
    expect(loadConfig().soak.claimIdleNoticeSecs).toBe(240);
  });
  it('repo overrides global', () => {
    const r = resolveDispatch({ id: 'x', repo: 'myapp', brief: 'b' }, loadConfig());
    expect(r.harness).toBe('claude');
    expect(r.model).toBe('opus');
    expect(r.limits.wallClockSecs).toBe(100);
  });

  it('descriptor overrides repo', () => {
    const r = resolveDispatch(
      { id: 'x', repo: 'myapp', brief: 'b', model: 'haiku', env: { A: 'dispatch' }, limits: { wallClockSecs: 5 } },
      loadConfig(),
    );
    expect(r.model).toBe('haiku');
    expect(r.env.A).toBe('dispatch');
    expect(r.limits.wallClockSecs).toBe(5);
  });

  it('an unresolvable repo key fails the dispatch immediately', () => {
    expect(() => resolveDispatch({ id: 'x', repo: 'nope', brief: 'b' }, loadConfig())).toThrow(/unknown repo key/);
  });
});

describe('headless Codex settings', () => {
  const dispatch = { id: 'x', repo: 'myapp', brief: 'b', harness: 'codex' };
  it('keeps workspace-write by default, and leaves interactive defaults intact', () => {
    expect(resolveDispatch(dispatch, loadConfig())).toMatchObject({ codexSandbox: 'workspace-write', model: 'opus' });
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[harness.codex]\nheadless_sandbox = "danger-full-access"\nheadless_model = "gpt-6.1-sol"\ncli_path = "/opt/codex"\n');
    const cfg = loadConfig();
    expect(resolveDispatch(dispatch, cfg)).toMatchObject({ codexSandbox: 'danger-full-access', model: 'gpt-6.1-sol', codexCliPath: '/opt/codex' });
    expect(cfg.harness.model).toBe('sonnet');
    expect(cfg.repos.myapp.harness?.model).toBe('opus');
    expect(configPermissionMode(cfg, 'myapp', 'codex')).toBeUndefined();
    expect(resolveDispatch({ ...dispatch, harness: 'claude' }, cfg).model).toBe('opus');
  });
  it('prefers an explicit dispatch model, then repo headless settings over global headless settings', () => {
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[harness.codex]\nheadless_sandbox = "danger-full-access"\nheadless_model = "global"\ncli_path = "/global/codex"\n[repos.myapp.harness.codex]\nheadless_sandbox = "workspace-write"\nheadless_model = "repo"\ncli_path = "/repo/codex"\n');
    expect(resolveDispatch(dispatch, loadConfig())).toMatchObject({ codexSandbox: 'workspace-write', model: 'repo', codexCliPath: '/repo/codex' });
    expect(resolveDispatch({ ...dispatch, model: 'explicit' }, loadConfig()).model).toBe('explicit');
  });
  it.each(['harness.codex', 'repos.myapp.harness.codex'])('validates %s', (scope) => {
    for (const value of ['"read-only"', '""', 'true', '42', '["workspace-write"]']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[${scope}]\nheadless_sandbox = ${value}\n`);
      expect(() => loadConfig()).toThrow(`[${scope}].headless_sandbox must be`);
    }
    for (const value of ['""', '"  "', 'true', '42', '["gpt-6.1-sol"]']) {
      fs.writeFileSync(path.join(home, 'config.toml'), `[${scope}]\ncli_path = ${value}\n`);
      expect(() => loadConfig()).toThrow(`[${scope}].cli_path must be a non-empty string`);
      fs.writeFileSync(path.join(home, 'config.toml'), `[${scope}]\nheadless_model = ${value}\n`);
      expect(() => loadConfig()).toThrow(`[${scope}].headless_model must be a non-empty string`);
    }
  });
});

it('keeps records thirty days by default and accepts a separate configurable window', () => {
  expect(loadConfig().limits.recordRetentionDays).toBe(30);
  for (const days of [0, 1, 90]) {
    fs.writeFileSync(path.join(home, 'config.toml'), `[limits]\nretentionDays = 1\nrecordRetentionDays = ${days}\n`);
    expect(loadConfig().limits.recordRetentionDays).toBe(days);
  }
  for (const value of ['-1', '"thirty"', 'true', 'nan', 'inf']) {
    fs.writeFileSync(path.join(home, 'config.toml'), `[limits]\nrecordRetentionDays = ${value}\n`);
    expect(() => loadConfig()).toThrow('[limits].recordRetentionDays must be a non-negative number');
  }
});

describe('device pool', () => {
  it('parses the iOS and Android groups as name = description', () => {
    expect(loadConfig().devices).toEqual({ ios: {}, android: {} });
    fs.writeFileSync(
      path.join(home, 'config.toml'),
      `[devices.ios]
"iPhone 17 Pro" = "iPhone 17 Pro, iOS 26.3"
"iPhone Air" = "iPhone Air, iOS 26.3"

[devices.android]
"bao_test" = "Pixel 5, API 35"
"bao_wear" = "Wear OS, API 33"
`,
    );
    expect(loadConfig().devices).toEqual({
      ios: { 'iPhone 17 Pro': 'iPhone 17 Pro, iOS 26.3', 'iPhone Air': 'iPhone Air, iOS 26.3' },
      android: { bao_test: 'Pixel 5, API 35', bao_wear: 'Wear OS, API 33' },
    });
  });

  it('rejects unknown groups and non-string descriptions', () => {
    fs.writeFileSync(path.join(home, 'config.toml'), '[devices.windows]\n"Surface" = "Surface"\n');
    expect(() => loadConfig()).toThrow('[devices.windows] is not a device group');
    fs.writeFileSync(path.join(home, 'config.toml'), '[devices.ios]\n"iPhone 17" = 17\n');
    expect(() => loadConfig()).toThrow('[devices.ios]."iPhone 17" must be a description string');
  });
});

it('defaults stalled-park notices to five minutes and accepts an override', () => {
  expect(loadConfig().watch.stallSecs).toBe(300);
  fs.appendFileSync(path.join(home, 'config.toml'), '\n[watch]\nstallSecs = 120\n');
  expect(loadConfig().watch.stallSecs).toBe(120);
});
it.each(['-1', '"soon"', 'inf'])('rejects an invalid stall threshold %s', value => {
  fs.appendFileSync(path.join(home, 'config.toml'), `\n[watch]\nstallSecs = ${value}\n`);
  expect(() => loadConfig()).toThrow('[watch].stallSecs must be a non-negative number');
});
