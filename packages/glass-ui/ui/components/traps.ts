import { HarnessIcon } from './harness-icon.js';
import { validDesktopStartLink } from '../../../core/src/desktop-start-link.js';
import type { DeviceView, Grant } from '@lobstah/core';
import { getState } from '../store.js';
import { GrantChip } from './session-grants.js';
import type { GlassTrapView as GlassTrap } from '../../src/glass-diff.js';
import type { SectionInputs } from '../../src/glass-diff.js';
import { catchCount } from '../../src/glass-diff.js';
import { html, type Children } from '../html.js';
import { setPrefs } from '../actions.js';
import { Button } from './button.js';
import { trapPageUrl } from '../../src/glass-diff.js';
import type { TrapAttentionReason, TrapGrouping } from '../../src/glass-diff.js';
import { Card, OpenIcon } from './card.js';
import {
  Harness,
  mailCell,
  opener,
  startCommands,
  Table,
  trapBoat,
  trapNow,
  trapDisplayName,
  trapOpen,
  trapScope,
  trapRow,
  trapStatus,
  trapWork,
  trapWorkText,
  windowAction,
  DesktopStartAction,
  RepoName,
} from './common.js';

const dim = (t: GlassTrap): string => (t.live || t.starting ? '' : ' dim');

function row(t: GlassTrap, grants: Grant[]) {
  const r = trapRow(t);
  return html`<tr key=${t.trapId} class=${'rowhead' + dim(t)} onClick=${opener('trap', t.trapId)}><td><b title=${`wt:${t.trapId}`}>${trapDisplayName(t)}</b><div class="trap-address dim">wt:${t.trapId}</div></td><td>${t.configured ? `trap:${t.configured.profile} · ${t.configured.grounds}` : (t.repo ?? '—')}</td><td class="grow">${t.worktree ?? ''}</td><td>${t.harness && html`<${Harness} worker=${t} cls="" compact />`}</td><td>${(t.sessionId ?? '').slice(0, 8)}<${GrantChip} session=${t.sessionId} grants=${grants} /></td><td>${trapNow(t)}${startCommands(t)}</td><td>${r.listen}</td><td>${r.hb}</td><td>${mailCell(t)}</td><td class="catchn" title="catches">🦞 ${catchCount(t.totalCatches ?? 0)}</td><td>${windowAction(t)}</td></tr>`;
}

export function trapTitleLink(trap: GlassTrap): Children {
  const open = (event: MouseEvent): void => {
    event.stopPropagation();
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
      event.preventDefault();
      opener('trap', trap.trapId)();
    }
  };
  return html`<a href=${trapPageUrl(trap.trapId)} onClick=${open}>${trapDisplayName(trap)}</a>`;
}

export function trapCard(t: GlassTrap, attention?: TrapAttentionReason): Children {
  const status = attention
    ? {
        word: attention,
        tone: attention === 'ghosted' || attention === 'start failed' || attention === 'blocked' ? ('bad' as const) : ('warn' as const),
      }
    : trapStatus(t);
  const boat = trapBoat(t);
  const scope = trapScope(t) || (t.live ? 'addressed bait only' : '');
  const open = trapOpen(t, OpenIcon);
  return html`<${Card}
    key=${t.trapId}
    title=${attention ? trapTitleLink(t) : trapDisplayName(t)}
    titleAttr=${`wt:${t.trapId}`}
    icon=${t.harness && html`<${Harness} worker=${t} cls="" compact />`}
    state=${{ word: status.word, tone: status.tone, mark: 'chip' }}
    context=${[
      t.repo && !t.configured ? RepoName(t.repo) : scope,
      html`<span class="catchn" title="catches">🦞 ${catchCount(t.totalCatches ?? 0)}</span>`,
    ]
      .filter(Boolean)
      .flatMap((part, i) => (i ? [' · ', part] : [part]))}
    contextTitle=${scope}
    now=${trapWork(t)}
    nowTitle=${trapWorkText(t)}
    foot=${(boat || open) && { left: boat && ['⛵ ', boat], right: open }}
    extra=${!attention && startCommands(t)}
    quiet=${!attention && !t.live && !t.starting}
    onClick=${opener('trap', t.trapId)}
  />`;
}

function inactiveTrap(trap: GlassTrap): boolean {
  return !!trap.starting?.failedAt || (!trap.live && !trap.starting && !trap.requested);
}

function groupedTraps(traps: GlassTrap[], grouping: TrapGrouping, view: SectionInputs['traps']['view'], grants: Grant[]): Children {
  const groups = new Map<string, GlassTrap[]>();
  for (const trap of traps) {
    const key =
      grouping === 'repo'
        ? trap.repo || (trap.configured ? 'Configured traps' : 'No repo')
        : grouping === 'harness'
          ? trap.harness || ''
          : trapStatus(trap).word;
    const members = groups.get(key) ?? [];
    members.push(trap);
    groups.set(key, members);
  }
  return [...groups]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([key, members]) => html`<section class="trap-group" key=${key} data-group=${key}>
    <h3>${grouping === 'harness' ? html`<${HarnessIcon} harness=${key} />` : grouping === 'status' ? key.charAt(0).toUpperCase() + key.slice(1) : key} <span class="dim">(${members.length})</span></h3>
    ${
      view === 'cards'
        ? html`<div class="cards">${members.map((trap) => trapCard(trap))}</div>`
        : Table(
            [
              'address',
              members.some((trap) => trap.configured) ? 'repo or profile' : 'repo',
              members.some((trap) => trap.configured) ? 'folder' : 'worktree',
              'harness',
              'session',
              'now',
              'listening',
              'heartbeat',
              'mail',
              'catches',
              'window',
            ],
            members.map((trap) => row(trap, grants)),
            'No traps',
          )
    }
  </section>`,
    );
}

function deviceHolder(device: DeviceView): string {
  if (!device.lease) return 'Free';
  const holder = `Leased by ${device.lease.trap ?? 'a person'}`;
  return device.lease.dispatch ? `${holder} for ${device.lease.dispatch.slice(0, 8)}` : holder;
}

export function Devices({ devices }: { devices: readonly DeviceView[] }): Children {
  if (!devices.length) return null;
  return html`<section class="trap-group" data-group="devices">
    <h3>Devices <span class="dim">(${devices.length})</span></h3>
    ${Table(
      ['device', 'group', 'covers', 'state', 'booted'],
      devices.map(
        (device) =>
          html`<tr key=${device.name}><td><b>${device.name}</b></td><td>${device.group === 'ios' ? 'iOS' : 'Android'}</td><td class="grow">${device.description}</td><td>${device.present ? deviceHolder(device) : html`<span class="bad">Not on this Mac</span>`}</td><td>${device.booted ? 'Booted' : '—'}</td></tr>`,
      ),
      'No devices',
    )}
  </section>`;
}

export function Traps({ inp, grants = [] }: { inp: SectionInputs['traps']; grants?: Grant[] }): Children {
  const list = inp.list.map((seat) => seat.x);
  const active = list.filter((trap) => !inactiveTrap(trap));
  const inactive = list.filter(inactiveTrap);
  const grouping = inp.groupBy ?? 'repo';
  const head = html`<div class="tabhead trap-controls"><div class="seg" role="group" aria-label="Group traps by">${(['repo', 'harness', 'status'] as const).map((choice) => html`<${Button} key=${choice} pressed=${grouping === choice} onClick=${() => setPrefs({ trapGroup: choice })}>${choice.charAt(0).toUpperCase() + choice.slice(1)}<//>`)}</div></div>`;
  const configured = inp.configured?.length
    ? html`<div class="cards configured-traps">${inp.configured.map((profile) => html`<div class="card"><div class="top"><b>trap:${profile.profile}</b><span class="badge">${profile.state}</span></div><div class="meta">${profile.grounds} · <${HarnessIcon} harness=${profile.harness} /> · ${profile.surface} · ${profile.capacity}</div>${profile.cwd && html`<div class="note">${profile.cwd}</div>`}${profile.pending?.length && html`<div class="note">Queued: ${profile.pending.join(', ')}</div>`}${profile.start && validDesktopStartLink(profile.start.url) && html`<${DesktopStartAction} url=${profile.start.url} />`}</div>`)}</div>`
    : null;
  return [
    head,
    configured,
    active.length ? groupedTraps(active, grouping, inp.view, grants) : html`<div class="empty">No traps soaking</div>`,
    html`<${Devices} devices=${getState().snapshot?.devices ?? []} />`,
    inactive.length > 0 &&
      html`<details class="trap-inactive"><summary>Stowed and ghosted (${inactive.length})</summary>${groupedTraps(inactive, grouping, inp.view, grants)}</details>`,
  ];
}
