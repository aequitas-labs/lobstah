export interface ConfiguredTrapProfile {
  harness: 'claude' | 'codex';
  surface: 'claude-desktop' | 'terminal';
  grounds: string;
  cwd?: string;
  terminal?: 'terminal' | 'iterm' | 'tmux';
  maxInstances: number;
}

export interface ConfiguredTrapLocation {
  profile: string;
  grounds: string;
  surface: ConfiguredTrapProfile['surface'];
}

export interface ConfiguredTrapTarget extends ConfiguredTrapLocation {
  kind: 'configured-trap';
  parentDispatch?: string;
}

export interface RepoDispatchTarget {
  kind: 'repo';
  repo: string;
}

export const CONFIGURED_TRAP_INSTRUCTION = 'You are a repo-less trap assigned an inspection or reversible UI step. File findings or screenshots for the original dispatch; its worker keeps ownership of repo changes and the PR.';
