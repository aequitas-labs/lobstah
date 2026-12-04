import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { DISPATCH_WINDOW } from '../src/card-changes.js';
import { authFixtures } from './auth-fixture.js';
import type { GlassCard } from '../../../packages/core/src/backend-model.js';

let sequence = 0;
const person = 'test-helm-a';
const stub = () => env.ACCOUNTS.getByName('a');
const call = (path: string, body?: unknown, token = person, session = 'helm') => SELF.fetch(`https://state.test/v1/accounts/a/${path}`, {
  method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Lobstah-Helm': session, 'Idempotency-Key': `projection-${++sequence}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const ok = async (response: Promise<Response>) => { const r = await response; expect(r.status, await r.clone().text()).toBe(200); return r; };
const job = (id: string) => ({ id, repo: 'repo', repoRemote: 'github.com/test/repo', brief: `Work on ${id}`, grounds: 'harbor' });

async function fullProjectionChanges(): Promise<Array<[string, string, string]>> {
  return runInDurableObject(stub(), (instance: Account) => {
    const { cards, cardChanges } = instance as unknown as { cards: { project(now: number): GlassCard[] }; cardChanges: { projectEverything(): void } };
    cardChanges.projectEverything();
    return cards.project(Date.now()).map((c) => [c.family, c.key, c.stateHash]);
  });
}
const glassView = async () => ({ cards: await (await call('cards')).json<GlassCard[]>(), glass: await (await call('glass')).json() });

let helm: { token: string; id: string };
beforeAll(async () => {
  await authFixtures();
  const issued = JSON.parse(await stub().handle(JSON.stringify({ account: 'a', helm: true, personId: 'a', token: person, method: 'POST', path: 'boats', key: 'projection-boat',
    body: { name: 'projection', permissions: ['work', 'helm', 'read'] } }))) as { value: { token: string; id: string } };
  helm = issued.value;
  await ok(call('helm/take', { session: 'seat', grounds: 'harbor' }, helm.token, 'seat'));
  await ok(call('workers/sign-on', { worker: 'worker', repo: 'repo', repoRemote: 'github.com/test/repo' }, helm.token));
});

it('projects only what each write changed, and a full projection afterwards finds nothing to change', async () => {
  let claim = '';
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['queue a dispatch', () => ok(call('dispatches', job('first'), helm.token, 'seat'))],
    ['claim it', async () => { claim = (await (await ok(call('claims', { worker: 'worker' }, helm.token))).json<{ token: string }>()).token; }],
    ['report working', () => ok(call('dispatches/first/report', { verb: 'working', note: 'on it' }, claim))],
    ['ask a question', () => ok(call('dispatches/first/report', { verb: 'needs-decision', note: 'which way?' }, claim))],
    ['frame it with a decision', async () => {
      await ok(call('documents', { id: 'which-way', kind: 'decision', title: 'Which way?', options: ['Left', 'Right'], dispatch: 'first', grounds: 'harbor' }, helm.token, 'seat'));
      await ok(call('documents/which-way/publish', {}, helm.token, 'seat'));
    }],
    ['answer the decision', () => ok(call('documents/which-way/answer', { option: 'Left' }))],
    ['ask again without a decision', () => ok(call('dispatches/first/report', { verb: 'blocked', note: 'stuck' }, claim))],
    ['acknowledge the question', async () => {
      const status = await (await call('dispatches/first')).json<{ status: { at: string } }>();
      await ok(call('dispatches/first/ack', { at: status.status.at }));
    }],
    ['publish a second decision', async () => {
      await ok(call('documents', { id: 'second-call', kind: 'decision', title: 'Ship it?', options: ['Yes', 'No'], dispatch: 'first' }, helm.token, 'seat'));
      await ok(call('documents/second-call/publish', {}, helm.token, 'seat'));
    }],
    ['withdraw it', () => ok(call('documents/second-call/withdraw', {}, helm.token, 'seat'))],
    ['send the helm a message', () => ok(call('requests', { id: 'note', kind: 'message', dispatch: 'first', text: 'Keep going' }))],
    ['land it', () => ok(call('dispatches/first/report', { verb: 'done', note: 'landed' }, claim))],
    ['release the helm', () => ok(call('helm/release', { grounds: 'harbor' }, helm.token, 'seat'))],
    ['take the helm again', () => ok(call('helm/take', { session: 'seat', grounds: 'harbor' }, helm.token, 'seat'))],
    ['queue and cancel another', async () => {
      await ok(call('dispatches', job('second'), helm.token, 'seat'));
      await ok(call('dispatches/second/cancel', {}, helm.token, 'seat'));
    }],
    [`push the first dispatches out of the newest ${DISPATCH_WINDOW}`, async () => {
      for (let i = 0; i < DISPATCH_WINDOW; i++) {
        if (i % 50 === 0) await runInDurableObject(stub(), (instance: Account) => (instance as unknown as { budgets: Map<string, unknown> }).budgets.clear());
        await ok(call('dispatches', job(`later-${i}`), helm.token, 'seat'));
      }
    }],
    ['run the alarm', () => runInDurableObject(stub(), (instance: Account) => instance.alarm())],
  ];
  for (const [step, run] of steps) {
    await run();
    const seen = await glassView();
    expect(await fullProjectionChanges(), `a full projection after "${step}" changed cards`).toEqual([]);
    expect(await glassView(), `the glass after "${step}"`).toEqual(seen);
  }
  const cards = (await glassView()).cards;
  expect(cards.find((c) => c.family === 'landed' && c.key === 'first')?.terminal?.state).toBe('resolved');
  expect(cards.find((c) => c.family === 'dispatch' && c.key === 'later-0')).toBeDefined();
}, 120_000);

it('projects everything again when a dispatch arrived that the change log did not see, as after a rollback', async () => {
  await runInDurableObject(stub(), (_instance: Account, state) => {
    state.storage.sql.exec("INSERT INTO dispatches(id,data,state) VALUES ('unseen',?,'queued')", JSON.stringify(job('unseen')));
  });
  await ok(call('helm/renew', { grounds: 'harbor' }, helm.token, 'seat'));
  await ok(call('workers/sign-on', { worker: 'other', repo: 'repo', repoRemote: 'github.com/test/elsewhere' }, helm.token));
  expect((await (await call('cards')).json<GlassCard[]>()).find((c) => c.family === 'dispatch' && c.key === 'unseen')).toBeDefined();
  expect(await fullProjectionChanges()).toEqual([]);
});
