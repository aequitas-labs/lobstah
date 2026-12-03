import { h, render } from 'preact';
import type { GlassSnapshot } from '@lobstah/core';
import {
  NO_OLDER,
  detailHash,
  detailFromHash,
  trapFromHash,
  decisionFromHash,
  reportFromHash,
  reportFromPath,
  threadFromHash,
} from '../src/glass-diff.js';
import {
  closeDecision,
  closeLightbox,
  closeModal,
  closeReportSheet,
  decisionNumberKey,
  loadSettings,
  loadStats,
  openDecision,
  receive,
  reviewRequest,
  routeReport,
  routeDetailView,
  routeDecision,
  sendAnswer,
  showModal,
  stepDecision,
} from './actions.js';
import { App } from './components/app.js';
import { ReportShell, loadReportView, markReportViewed } from './components/report-view.js';
import type { ReportViewState } from './components/report-view.js';
import { poll, setLive, startPolling } from './poll.js';
import { startPresence } from './presence.js';
import { loadLobHidden, loadPrefs } from './prefs.js';
import { currentRoute, onRoute } from './route.js';
import { closeThreadSheet, routeThread } from './thread-actions.js';
import { getState, initState, setState, subscribe } from './store.js';
import type { GlassState } from './store.js';
import { setBackend } from './backend.js';
import type { GlassBackend } from './backend.js';
import { setHost } from './host.js';
import type { GlassHost } from './host.js';

const initialState = (): GlassState => ({
  snapshot: undefined,
  route: currentRoute(),
  reportSheet: reportFromHash(location.hash),
  threadSheet: threadFromHash(location.hash),
  prefs: location.hash.startsWith('#review-') ? { ...loadPrefs(), repo: '', q: '' } : loadPrefs(),
  modal: detailFromHash(location.hash),
  detail: detailFromHash(location.hash)?.type === 'dispatch' ? { key: detailFromHash(location.hash)!.key } : null,
  older: NO_OLDER,
  olderLoading: null,
  olderError: null,
  stale: false,
  lobHidden: loadLobHidden(),
  focusResults: {},
  preview: new URLSearchParams(location.search).has('lob'),
  drafts: {},
  focusDecision: decisionFromHash(location.hash),
  decisionModal: decisionFromHash(location.hash) || location.hash === '#decisions' ? { key: decisionFromHash(location.hash) } : null,
  viewedHere: {},
  alertDismissed: [],
  lightbox: null,
  stats: null,
  statsError: null,
  settings: null,
  settingsError: null,
  statsFocus: null,
});

export function startGlassPage(source: GlassBackend, parts: GlassHost = {}): GlassPage {
  setBackend(source);
  setHost(parts);
  const reportKey = reportFromPath(location.pathname);
  const stops: Array<() => void> = [];
  if (reportKey !== null) stops.push(...startReportPage(reportKey));
  else stops.push(...startGlass());
  return {
    refresh: poll,
    live: setLive,
    apply: receive,
    repaint: () => setState({}),
    open(item) {
      pendingOpen = item;
      openPending();
    },
    stop() {
      for (const stop of stops.splice(0)) stop();
    },
  };
}

export interface GlassPage {
  refresh(): Promise<void>;
  live(open: boolean): void;
  apply(snapshot: GlassSnapshot): void;
  repaint(): void;
  open(item: { kind: 'dispatch' | 'trap'; id: string }): void;
  stop(): void;
}

let pendingOpen: { kind: 'dispatch' | 'trap'; id: string } | undefined;

function openPending(): void {
  const d = getState().snapshot;
  if (!pendingOpen || !d) return;
  const { kind, id } = pendingOpen;
  pendingOpen = undefined;
  if (kind === 'trap') {
    if (d.traps.some((t) => t.trapId === id)) {
      if (trapFromHash(location.hash) === id) history.replaceState(history.state, '', detailHash({ type: 'trap', key: id }));
      showModal('trap', id);
    }
  } else {
    const x = d.dispatches.find((v) => v.id === id);
    if (x) showModal('dispatch', `${x.lane}:${x.id}`);
  }
}

function startReportPage(key: string): Array<() => void> {
  initState(initialState());
  let view: ReportViewState = { state: 'loading' };
  const paint = () => render(h(ReportShell, { view, box: getState().lightbox }), document.body);
  document.title = 'report · lobstah glass';
  const unsubscribe = subscribe(paint);
  paint();
  const presence = startPresence(2000);
  void loadReportView(key).then((loaded) => {
    view = loaded;
    if (loaded.state === 'ready') document.title = `${loaded.report.title} · lobstah glass`;
    paint();
    void markReportViewed(loaded);
  });
  const escape = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && getState().lightbox) closeLightbox();
  };
  document.addEventListener('keydown', escape);
  return [unsubscribe, presence, () => document.removeEventListener('keydown', escape)];
}

function startGlass(): Array<() => void> {
  initState(initialState());
  const linkedTrap = trapFromHash(location.hash);
  if (linkedTrap) pendingOpen = { kind: 'trap', id: linkedTrap };

  let hadSnapshot = false;
  let reviewScrolled: string | null = null;
  let painting = false;
  let repaint = false;
  const paint = () => {
    if (painting) return void (repaint = true);
    painting = true;
    try {
      do {
        repaint = false;
        paintOnce();
      } while (repaint);
    } finally {
      painting = false;
    }
  };
  const paintOnce = () => {
    const state = getState();
    const firstSnapshot = !hadSnapshot && !!state.snapshot;
    render(h(App, { state }), document.body);
    hadSnapshot ||= !!state.snapshot;
    if (firstSnapshot) window.scrollTo(0, 0);
    if (!state.focusDecision) scrolledTo = null;
    scrollToDecision(state.focusDecision);
    const match = /^#review-(.+)$/.exec(location.hash);
    if (match) {
      let key: string;
      try {
        key = decodeURIComponent(match[1]!);
      } catch {
        return;
      }
      const row = [...document.querySelectorAll('[data-review]')].find((el) => el.getAttribute('data-review') === key);
      if (row && reviewScrolled !== key) {
        reviewScrolled = key;
        row.scrollIntoView?.({ block: 'center' });
      }
    } else reviewScrolled = null;
  };

  let scrolledTo: string | null = null;
  function scrollToDecision(key: string | null): void {
    if (!key || key === scrolledTo) return;
    const card = [...document.querySelectorAll('[data-decision]')].find((el) => el.getAttribute('data-decision') === key);
    if (!card) return;
    scrolledTo = key;
    card.scrollIntoView?.({ block: 'center' });
  }
  const unsubscribe = subscribe((state) => {
    paint();
    if (pendingOpen && state.snapshot) openPending();
  });
  paint();

  const unroute = onRoute((route) => {
    const report = reportFromHash(location.hash);
    routeReport(report);
    if (report !== null) return;
    const modal = detailFromHash(location.hash);
    const focusDecision = decisionFromHash(location.hash);
    if (focusDecision || location.hash === '#decisions') {
      if (history.state?.decisionEmbed) {
        const { decisionEmbed: _embedded, ...state } = history.state;
        history.replaceState(state, '', location.href);
        routeDetailView(null);
      }
      routeDecision({ key: focusDecision });
      return;
    }
    routeDecision(null);
    routeDetailView(modal);
    if (modal) return;
    routeThread(threadFromHash(location.hash));
    if (focusDecision !== getState().focusDecision) scrolledTo = null;
    setState({
      route,
      focusDecision,
      ...(location.hash.startsWith('#review-') ? { prefs: { ...getState().prefs, repo: '', q: '' } } : {}),
    });
    const linkedTrap = trapFromHash(location.hash);
    if (linkedTrap) {
      pendingOpen = { kind: 'trap', id: linkedTrap };
      openPending();
    }
    if (route === 'stats') void loadStats();
    if (route === 'settings') void loadSettings();
  });
  const typing = (t: HTMLElement | null): boolean =>
    !!t && (!!t.closest?.('input, textarea, select, [contenteditable]') || t.isContentEditable === true);
  const keys = (e: KeyboardEvent) => {
    const state = getState();
    const t = e.target as HTMLElement | null;
    if (e.key === 'Escape') {
      if (state.lightbox) closeLightbox();
      else if (state.decisionModal) {
        if (typing(t) && t!.closest?.('.dmodal')) {
          t!.blur();
          document.querySelector<HTMLElement>('.dmodal')?.focus();
        } else closeDecision();
      } else if (state.reportSheet) closeReportSheet();
      else if (!state.modal && !state.messageSheet && state.threadSheet) {
        if (typing(t)) t!.blur();
        else closeThreadSheet();
      } else closeModal();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229 || typing(t) || state.lightbox) return;
    if (state.decisionModal) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        stepDecision(e.key === 'ArrowLeft' ? -1 : 1);
      } else if (/^[1-9]$/.test(e.key)) {
        if (decisionNumberKey(Number(e.key))) e.preventDefault();
      } else if (e.key === 'Enter' && t?.matches?.('.dmodal .dopt.on') && state.decisionModal.key) {
        e.preventDefault();
        void sendAnswer(state.decisionModal.key);
      }
      return;
    }
    if (e.key === 'd' && !e.shiftKey && !state.modal) {
      e.preventDefault();
      openDecision();
    }
  };
  document.addEventListener('keydown', keys);
  const decisionLink = (event: MouseEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    const link = (event.target as Element | null)?.closest?.('a');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return;
    const key = decisionFromHash(url.hash);
    if (!key) return;
    event.preventDefault();
    setTimeout(() => openDecision(key), 0);
  };
  document.addEventListener('click', decisionLink);
  const presence = startPresence();
  const polling = startPolling();
  if (getState().route === 'stats') void loadStats();
  if (getState().route === 'settings') void loadSettings();
  return [
    unsubscribe,
    unroute,
    presence,
    polling,
    () => document.removeEventListener('keydown', keys),
    () => document.removeEventListener('click', decisionLink),
  ];
}
