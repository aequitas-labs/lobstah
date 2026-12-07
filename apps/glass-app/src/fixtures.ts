import type { GlassReport, GlassSettings, GlassSnapshot } from '@lobstah/core';
import type { GlassBackend, GlassRead } from '../../../packages/glass-ui/ui/backend.js';

const filedAt = '2026-12-07T00:00:00.000Z';

export const fixtureReport: GlassReport = {
  key: 'fixture-geometry',
  title: 'Reading at the screen edges',
  author: 'Geometry fixture',
  filedAt,
  stateHash: 'fixture',
  bytes: 1024,
  attachments: [],
};

export const fixtureReportText: string = [
  '# A standalone report',
  'This report uses the shared glass reader with local fixture data. No sign-in or boat is connected.',
  ...Array.from(
    { length: 14 },
    (_, index: number): string =>
      `## Reading section ${index + 1}\n\nScroll, rotate the phone and change the text size. The reading surface should continue under the system bars while the text stays clear of them.\n\nThe lobster and star belong to this fixture build. Nothing here sends a message, starts a worker or changes a boat.`,
  ),
].join('\n\n');

export const fixtureSnapshot: GlassSnapshot = {
  now: filedAt,
  version: '0.1.0-fixture',
  repoUrl: '',
  helms: [],
  traps: [],
  notices: [],
  watches: [],
  dispatches: [],
  prs: [],
  stacks: [],
  attention: [],
  landed: [],
  attentionKinds: [],
  reports: [fixtureReport],
  goals: [
    {
      grounds: 'Fixture',
      date: '2026-12-07',
      lines: [
        'Check Deck and Configuration against the navigation strip.',
        'Open the standalone report and inspect the reading surface.',
        'Rotate, enlarge text and open the keyboard.',
      ],
    },
  ],
};

const fixtureSettings: GlassSettings = {
  file: 'Local fixture data',
  versions: { match: true, text: 'Fixture only · No live auth', rows: [{ name: 'Shell', version: '0.1.0', note: 'Capacitor 8.6.3' }] },
  grounds: [{ name: 'Fixture', repos: ['geometry'] }],
  repos: [{ key: 'geometry', traps: { used: 0, limit: 1 }, rows: [{ key: 'source', value: 'Bundled fixtures', source: 'config' }] }],
  sections: [
    {
      title: 'Connection',
      rows: [
        { key: 'live auth', value: 'None', source: 'config' },
        { key: 'boat access', value: 'None', source: 'config' },
      ],
    },
  ],
};

const found = <T>(data: T): GlassRead<T> => ({ ok: true, status: 200, data });
const missing = <T>(): GlassRead<T> => ({ ok: false, status: 404 });
const refuseMutation = (): never => {
  throw new Error('Fixture builds cannot change a boat.');
};

export const fixtureBackend: GlassBackend = {
  capabilities: { tabs: ['deck', 'reports', 'settings'], actions: new Set(), daemon: false },
  pollMs: 60_000,
  poll: async () => ({ kind: 'snapshot', snapshot: fixtureSnapshot, etag: 'fixture' }),
  snapshot: async () => fixtureSnapshot,
  dispatch: async () => missing(),
  decision: async () => missing(),
  older: async () => missing(),
  stats: async () => missing(),
  settings: async () => found(fixtureSettings),
  request: async () => refuseMutation(),
  focus: async () => refuseMutation(),
  presence: async () => found(null),
  report: async (key: string) => (key === fixtureReport.key ? found(fixtureReport) : missing()),
  reportText: async (key: string) => (key === fixtureReport.key ? found(fixtureReportText) : missing()),
  fileUrl: () => '',
};
