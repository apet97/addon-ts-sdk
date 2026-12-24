import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { createD1Database, migrate, sql, type D1DatabaseLike } from "../src/stores/d1";
import { localD1, localD1Options } from "../src/testing";
import { projectionRowTests } from "./projection-rows";

const runtime = new Miniflare(convertV4MiniflareOptions(localD1Options));
afterAll(() => runtime.dispose());

/** The same database through both ways: the requests that each one makes are different, and nothing else. */
const ways: [string, () => Promise<D1DatabaseLike>][] = [
  ["localD1", async () => localD1(runtime)],
  ["the binding of Miniflare", () => runtime.getD1Database("DB")],
];

beforeEach(async () => {
  const db = await runtime.getD1Database("DB");
  await db.batch([
    db.prepare("DROP TABLE IF EXISTS notes"),
    db.prepare("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT, hours REAL)"),
  ]);
});

describe.each(ways)("a D1 database through %s", (_, open) => {
  it("gives rows, runs a batch as one transaction and fails with the text of D1", async () => {
    const db = await open();
    const insert = db.prepare("INSERT INTO notes (id, text, hours) VALUES (?, ?, ?)");
    await db.batch([insert.bind(1, "café ☕ 'x'", 1.5), insert.bind(2, null, 9007199254740991)]);
    const rows = async () => (await db.prepare("SELECT * FROM notes ORDER BY id").all()).results;
    const saved = [
      { id: 1, text: "café ☕ 'x'", hours: 1.5 },
      { id: 2, text: null, hours: 9007199254740991 },
    ];
    expect(await rows()).toEqual(saved);
    expect((await db.prepare("SELECT text FROM notes WHERE id = ?").bind(3).all()).results).toEqual(
      [],
    );

    await expect(db.batch([insert.bind(3, "new", 1), insert.bind(1, "again", 1)])).rejects.toThrow(
      /D1_ERROR: UNIQUE constraint failed: notes\.id/,
    );
    expect(await rows()).toEqual(saved);
    await expect(db.prepare("SELECT * FROM missing").all()).rejects.toThrow(
      /D1_ERROR: no such table: missing/,
    );
    // D1 takes 100 parameters. SQLite takes more, so tests on it do not see this.
    const many = Array.from({ length: 101 }, (_, index) => index);
    await expect(
      db
        .prepare(`SELECT ${many.map(() => "?").join(", ")}`)
        .bind(...many)
        .all(),
    ).rejects.toThrow(/too many SQL variables/);
  });
});

projectionRowTests(async () => createD1Database(localD1(runtime)));

it("makes one request for each query and for each batch, and runs the stores of the kit", async () => {
  let requests = 0;
  const counter = createServer(async (request, response) => {
    requests++;
    const answer = await fetch(await runtime.ready, { method: "POST", body: await text(request) });
    response.end(await answer.text());
  }).listen(0, "127.0.0.1");
  onTestFinished(() => void counter.close().closeAllConnections());
  await once(counter, "listening");
  const { port } = counter.address() as AddressInfo;
  const d1 = localD1({ ready: Promise.resolve(new URL(`http://127.0.0.1:${port}`)) });
  await d1.prepare("SELECT ? AS n").bind(1).all();
  expect(requests).toBe(1);
  await d1.batch([d1.prepare("SELECT 1"), d1.prepare("SELECT ?").bind(2)]);
  expect(requests).toBe(2);

  const db = createD1Database(d1);
  const statements = ["CREATE TABLE totals (n INTEGER)", "INSERT INTO totals VALUES (7)"];
  await migrate(db, { namespace: "local-d1-test", migrations: [{ version: 1, statements }] });
  expect(await db.run(sql("SELECT n FROM totals"))).toEqual([{ n: 7 }]);
});
