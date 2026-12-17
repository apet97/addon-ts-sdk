import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { describe } from "vitest";
import { createD1Database } from "../src/stores/d1";
import { jobDatabaseTests, type Connections } from "./job-database-tests";

async function d1(): Promise<Connections> {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modules: true,
      script: 'export default {fetch(){return new Response("ok")}}',
      d1Databases: { DB: "job-tests" },
    }),
  );
  const connect = async () => createD1Database(await mf.getD1Database("DB"));
  return { first: await connect(), second: await connect(), close: () => mf.dispose() };
}

describe("D1 job database", () => jobDatabaseTests(d1));
