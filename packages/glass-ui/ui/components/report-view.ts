import type { GlassReport } from '@lobstah/core';
import { backend } from '../backend.js';
import { html } from '../html.js';
import { getState } from '../store.js';
import type { Lightbox } from '../store.js';
import { LightboxView } from './lightbox.js';
import { ReportSection } from './report.js';
import { LinkedText } from './links.js';
import { useEffect, useState } from 'preact/hooks';
import { closeReportSheet } from '../actions.js';
import { Sheet } from './sheet.js';

export type ReportViewState =
  | { state: 'loading' }
  | { state: 'error'; error: string }
  | { state: 'ready'; report: GlassReport; text?: string; error?: string; token?: string };

export function ReportView({ view }: { view: ReportViewState }) {
  if (view.state === 'loading') return html`<main class="reportview"><div class="dim">loading…</div></main>`;
  if (view.state === 'error') return html`<main class="reportview"><div class="bad">${view.error}</div></main>`;
  const r = view.report;
  return html`<main class="reportview">
    <h1>${LinkedText(r.title)}</h1>
    <${ReportSection} r=${r} token=${view.token} text=${view.text !== undefined ? { text: view.text } : { error: view.error }} />
  </main>`;
}

export function ReportSheet({ reportKey }: { reportKey: string | null }) {
  const [view, setView] = useState<ReportViewState>({ state: 'loading' });
  useEffect(() => {
    if (!reportKey) return;
    let live = true;
    setView({ state: 'loading' });
    void loadReportView(reportKey).then((loaded) => {
      if (!live) return;
      setView(loaded);
      void markReportViewed(loaded);
    });
    return () => {
      live = false;
    };
  }, [reportKey]);
  if (!reportKey) return null;
  const title =
    view.state === 'ready' ? view.report.title : (getState().snapshot?.reports?.find((r) => r.key === reportKey)?.title ?? 'Report');
  return html`<${Sheet} page=${reportKey} title=${title} titleId="rsheet-title" onBack=${closeReportSheet}><${ReportView} view=${view} /><//>`;
}

export function ReportShell({ view, box }: { view: ReportViewState; box: Lightbox | null }) {
  return [html`<${ReportView} view=${view} />`, html`<${LightboxView} box=${box} />`];
}

export async function loadReportView(key: string): Promise<ReportViewState> {
  let report: GlassReport;
  let token: string | undefined;
  try {
    const res = await backend().report(key);
    if (!res.ok) return { state: 'error', error: `report not found (${res.status})` };
    token = res.token;
    report = res.data;
  } catch {
    return { state: 'error', error: 'report could not be read' };
  }
  try {
    const res = await backend().reportText(key);
    const page = res.ok ? { text: res.data } : { error: `report not found (${res.status})` };
    return { state: 'ready', report, ...page, ...(token ? { token } : {}) };
  } catch {
    return { state: 'ready', report, error: 'report could not be read' };
  }
}

export async function markReportViewed(view: ReportViewState): Promise<void> {
  if (view.state !== 'ready' || view.text === undefined || view.report.acked || !view.token) return;
  try {
    await backend().request('report-viewed', { key: view.report.key }, view.token);
  } catch {}
}
