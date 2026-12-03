import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { COMPILED_BINARY, lobstahHome, onPath } from '@lobstah/core';

export type ServiceKind = 'daemon' | 'pick' | 'glass';

export interface ServiceSpec {
  kind: ServiceKind;
  nodePath: string;
  entry: string;
  pathEnv: string;
  home: string;
  logDir: string;
  port?: number;
}

function serviceArgs(spec: ServiceSpec): string[] {
  return [spec.nodePath, spec.entry, spec.kind, ...(spec.kind === 'glass' && spec.port ? ['--port', String(spec.port)] : [])].filter(Boolean);
}

function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderLaunchdPlist(spec: ServiceSpec): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>lobstah.${spec.kind}</string>
  <key>ProgramArguments</key>
  <array>
${serviceArgs(spec)
  .filter(Boolean)
  .map((a) => `    <string>${xml(a)}</string>`)
  .join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(spec.pathEnv)}</string>
    <key>LOBSTAH_HOME</key><string>${xml(spec.home)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(path.posix.join(spec.logDir, `${spec.kind}.log`))}</string>
  <key>StandardErrorPath</key><string>${xml(path.posix.join(spec.logDir, `${spec.kind}.err`))}</string>
</dict>
</plist>
`;
}

export function renderSystemdUnit(spec: ServiceSpec): string {
  return `[Unit]
Description=lobstah ${spec.kind}

[Service]
ExecStart=${serviceArgs(spec).join(' ')}
Restart=always
RestartSec=5
Environment=PATH=${spec.pathEnv}
Environment=LOBSTAH_HOME=${spec.home}
StandardOutput=append:${path.posix.join(spec.logDir, `${spec.kind}.log`)}
StandardError=append:${path.posix.join(spec.logDir, `${spec.kind}.err`)}

[Install]
WantedBy=default.target
`;
}

export function servicePathEnv(nodePath: string, home = os.homedir()): string {
  const dirs = [
    path.posix.dirname(nodePath),
    path.posix.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  return [...new Set(dirs)].join(':');
}

export function serviceFile(kind: ServiceKind): string {
  return process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'LaunchAgents', `lobstah.${kind}.plist`)
    : path.join(os.homedir(), '.config', 'systemd', 'user', `lobstah-${kind}.service`);
}

export function serviceInstalled(kind: ServiceKind): boolean {
  return fs.existsSync(serviceFile(kind));
}

export function restartCommand(kind: ServiceKind, platform: NodeJS.Platform = process.platform, uid = process.getuid?.() ?? 0): string[] {
  return platform === 'darwin'
    ? ['launchctl', 'kickstart', '-k', `gui/${uid}/lobstah.${kind}`]
    : ['systemctl', '--user', 'restart', `lobstah-${kind}.service`];
}

export function restartService(kind: ServiceKind): { ok: boolean; command: string; out: string } {
  if (process.platform === 'win32') throw new Error(`no service manager support on Windows`);
  const [cmd, ...args] = restartCommand(kind);
  const res = run(cmd!, args);
  return { ...res, command: [cmd, ...args].join(' ') };
}

function run(cmd: string, args: string[]): { ok: boolean; out: string } {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: res.status === 0, out: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim() };
}

export function installService(kind: ServiceKind, port?: number): { file: string; loaded: boolean; detail: string } {
  if (process.platform === 'win32') {
    throw new Error(`no service manager support on Windows — run \`lobstah ${kind}\` under your process manager of choice`);
  }
  const entry = COMPILED_BINARY ? '' : fs.realpathSync(process.argv[1]!);
  const spec: ServiceSpec = {
    kind,
    nodePath: process.execPath,
    entry,
    pathEnv: servicePathEnv(process.execPath),
    home: lobstahHome(),
    logDir: path.join(lobstahHome(), 'logs'),
    port,
  };
  if (kind !== 'glass' && !onPath('git', spec.pathEnv)) {
    throw new Error(`git is not reachable on the service PATH (${spec.pathEnv}) — the daemon cannot allocate worktrees`);
  }
  fs.mkdirSync(spec.logDir, { recursive: true });
  const file = serviceFile(kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  if (process.platform === 'darwin') {
    if (fs.existsSync(file)) run('launchctl', ['unload', file]);
    fs.writeFileSync(file, renderLaunchdPlist(spec));
    const load = run('launchctl', ['load', file]);
    return { file, loaded: load.ok, detail: load.ok ? `label lobstah.${kind}` : load.out };
  }
  fs.writeFileSync(file, renderSystemdUnit(spec));
  run('systemctl', ['--user', 'daemon-reload']);
  const enable = run('systemctl', ['--user', 'enable', '--now', `lobstah-${kind}.service`]);
  return { file, loaded: enable.ok, detail: enable.ok ? `unit lobstah-${kind}.service` : enable.out };
}

export function uninstallService(kind: ServiceKind): { file: string; removed: boolean } {
  if (process.platform === 'win32') throw new Error(`no service manager support on Windows`);
  const file = serviceFile(kind);
  if (process.platform === 'darwin') {
    if (fs.existsSync(file)) run('launchctl', ['unload', file]);
  } else {
    run('systemctl', ['--user', 'disable', '--now', `lobstah-${kind}.service`]);
  }
  const removed = fs.existsSync(file);
  if (removed) fs.unlinkSync(file);
  if (process.platform !== 'darwin') run('systemctl', ['--user', 'daemon-reload']);
  return { file, removed };
}
