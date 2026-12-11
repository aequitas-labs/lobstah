import type { Command } from './account.js';
import { ApiError } from './protocol.js';

const DEMO_BOAT = 'demo-boat';
const DEMO_SEAT = 'review-demo-seat';
const DEMO_WORKER = 'demo-worker';
const DEMO_REPO = 'demo-app';
const DEMO_REMOTE = 'github.com/lobstah-demo/app';

type DemoStep = Omit<Command, 'account' | 'key' | 'helm'> & { step: string; helm?: boolean };
type DemoResult = { status: number; value: unknown };
type DemoDocument = { id: string; title: string; kind: 'report' | 'decision'; file: 'report.md' | 'detail.md'; markdown: string; options: readonly string[]; dispatch?: string };

export const REVIEW_DEMO = {
  finishedDispatch: { id: 'update-date-library', brief: 'Update the date library to 3.2 and fix anything that breaks.' },
  finishedReport: 'Updated the date library to 3.2. Two date formats changed, so their tests now expect the new output. All checks pass.',
  runningDispatch: { id: 'release-notes', brief: 'Draft the release notes for version 1.4 from the merged pull requests.' },
  runningReport: 'Drafting the notes from 14 merged pull requests.',
  report: {
    id: 'date-library-report',
    title: 'Date library update',
    kind: 'report',
    file: 'report.md',
    dispatch: 'update-date-library',
    options: [],
    markdown: '# Date library update\n\nThe app now uses version 3.2 of the date library.\n\n- Two date formats changed, so their tests now expect the new output.\n- All checks pass.\n',
  },
  decision: {
    id: 'ship-1-4',
    title: 'Ship version 1.4 to everyone today?',
    kind: 'decision',
    file: 'detail.md',
    options: ['Ship it', 'Wait until Monday'],
    markdown: 'Version 1.4 passed every check and has run for a week with the test group.\n\n- **Ship it:** everyone gets 1.4 today.\n- **Wait until Monday:** the release goes out when the team is back.\n',
  },
} as const satisfies Record<string, unknown> & { report: DemoDocument; decision: DemoDocument };

export async function prepareReviewDemo(env: Env, person: string): Promise<void> {
  const account = env.ACCOUNTS.getByName(person);
  const prepared = (serialized: string): Record<string, unknown> => {
    const result = JSON.parse(serialized) as DemoResult;
    if (result.status >= 300) throw new ApiError(503, 'the review demo could not be prepared');
    return (result.value ?? {}) as Record<string, unknown>;
  };
  const demoCommand = ({ step, helm = false, ...command }: DemoStep): Command => ({ account: person, helm, key: `review-demo-${step}`, ...command });
  const send = async (step: DemoStep) => prepared(await account.handle(JSON.stringify(demoCommand(step))));
  const boat = await send({ step: 'boat', helm: true, personId: person, token: `review:${person}`, method: 'POST', path: 'boats', body: { name: DEMO_BOAT, permissions: ['work', 'helm'] } });
  const boatToken = String(boat.token);
  const asBoat = (step: string, path: string, body: unknown) => send({ step, token: boatToken, session: DEMO_SEAT, method: 'POST', path, body });
  const publish = async ({ id, title, kind, file, markdown, options, dispatch }: DemoDocument) => {
    await asBoat(id, 'documents', { id, title, kind, options, ...(dispatch ? { dispatch } : {}) });
    const upload = demoCommand({ step: `${id}-markdown`, token: boatToken, session: DEMO_SEAT, method: 'POST', path: `documents/${id}/files`, body: { name: file } });
    const uploaded = prepared(await account.upload(JSON.stringify(upload), new TextEncoder().encode(markdown)));
    await asBoat(`${id}-publish`, `documents/${id}/publish`, { markdown: String(uploaded.id), attachments: [] });
  };
  await asBoat('seat', 'helm/take', { session: DEMO_SEAT });
  for (const dispatch of [REVIEW_DEMO.finishedDispatch, REVIEW_DEMO.runningDispatch]) {
    await asBoat(`dispatch-${dispatch.id}`, 'dispatches', { ...dispatch, repo: DEMO_REPO, repoRemote: DEMO_REMOTE });
  }
  await asBoat('worker', 'workers/sign-on', { worker: DEMO_WORKER, repo: DEMO_REPO, repoRemote: DEMO_REMOTE, harness: 'claude' });
  for (const [dispatch, verb, note] of [[REVIEW_DEMO.finishedDispatch, 'done', REVIEW_DEMO.finishedReport], [REVIEW_DEMO.runningDispatch, 'working', REVIEW_DEMO.runningReport]] as const) {
    const claim = await asBoat(`claim-${dispatch.id}`, 'claims', { worker: DEMO_WORKER });
    await send({ step: `report-${dispatch.id}`, token: String(claim.token), method: 'POST', path: `dispatches/${dispatch.id}/report`, body: { verb, note } });
  }
  await publish(REVIEW_DEMO.report);
  await publish(REVIEW_DEMO.decision);
}
