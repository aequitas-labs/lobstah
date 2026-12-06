import { configuredTrapViews, listRoster, listTraps, listReservations, loadConfig, readRoster, repoTrapCount, trapAvailability, trapLabel, workerLabel, toonTable, type Config, type TrapRegistration, type WorkerConfig } from '@lobstah/core';
import { nextStartMode } from './throw.js';
import { failingWaitText, readTurnWaitRecords, turnWaitOwnerId } from './turn-waits.js';

function failingWaitsByTrap(): Map<string, string> {
  const failing = new Map<string, string>();
  for (const record of readTurnWaitRecords()) {
    const text = failingWaitText(record);
    if (!text) continue;
    const trapId = turnWaitOwnerId(record);
    failing.set(trapId, [failing.get(trapId), text].filter(Boolean).join('; '));
  }
  return failing;
}

function safeConfig(): Pick<Config, 'repos' | 'harness'> {
  try {
    return loadConfig();
  } catch {
    return { repos: {}, harness: {} };
  }
}

function liveWorker(r: TrapRegistration): string {
  const started = readRoster(r.trapId)?.startMode as WorkerConfig['permissionMode'] | undefined;
  const seen = r.config?.permissionMode ?? undefined;
  const permissionMode = (r.harness === 'codex' ? (started ?? seen) : (seen ?? started)) ?? null;
  return workerLabel({ ...r, config: { ...r.config, permissionMode } });
}

export function trapRows(now = Date.now(), repos?: readonly string[], cfg: Pick<Config, 'repos' | 'harness'> = safeConfig()) {
  const live = listTraps();
  const reservations = listReservations();
  const failingWaits = failingWaitsByTrap();
  const rows = live.map((r) => {
    const availability = trapAvailability(r, now);
    const hbAgeSecs = Math.max(0, Math.round((now - Date.parse(r.heartbeatAt)) / 1000));
    const heard = r.firstParkedAt === undefined ? 'never' : hbAgeSecs <= 10 ? 'now' : `${hbAgeSecs}s ago`;
    const failingWait = failingWaits.get(r.trapId);
    return {
      trap: `wt:${r.trapId}`, name: r.name, label: trapLabel(r), session: r.sessionId.slice(0, 8),
      worker: liveWorker(r), repo: r.configured ? `trap:${r.configured.profile} (${r.configured.grounds}, ${r.configured.surface})` : r.repo ?? '(addressed only)', worktree: r.worktree,
      claimed: availability.dispatch, availability: availability.text,
      listening: failingWait ? `${heard}; ${failingWait}` : heard,
      state: (availability.state === 'limited' ? 'limited' : undefined) as 'limited' | 'starting' | 'start-failed' | 'stowed' | 'ghosted' | undefined,
    };
  });
  for (const r of reservations) {
    const failed = r.failedAt !== undefined || now > Date.parse(r.deadline);
    rows.push({ trap: `wt:${r.trapId}`, name: r.name, label: trapLabel(r), session: '', worker: r.harness ?? '',
      repo: r.repo, worktree: r.worktree ?? '', claimed: undefined, availability: failed ? 'start failed' : 'starting',
      listening: failed ? 'start failed' : `starting (due in ${Math.max(0, Math.round((Date.parse(r.deadline) - now) / 1000))}s)`,
      state: failed ? 'start-failed' : 'starting' });
  }
  const present = new Set(rows.map((r) => r.trap));
  for (const r of listRoster()) {
    if (present.has(`wt:${r.trapId}`)) continue;
    const state = r.state === 'ghosted' ? 'ghosted' : 'stowed';
    rows.push({ trap: `wt:${r.trapId}`, name: r.name, label: trapLabel(r), session: r.sessionId.slice(0, 8),
      worker: workerLabel({ harness: r.profile?.harness ?? r.harness, model: r.profile?.model ?? r.model, config: { ...(r.profile?.config ?? r.config), permissionMode: nextStartMode(cfg, r) as WorkerConfig['permissionMode'] } }),
      repo: r.configured ? `trap:${r.configured.profile} (${r.configured.grounds}, ${r.configured.surface})` : r.repo ?? '(addressed only)', worktree: r.worktree, claimed: undefined, availability: state, listening: state, state });
  }
  return rows.filter((r) => !repos || r.repo.startsWith('trap:') || repos.includes(r.repo)).sort((a, b) => a.label.localeCompare(b.label));
}

export function repoTrapRows(cfg: Config, repos: readonly string[] = Object.keys(cfg.repos)) {
  return repos.map((repo) => repoTrapCount(cfg, repo)).map((r) => ({ repo: r.repo, traps: r.text }));
}

export function trapSummary(cfg: Config, repos?: readonly string[], now = Date.now()): string {
  const rows = trapRows(now, repos, cfg);
  return [
    ...(configuredTrapViews(cfg).length ? [toonTable('configured-traps', configuredTrapViews(cfg).map((profile) => ({ ...profile })), ['profile', 'grounds', 'surface', 'harness', 'capacity', 'state', 'cwd'])] : []),
    toonTable('repo-traps', repoTrapRows(cfg, repos), ['repo', 'traps']),
    ...(rows.length ? [toonTable('traps', rows, ['name', 'trap', 'worker', 'repo', 'availability', 'listening'])] : []),
  ].join('\n');
}
