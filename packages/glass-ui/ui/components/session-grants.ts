import type { Grant } from '@lobstah/core';
import { html } from '../html.js';
import { closeModal, reviewRequest } from '../actions.js';
import { ExpandingCard } from './card.js';
import { RepoName, TRAP_MARK } from './common.js';
import type { Children } from '../html.js';
import { Button } from './button.js';

export function activeSessionGrants(grants: Grant[], now = Date.now()): Grant[] {
  return grants.filter((g) => g.mode === 'session' && !g.revokedAt && !!g.expiresAt && Date.parse(g.expiresAt) > now);
}

export function GrantChip({ session, grants = [] }: { session?: string; grants?: Grant[] }) {
  const now = Date.now();
  const covered = activeSessionGrants(grants, now).filter((g) => g.session === session);
  if (!session || !covered.length) return null;
  const remaining = Math.ceil((Math.max(...covered.map((g) => Date.parse(g.expiresAt!))) - now) / 60_000);
  const follow = (e: Event) => {
    e.stopPropagation();
    closeModal();
  };
  return html`<a class="badge grant-chip" href="#grants" onClick=${follow}>grant · ${remaining}m left</a>`;
}

export function grantExpiryText(expiresAt: string | undefined, now = Date.now()): string {
  if (!expiresAt) return 'Until revoked';
  const minutes = Math.ceil((Date.parse(expiresAt) - now) / 60_000);
  if (minutes <= 0) return 'Expired';
  return minutes < 120 ? `Expires in ${minutes} min` : `Expires in ${Math.round(minutes / 60)} h`;
}

function grantScopeText(grant: Grant): string {
  if (grant.trap) return `${TRAP_MARK} ${grant.trap}`;
  if (grant.mode === 'intent') return `Every trap in ${grant.repo}`;
  return 'Every trap';
}

function grantScope(grant: Grant): Children {
  return grant.mode === 'intent' && !grant.trap ? ['Every trap in ', RepoName(grant.repo ?? '')] : grantScopeText(grant);
}

function grantLead(grant: Grant): string {
  if (grant.intent) return grant.intent.text;
  if (grant.tools) return grant.tools;
  if (grant.path !== undefined) return `Write ${grant.path}`;
  return grant.match === 'prefix' ? `${grant.command} …` : (grant.command ?? '');
}

const midLine = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

const revokeButton = (revoke: () => Promise<string | undefined>) =>
  html`<${Button} action=${(e: Event) => {
    e.stopPropagation();
    return revoke();
  }} done="Grant revoked">Revoke<//>`;

const usesText = (uses: number) => `${uses} ${uses === 1 ? 'use' : 'uses'}`;

function StandingGrant({ grant, revoke }: { grant: Grant; revoke: () => Promise<string | undefined> }) {
  const patterns = grant.intent?.patterns ?? [];
  const context = `${grantScopeText(grant)} · ${midLine(grantExpiryText(grant.expiresAt))}`;
  return html`<${ExpandingCard}
    key=${grant.id}
    cls="standing-grant"
    title=${grantLead(grant)}
    titleAttr=${grantLead(grant)}
    state=${{ word: 'active', tone: 'ok', mark: 'edge' }}
    context=${[grantScope(grant), ` · ${midLine(grantExpiryText(grant.expiresAt))}`]}
    contextTitle=${context}
    action=${revokeButton(revoke)}
    more=${[
      html`<div>${usesText(grant.uses)}${grant.harness === 'any' ? '' : ` · ${grant.harness === 'codex' ? 'Codex' : 'Claude Code'}`}${grant.lastUsedAt && [' · last used ', html`<time datetime=${grant.lastUsedAt}>${new Date(grant.lastUsedAt).toLocaleString()}</time>`]}</div>`,
      patterns.length > 0 &&
        html`<ul class="grant-patterns">${patterns.map((item) => html`<li key=${item.kind + item.pattern}><code>${intentPatternLabel(item)}</code></li>`)}</ul>`,
      html`<div class="dim grant-id">${grant.id}</div>`,
    ]}
  />`;
}

function SessionGrant({ grant: g, revoke }: { grant: Grant; revoke: () => Promise<string | undefined> }) {
  const context = `Session ${g.session} · ${midLine(grantExpiryText(g.expiresAt))}`;
  return html`<${ExpandingCard}
    key=${g.id}
    title=${g.tools}
    titleAttr=${g.tools}
    state=${{ word: 'active', tone: 'ok', mark: 'edge' }}
    context=${context}
    contextTitle=${context}
    action=${revokeButton(revoke)}
    more=${[
      html`<div>${usesText(g.uses)} · expires <time datetime=${g.expiresAt}>${new Date(g.expiresAt!).toLocaleTimeString()}</time></div>`,
      g.command && html`<code class="grant-scope">${g.command} …</code>`,
      g.hosts?.length && html`<div class="grant-scope">Hosts ${g.hosts.join(', ')}</div>`,
      html`<div class="dim grant-id">${g.id}</div>`,
    ]}
  />`;
}

const intentPatternLabel = (item: { kind: string; pattern: string }): string =>
  item.kind === 'command' ? item.pattern : `${item.kind}:${item.pattern}`;

export function SessionGrants({ grants, standing = [] }: { grants: Grant[]; standing?: Grant[] }) {
  const revoke = (id: string) => async () => {
    return reviewRequest('grant-revoke', { id });
  };
  const active = activeSessionGrants(grants);
  const audit = active
    .flatMap((g) =>
      (g.audit ?? [])
        .slice()
        .reverse()
        .map((a) => ({ ...a, session: g.session, id: g.id })),
    )
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 20);
  return html`<section class="session-grants">${!active.length && !standing.length && html`<div class="empty">No active grants</div>`}${standing.length > 0 && html`<div class="cards standing-grants">${standing.map((grant) => html`<${StandingGrant} key=${grant.id} grant=${grant} revoke=${revoke(grant.id)} />`)}</div>`}<div class="cards">${active.map((g) => html`<${SessionGrant} key=${g.id} grant=${g} revoke=${revoke(g.id)} />`)}</div>${audit.length > 0 && html`<h2>Use log</h2><ul class="grant-audit">${audit.map((a, i) => html`<li key=${a.id + ':' + i}><time datetime=${a.at}>${new Date(a.at).toLocaleTimeString()}</time><code>${a.tool}</code>${a.hosts?.length ? html`<span>${a.hosts.join(', ')}</span>` : null}<span class="dim">Session ${a.session}</span></li>`)}</ul>`}</section>`;
}
