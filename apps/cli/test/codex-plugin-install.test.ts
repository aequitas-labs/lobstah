import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { codexPluginInstallCommands, codexReleaseTag } from '../src/codex-plugin-install.js';
import { pluginRows } from '../src/doctor.js';
import { removeTempDir } from '../../../test/temp-dir.js';

let home: string;
const env = {};
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobstah-codex-install-'));
  fs.mkdirSync(path.join(home, '.codex'));
});
afterEach(() => removeTempDir(home));

function marketplace(ref?: string): void {
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), `[marketplaces.lobstah]\nsource_type = "git"\nsource = "https://github.com/aequitas-labs/lobstah.git"\n${ref === undefined ? '' : `ref = "${ref}"\n`}`);
}

const pluginArgs = (version: string) => codexPluginInstallCommands(version, { home, env })!.map(({ args }) => args.slice(args.indexOf('plugin')));

it('installs a new marketplace at the installed release tag before adding the plugin', () => {
  expect(pluginArgs('0.8.27')).toEqual([
    ['plugin', 'marketplace', 'add', 'aequitas-labs/lobstah', '--ref', 'plugin-v0.8.27'],
    ['plugin', 'add', 'lobstah@lobstah'],
  ]);
});

it.each([undefined, 'main', 'plugin-v0.8.26'])('replaces an existing marketplace at %s with the new release', (ref) => {
  marketplace(ref);
  expect(pluginArgs('0.8.27')).toEqual([
    ['plugin', 'marketplace', 'remove', 'lobstah'],
    ['plugin', 'marketplace', 'add', 'aequitas-labs/lobstah', '--ref', 'plugin-v0.8.27'],
    ['plugin', 'add', 'lobstah@lobstah'],
  ]);
});

it.each([undefined, 'main'])('doctor flags a Git marketplace at %s even without an enabled plugin', (ref) => {
  marketplace(ref);
  expect(pluginRows('0.8.27', { home, env })).toContainEqual(expect.objectContaining({
    check: 'Codex marketplace', status: 'warn', detail: expect.stringContaining('lobstah upgrade --codex-plugin'),
  }));
});

it.each(['plugin-v0.8.27', 'v0.8.27'])('doctor accepts the release tag %s', (ref) => {
  marketplace(ref);
  expect(pluginRows('0.8.27', { home, env })).toContainEqual({ check: 'Codex marketplace', status: 'ok', detail: `pinned to ${ref}` });
});

it('does not guess a release for a development build', () => {
  expect(() => codexReleaseTag('0.0.0-dev')).toThrow('Install a released lobstah CLI');
  expect(() => codexReleaseTag('main')).toThrow('Install a released lobstah CLI');
});
