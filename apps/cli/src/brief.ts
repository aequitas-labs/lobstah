import {
  groundsList,
  displayGrounds,
  heartbeatHelm,
  helmLabel,
  helmOf,
  liveHelms,
  loadConfig,
  trapBySession,
  trapLabel,
  TITLE_REMINDERS,
  type Grounds,
  type HelmRegistration,
} from '@lobstah/core';
import { charter, trapDevicePoolLine } from './charter.js';
import { inspectSoakSite } from './soak-site.js';
import { buildTendReport } from './tend.js';
import { goalsContext, todoContext } from './todo.js';
import { glassPort, glassUrl, probeGlass } from './glass-lifecycle.js';

const SOAK_WHERE = '(in a linked worktree; from a primary checkout it creates one)';

export function signOnHelp(sessionId: string, opts: { holder?: HelmRegistration; groundsFlag?: string } = {}): string {
  const soak = `to work as a trap:   lobstah soak --session ${sessionId}     ${SOAK_WHERE}`;
  const cfg = loadConfig();
  const g = opts.groundsFlag ? ` --grounds ${displayGrounds(opts.groundsFlag, cfg)}` : '';
  if (opts.holder) {
    return [
      `the helm for grounds "${displayGrounds(opts.holder.grounds, cfg)}" is held by ${helmLabel(opts.holder)} (session ${opts.holder.sessionId.slice(0, 8)}).`,
      soak,
      `to displace it deliberately:   lobstah man helm --take --session ${sessionId}${g}`,
    ].join('\n');
  }
  return [`to take the helm:    lobstah man helm --session ${sessionId}${g}`, soak].join('\n');
}

function sessionGrounds(cwd: string | undefined): { grounds?: Grounds; placeholder?: string } {
  const cfg = loadConfig();
  const all = groundsList(cfg);
  if (all.length === 1) return { grounds: all[0] };
  const repoKey = cwd ? inspectSoakSite(cwd, cfg.repos)?.repoKey : undefined;
  const owned = repoKey !== undefined ? all.find((g) => g.repos.includes(repoKey)) : undefined;
  if (owned) return { grounds: owned };
  return { placeholder: `<${all.map((g) => g.name).join('|')}>` };
}

export function titleReminder(title: string, last = false): string {
  return (
    `lobstah: sign-on is not complete. Apply this title: ${title} (skip this if you have no tool that sets the session title). ` +
    `Then run \`lobstah soak title-set\`.` +
    (last ? ' This is the last reminder: if the command cannot run here, carry on; lobstah stops asking.' : '')
  );
}

export async function buildBriefContext(sessionId: string, cwd?: string): Promise<string> {
  let fleet = '';
  let glass = '';
  try {
    const r = buildTendReport();
    const waiting = r.attention.filter((a) => a.kind === 'question' || a.kind === 'watch').length;
    const toLook = r.attention.length - waiting;
    fleet =
      ` Fleet: ${r.verdict} (${r.counts.queued} queued, ${r.counts.active} active` +
      (waiting > 0 ? `, ${waiting} awaiting a human` : '') +
      (toLook > 0 ? `, ${toLook} to look at` : '') +
      ') — `lobstah` for the live view.';
  } catch {
  }
  try {
    const port = glassPort();
    if (await probeGlass(port)) glass = ` Glass: ${glassUrl(port)}.`;
  } catch {
  }
  fleet += glass;
  const helmReg = helmOf(sessionId);
  if (helmReg) {
    heartbeatHelm(helmReg.sessionId);
    const todos = todoContext(helmReg.grounds);
    const goals = goalsContext(helmReg.grounds);
    return (
      `lobstah: session id ${sessionId} — you hold the helm for grounds "${displayGrounds(helmReg.grounds, loadConfig())}" ` +
      `(\`lobstah man relieve --session ${sessionId}\` steps down).${fleet}\n\n` +
      charter({ name: helmReg.grounds, repos: helmReg.repos }) +
      (todos ? `\n\n${todos}` : '') +
      (goals ? `\n\n${goals}` : '')
    );
  }
  const workerTrap = trapBySession(sessionId);
  if (workerTrap) {
    const title =
      workerTrap.titlePending && (workerTrap.titleReminders ?? 0) < TITLE_REMINDERS ? `\n${titleReminder(workerTrap.titlePending)}` : '';
    const devicePoolLine = trapDevicePoolLine(loadConfig().devices);
    return `lobstah: session id ${sessionId} — this session mans trap ${trapLabel(workerTrap)} (it takes assigned work at turn end) and works in ${workerTrap.worktree}; \`lobstah stow\` signs it off.${fleet}${title}${devicePoolLine ? `\n${devicePoolLine}` : ''}`;
  }
  let help: string;
  try {
    const { grounds, placeholder } = sessionGrounds(cwd);
    const holder = grounds
      ? liveHelms(loadConfig().helm.ttlSecs * 1000).find((h) => h.grounds === grounds.name)
      : undefined;
    help = signOnHelp(sessionId, { holder, groundsFlag: placeholder });
  } catch {
    help = signOnHelp(sessionId);
  }
  return `lobstah: session id ${sessionId}.${fleet}\n\n${help}`;
}
