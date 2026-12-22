import type { D1DatabaseLike, D1PreparedStatementLike, D1ResultLike } from "../stores/d1";
import type { SqlValue } from "../stores/sql";

/** The part of a Miniflare instance that `localD1` uses. */
export interface LocalD1Runtime {
  dispatchFetch(
    url: string,
    init: { method: string; body: string },
  ): Promise<{ json(): Promise<unknown> }>;
}

/** The options of the Miniflare instance for `localD1`: one D1 database, and a Worker that passes queries to it. */
export const localD1Options: { modules: true; script: string; d1Databases: string[] } = {
  modules: true,
  d1Databases: ["DB"],
  script: `export default {
  async fetch(request, { DB }) {
    const { statements, batch } = await request.json();
    try {
      const prepared = statements.map(({ query, params }) => DB.prepare(query).bind(...params));
      return Response.json({ results: batch ? await DB.batch(prepared) : [await prepared[0].all()] });
    } catch (error) {
      return Response.json({ error: error.message });
    }
  },
};`,
};

/**
 * The D1 database of a Miniflare instance with `localD1Options`, for tests. Each query is one request to the Worker, and
 * so is each batch, which stays one transaction. The binding that Miniflare gives makes several requests for each query,
 * so tests with many queries take about three times as long with it.
 */
export function localD1(runtime: LocalD1Runtime): D1DatabaseLike {
  // JSON leaves out functions, so what goes to the Worker of a statement is its query and its parameters.
  const send = async (statements: readonly D1PreparedStatementLike[], batch: boolean) => {
    const body = JSON.stringify({ statements, batch });
    const response = await runtime.dispatchFetch("http://d1/", { method: "POST", body });
    const answer = (await response.json()) as { results: D1ResultLike[]; error?: string };
    if (answer.error !== undefined) throw new Error(answer.error);
    return answer.results;
  };
  const statement = (query: string, params: readonly SqlValue[]): D1PreparedStatementLike => {
    const prepared = {
      query,
      params,
      bind: (...next: SqlValue[]) => statement(query, next),
      all: async () => (await send([prepared], false))[0] ?? {},
    };
    return prepared;
  };
  return {
    prepare: (query) => statement(query, []),
    batch: (statements) => send(statements, true),
  };
}
