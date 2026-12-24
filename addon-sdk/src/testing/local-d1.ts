import { builtin } from "./virtual-time";
import type { D1DatabaseLike, D1PreparedStatementLike, D1ResultLike } from "../stores/d1";
import type { SqlValue } from "../stores/sql";

/** The part of a Miniflare instance that `localD1` uses: its address on this machine. */
export interface LocalD1Runtime {
  readonly ready: Promise<URL>;
}

/** An unused connection ends before workerd ends it, which it does after 5 s. */
const IDLE_CONNECTION_MS = 4_000;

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
 * and `dispatchFetch` takes several times as long for one request, so a test with many queries is much slower with them.
 */
export function localD1(runtime: LocalD1Runtime): D1DatabaseLike {
  const http = builtin<typeof import("node:http")>("node:http");
  const agent = new http.Agent({ keepAlive: true, timeout: IDLE_CONNECTION_MS });
  const post = async (body: string) => {
    const url = await runtime.ready;
    return new Promise<string>((done, failed) => {
      const request = http.request(url, { method: "POST", agent }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("end", () => done(text)).on("error", failed);
      });
      request.on("error", failed).end(body);
    });
  };
  // JSON leaves out functions, so what goes to the Worker of a statement is its query and its parameters.
  const send = async (statements: readonly D1PreparedStatementLike[], batch: boolean) => {
    const answer = JSON.parse(await post(JSON.stringify({ statements, batch }))) as {
      results: D1ResultLike[];
      error?: string;
    };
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
