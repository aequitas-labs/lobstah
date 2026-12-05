import type { BackendStatus, DispatchView, WharfDocument, WharfFile, WharfHumanRequest } from '../../core/src/backend-model.js';
export type { DispatchView, WharfDocument, WharfFile, WharfHumanRequest };
export interface Boat {
  id: string;
  name: string;
  revoked: number;
  permissions: string[];
  repos: string[];
  lastCheckIn: string | null;
}
export interface Worker {
  id: string;
  boat: string;
  boatName: string;
  repoRemote?: string;
  target?: import('../../core/src/configured-trap-model.js').ConfiguredTrapTarget;
  lastCheckIn: string;
  current: string | null;
  live: boolean;
  harness?: string;
  session?: string;
  tmuxPane?: string;
}
export interface WharfGlass {
  threads?: import('@lobstah/core').ThreadSummary[];
  threadGrounds?: string[];
  messageLimits?: import('@lobstah/core').GlassSnapshot['answerLimits'];
  boats: Boat[];
  workers: Worker[];
  documents: WharfDocument[];
  helmLive: boolean;
}
export interface WharfDetail extends DispatchView {
  reports: BackendStatus[];
  messages: { id: string; text: string; received: boolean }[];
  files: WharfFile[];
}
export function resume(worker: Worker): string | undefined {
  if (!worker.session || !/^[A-Za-z0-9_-]{1,128}$/.test(worker.session)) return;
  if (worker.harness === 'claude') return `claude --resume ${worker.session}`;
  if (worker.harness === 'codex') return `codex resume ${worker.session}`;
}
export function attachCommand(worker: Worker): string | undefined {
  if (!worker.tmuxPane || !/^%(0|[1-9][0-9]*)$/.test(worker.tmuxPane)) return;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(worker.boatName)) return;
  return `ssh ${worker.boatName} -t tmux -L lobstah attach -r -t ${worker.tmuxPane}`;
}
