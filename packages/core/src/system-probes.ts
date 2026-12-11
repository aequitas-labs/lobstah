import fs from 'node:fs';
import * as path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export type SystemProbe = 'heavy-memory' | 'worktree-processes' | 'cache-processes';

export interface SystemProbeFailure {
  probe: SystemProbe;
  reason: string;
}

const probes: readonly SystemProbe[] = ['heavy-memory', 'worktree-processes', 'cache-processes'];
const probeFile = (probe: SystemProbe): string => path.join(lobstahHome(), 'system-probes', `${probe}.json`);

function readProbeFailure(probe: SystemProbe): SystemProbeFailure | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(probeFile(probe), 'utf8')) as { reason?: unknown };
    return typeof value.reason === 'string' ? { probe, reason: value.reason } : undefined;
  } catch {
    return undefined;
  }
}

export function systemProbeFailures(): SystemProbeFailure[] {
  return probes.flatMap(probe => readProbeFailure(probe) ?? []);
}

export function systemProbeError(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error);
  const failure = error as { message?: unknown; stderr?: unknown; code?: unknown; status?: unknown };
  return String(failure.stderr ?? '').trim() || String(failure.message ?? failure.code ?? failure.status ?? error);
}

export function recordSystemProbe(probe: SystemProbe, reason?: string, log: (message: string) => void = console.error): void {
  const previous = readProbeFailure(probe)?.reason;
  if (previous === reason) return;
  const file = probeFile(probe);
  try {
    if (reason === undefined) fs.rmSync(file, { force: true });
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = uniqueTempPath(file);
      fs.writeFileSync(temp, JSON.stringify({ reason }));
      atomicRenameSync(temp, file);
    }
  } catch {
  }
  log(reason === undefined ? `${probe}: probe recovered` : `${probe}: probe failed: ${reason}`);
}
