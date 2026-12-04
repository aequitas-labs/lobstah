import { runInDurableObject } from 'cloudflare:test';

export type RowCounts = { read: number; written: number; heaviest: Array<{ query: string; read: number }> };

export async function rowCounts(stub: DurableObjectStub, fn: () => Promise<unknown>): Promise<RowCounts> {
  const statements: Array<{ query: string; cursor: { rowsRead: number; rowsWritten: number } }> = [];
  let restore = () => {};
  await runInDurableObject(stub, (_instance: unknown, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec;
    sql.exec = function (this: SqlStorage, ...args: Parameters<SqlStorage['exec']>) {
      const cursor = exec.apply(this, args);
      statements.push({ query: args[0].replace(/\s+/g, ' ').trim(), cursor });
      return cursor;
    } as SqlStorage['exec'];
    restore = () => {
      sql.exec = exec;
    };
  });
  try {
    await fn();
  } finally {
    await runInDurableObject(stub, () => restore());
  }
  const byQuery = new Map<string, number>();
  for (const s of statements) byQuery.set(s.query, (byQuery.get(s.query) ?? 0) + s.cursor.rowsRead);
  return {
    read: statements.reduce((n, s) => n + s.cursor.rowsRead, 0),
    written: statements.reduce((n, s) => n + s.cursor.rowsWritten, 0),
    heaviest: [...byQuery].map(([query, read]) => ({ query, read })).sort((a, b) => b.read - a.read).slice(0, 8),
  };
}

export async function statementsRun(stub: DurableObjectStub, fn: () => Promise<unknown>): Promise<string[]> {
  const queries: string[] = [];
  let restore = () => {};
  await runInDurableObject(stub, (_instance: unknown, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec;
    sql.exec = function (this: SqlStorage, ...args: Parameters<SqlStorage['exec']>) {
      queries.push(args[0].replace(/\s+/g, ' ').trim());
      return exec.apply(this, args);
    } as SqlStorage['exec'];
    restore = () => { sql.exec = exec; };
  });
  try {
    await fn();
  } finally {
    await runInDurableObject(stub, () => restore());
  }
  return queries;
}

export async function rowsWritten(stub: DurableObjectStub, fn: () => Promise<unknown>): Promise<number> {
  return (await rowCounts(stub, fn)).written;
}
