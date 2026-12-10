import type { Db, ReportRow } from '../types.js';

/** Streams the rows of a parameterized SQL query; `limit` is applied as a bound LIMIT. */
export async function* sqlRows(
  db: Db,
  sql: string,
  params: unknown[],
  opts: { limit?: number },
): AsyncGenerator<ReportRow> {
  const p = [...params];
  let text = sql;
  if (opts.limit !== undefined) {
    p.push(opts.limit);
    text += ` LIMIT $${p.length}`;
  }
  const { rows } = await db.query<ReportRow>(text, p);
  for (const r of rows) yield r;
}
