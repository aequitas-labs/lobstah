import { runInDurableObject } from 'cloudflare:test';

export async function rowsWritten(stub: DurableObjectStub, fn: () => Promise<unknown>): Promise<number> {
  const cursors: Array<{ rowsWritten: number }> = [];
  let restore = () => {};
  await runInDurableObject(stub, (_instance: unknown, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec;
    sql.exec = function (this: SqlStorage, ...args: Parameters<SqlStorage['exec']>) {
      const cursor = exec.apply(this, args);
      cursors.push(cursor);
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
  return cursors.reduce((n, c) => n + c.rowsWritten, 0);
}
