import { DatabaseSync } from "node:sqlite";
import { onTestFinished } from "vitest";
import {
  createD1Database,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from "../src/stores/d1";
import type { SqlRow, SqlValue } from "../src/stores/sql";

/** The most parameters that D1 takes in one statement. SQLite takes more. */
const PARAMETERS = 100;

/**
 * A D1 database in this process, on SQLite in memory. It counts its queries as Cloudflare does for its limit of 1,000
 * in one invocation (paid plan): a batch is one query. After `invocation(limit)` it refuses each query past the limit, as
 * Cloudflare does, until the next call. It refuses a statement with too many parameters, as D1 does. The `workerd` tests
 * run on D1 itself.
 */
export function countedD1() {
  const sqlite = new DatabaseSync(":memory:");
  onTestFinished(() => sqlite.close());
  let queries = 0;
  let last = Number.POSITIVE_INFINITY;
  const count = () => {
    if (queries >= last)
      throw new Error("D1_ERROR: Too many API requests by single Worker invocation.");
    queries++;
  };
  const reads = new WeakMap<object, () => { results: SqlRow[] }>();
  const statement = (query: string, params: SqlValue[] = []): D1PreparedStatementLike => {
    const read = () => {
      if (params.length > PARAMETERS) throw new Error("D1_ERROR: too many SQL variables");
      return { results: sqlite.prepare(query).all(...params) as SqlRow[] };
    };
    const prepared: D1PreparedStatementLike = {
      bind: (...next) => statement(query, next),
      async all() {
        count();
        return read();
      },
    };
    reads.set(prepared, read);
    return prepared;
  };
  const binding: D1DatabaseLike = {
    prepare: (query) => statement(query),
    async batch(statements) {
      count();
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((item) => reads.get(item)!());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return {
    db: createD1Database(binding),
    queries: () => queries,
    invocation(limit = Number.POSITIVE_INFINITY) {
      last = queries + limit;
    },
  };
}
