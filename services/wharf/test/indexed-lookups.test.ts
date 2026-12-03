import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import type { Account } from '../src/account.js';
import { migrateToIndexedLookups } from '../src/schema.js';

it('backfills stored columns for answers and assistance steps written before the indexed lookups', async () => {
  await runInDurableObject(env.ACCOUNTS.getByName('migrating'), (_instance: Account, state) => {
    const sql = state.storage.sql;
    sql.exec('DROP INDEX card_answer_source; DROP INDEX card_answer_state; DROP INDEX card_answer_card; DROP INDEX dispatch_parent');
    sql.exec('ALTER TABLE card_answers DROP COLUMN state; ALTER TABLE card_answers DROP COLUMN at; ALTER TABLE dispatches DROP COLUMN parent');
    const at = '2026-12-03T20:00:00.000Z';
    sql.exec('INSERT INTO card_answers VALUES (?,?,?,?)', 'pending-answer', 7, 'boat:north', JSON.stringify({ id: 'pending-answer', state: 'pending', at }));
    sql.exec('INSERT INTO card_answers VALUES (?,?,?,?)', 'applied-answer', 7, 'boat:north', JSON.stringify({ id: 'applied-answer', state: 'applied', at }));
    sql.exec("INSERT INTO dispatches(id,data,state) VALUES (?,?,'queued')", 'child', JSON.stringify({ id: 'child', brief: 'help', target: { kind: 'configured-trap', profile: 'p', grounds: 'g', surface: 'cli', parentDispatch: 'parent' } }));
    sql.exec("INSERT INTO dispatches(id,data,state) VALUES (?,?,'queued')", 'plain', JSON.stringify({ id: 'plain', brief: 'work', repo: 'repo', repoRemote: 'github.com/test/repo' }));

    migrateToIndexedLookups(sql);
    migrateToIndexedLookups(sql);

    expect(sql.exec('SELECT id,state,at FROM card_answers ORDER BY id').toArray()).toEqual([
      { id: 'applied-answer', state: 'applied', at }, { id: 'pending-answer', state: 'pending', at },
    ]);
    expect(sql.exec('SELECT id,parent FROM dispatches ORDER BY id').toArray()).toEqual([{ id: 'child', parent: 'parent' }, { id: 'plain', parent: null }]);
    const plan = sql.exec<{ detail: string }>("EXPLAIN QUERY PLAN SELECT data FROM card_answers WHERE source=? AND state='pending' ORDER BY at LIMIT 50", 'boat:north').toArray();
    expect(plan.map((p) => p.detail).join('\n')).toContain('card_answer_source');
  });
});
