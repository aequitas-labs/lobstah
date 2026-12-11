import * as fs from 'node:fs';
import type { DecisionReference } from './backend-model.js';
import type { Lane } from './types.js';
import { dispatchReportKey, listReports, readReport, reportMarkdownPath } from './reports.js';
import { fileReportKey, localReportPath } from './report-paths.js';

export function resolveReportReference(input: string, lane?: Lane): string | undefined {
  const key = /^(work|chore|helm):/.test(input) ? `report:${input}` : input;
  if (key.startsWith('report:') && reportMarkdownPath(key)) return key;
  for (const candidate of lane ? [lane] : ['work', 'chore'] as const) {
    const key = dispatchReportKey(input, candidate);
    if (reportMarkdownPath(key)) return key;
  }
  if (/^[a-f0-9]{8}$/.test(input)) {
    const matches = listReports().filter((report) => report.dispatch?.startsWith(input) && (!lane || report.lane === lane) && reportMarkdownPath(report.key));
    if (matches.length === 1) return matches[0]!.key;
  }
  const file = localReportPath(input);
  if (!file) return undefined;
  const stored = listReports().find((report) => {
    const markdown = reportMarkdownPath(report.key);
    return markdown && fs.realpathSync(markdown) === file;
  });
  return stored?.key ?? fileReportKey(file);
}

export function reportMentions(detail: string): DecisionReference[] {
  const found = new Map<string, string>();
  const paths = /(?:~\/|[A-Za-z]:[\\/]|\/)[^\n`<>"|]*?\.md\b/g;
  const dispatches = /\b[a-f0-9]{8}(?:-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?\b/g;
  const keys = /report:(?:(?:work|chore):[A-Za-z0-9-]+|helm:[A-Za-z0-9._-]+:[a-f0-9]{8})/g;
  for (const pattern of [keys, paths, dispatches]) {
    for (const match of detail.matchAll(pattern)) {
      const text = match[0];
      const key = resolveReportReference(text);
      if (key) found.set(text, key);
    }
  }
  return [...new Set(found.values())].map((key) => ({ kind: 'report', key }));
}

export function decisionReportReferences(card: { dispatch?: string; lane?: Lane; references?: DecisionReference[] }, detail: string): DecisionReference[] {
  const references = (card.references ?? []).filter((reference, index, all) => reference.kind !== 'report' || !all.slice(0, index).some((earlier) => earlier.kind === 'report' && earlier.key === reference.key));
  const mentioned = reportMentions(detail);
  const dispatch = card.dispatch && resolveReportReference(card.dispatch, card.lane);
  for (const key of [dispatch, ...mentioned.map((reference) => reference.key)]) {
    if (key && readReport(key) && !references.some((reference) => reference.kind === 'report' && reference.key === key)) references.push({ kind: 'report', key });
  }
  return references;
}
