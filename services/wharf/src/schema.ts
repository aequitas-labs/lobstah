export const INDEXED_LOOKUPS_SCHEMA = 'indexed-lookups-4';

export function unseenThreadResponse(reader: string): string {
  const seenThrough = `$.readers.${JSON.stringify(reader)}.seenThrough`.replaceAll("'", "''");
  return `(coalesce(json_extract(data,'$.responseSeq'),0)>coalesce(json_extract(data,'${seenThrough}'),0))`;
}

export function hasColumn(sql: SqlStorage, table: string, column: string): boolean {
  return sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column);
}

export function migrateToIndexedLookups(sql: SqlStorage, threadReader: string): void {
  sql.exec(`
    CREATE INDEX IF NOT EXISTS slack_delivery_pending ON slack_deliveries(next_at) WHERE want>sent;
    CREATE INDEX IF NOT EXISTS slack_repost_pending ON slack_reposts(next_at) WHERE want>sent;
    CREATE INDEX IF NOT EXISTS helm_thread_updated ON helm_threads(json_extract(data,'$.updatedAt'));
    CREATE INDEX IF NOT EXISTS helm_thread_unseen ON helm_threads(${unseenThreadResponse(threadReader)});
  `);
  if (!hasColumn(sql, 'dispatches', 'parent')) {
    sql.exec('ALTER TABLE dispatches ADD COLUMN parent TEXT');
    sql.exec("UPDATE dispatches SET parent=json_extract(data,'$.target.parentDispatch') WHERE json_extract(data,'$.target.parentDispatch') IS NOT NULL");
  }
  sql.exec('CREATE INDEX IF NOT EXISTS dispatch_parent ON dispatches(parent)');
  if (!hasColumn(sql, 'card_answers', 'state')) {
    sql.exec('ALTER TABLE card_answers ADD COLUMN state TEXT');
    sql.exec('ALTER TABLE card_answers ADD COLUMN at TEXT');
    sql.exec("UPDATE card_answers SET state=json_extract(data,'$.state'), at=json_extract(data,'$.at')");
  }
  if (!hasColumn(sql, 'card_sources', 'hash')) sql.exec('ALTER TABLE card_sources ADD COLUMN hash TEXT');
  sql.exec(`
    CREATE INDEX IF NOT EXISTS card_answer_source ON card_answers(source, state, at);
    CREATE INDEX IF NOT EXISTS card_answer_state ON card_answers(state, at);
    CREATE INDEX IF NOT EXISTS card_answer_card ON card_answers(card);
  `);
}
