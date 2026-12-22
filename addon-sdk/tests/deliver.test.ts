import { emulateAddon, type AddonEmulator } from "@apet97/clockify115-testkit/addon";
import { createHmac } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import {
  addressProblem,
  defineAddon,
  job,
  type AddonJobContext,
  type DeliveryMessage,
  type DeliveryResult,
  type LostAnswer,
} from "../src/define";
import { DEFAULT_MAX_SENDS, DELIVERY_CLAIM_MS, FIRST_RETRY_MS } from "../src/define/deliver";
import { createPostgresDatabase } from "../src/stores/postgres";
import { sql, type SqlDatabase, type SqlStatement } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { testReceiver, type ReceiverAnswer } from "../src/testing";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const origin = "https://messages.example";
const postgresUrl = process.env.CLOCKIFY_TEST_POSTGRES_URL;

async function database(store: "sqlite" | "postgres"): Promise<SqlDatabase> {
  if (store === "sqlite") {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    return db;
  }
  const pool = new pg.Pool({ connectionString: postgresUrl });
  const schema = "deliver_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  onTestFinished(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });
  return createPostgresDatabase(pool, { schema });
}

type Run = (ctx: AddonJobContext) => unknown;

/** An installed add-on with one job that runs what a test gives it, a clock that a test moves, and a receiver. */
async function bench(
  lostAnswer: LostAnswer | null = "leave",
  store: "sqlite" | "postgres" = "sqlite",
  reply?: Parameters<typeof testReceiver>[0],
) {
  const stored = await database(store);
  let beforeWrite: ((statement: SqlStatement) => Promise<unknown>) | undefined;
  const db: SqlDatabase = {
    dialect: stored.dialect,
    async run(statement) {
      await beforeWrite?.(statement);
      return stored.run(statement);
    },
    async atomic(statements) {
      for (const statement of statements) await beforeWrite?.(statement);
      return stored.atomic(statements);
    },
  };
  const receiver = await testReceiver(reply);
  onTestFinished(() => receiver.close());
  let run: Run = () => undefined;
  const addon = defineAddon({
    key: "messages",
    name: "Messages",
    baseUrl: origin,
    store,
    ...(lostAnswer && { delivery: { lostAnswer } }),
    jobs: { send: job({ concurrency: "parallel", run: (ctx) => run(ctx as AddonJobContext) }) },
  });
  const { manifest } = await addon.compile();
  const clock: AddonEmulator = emulateAddon({
    manifest,
    handler: (request) => app.fetchHandler(request),
  });
  onTestFinished(() => clock.close());
  let time = Date.parse("2026-12-14T09:00:00Z");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const boot = (): ReturnType<typeof addon.instantiate> =>
    addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: clock.fetch,
      db,
      codec: createClockifyAesGcmTokenCodec(key),
      now: () => time,
      onError: () => undefined,
    });
  const app: Awaited<ReturnType<typeof boot>> = await boot();
  onTestFinished(() => app.shutdown());
  expect((await clock.sendLifecycle("INSTALLED")).ok).toBe(true);
  const identity = { workspaceId: clock.workspaceId, addonId: clock.addonId };
  async function start<T>(
    next: (ctx: AddonJobContext) => T,
    subjectId: string = crypto.randomUUID(),
  ) {
    run = next;
    const links = app.links(identity);
    const started = await app.jobs
      .forInstallation(identity, async () => ({
        settings: {},
        clockify: {} as never,
        links,
        storage: {} as never,
        secrets: {} as never,
        now: () => time,
      }))
      .start("send", { subjectId });
    if (started.status !== "started") throw new Error(started.reason);
    return started.completion;
  }
  const message = (fields: Partial<DeliveryMessage> = {}): DeliveryMessage => ({
    id: "report-1",
    url: receiver.origin + "/hook",
    body: { hours: 7.5 },
    localOrigin: receiver.origin,
    ...fields,
  });
  return {
    db,
    clock,
    receiver,
    start,
    message,
    boot,
    /** Bring one message in a job run of its own. */
    async deliver(fields: Partial<DeliveryMessage> = {}): Promise<DeliveryResult> {
      const done = await start((ctx) => ctx.deliver(message(fields)));
      if (done.status !== "succeeded") throw new Error(JSON.stringify(done));
      return done.result as DeliveryResult;
    },
    /** Bring several messages in one job run, in this order. Returns the status of each. */
    async run(...messages: Partial<DeliveryMessage>[]): Promise<string[]> {
      const done = await start(async (ctx) => {
        const results = [];
        for (const fields of messages) results.push((await ctx.deliver(message(fields))).status);
        return results;
      });
      if (done.status !== "succeeded") throw new Error(JSON.stringify(done));
      return done.result as string[];
    },
    /** Run `action` once, just before the first write whose text matches. */
    before(text: RegExp, action: () => Promise<unknown>) {
      beforeWrite = async (statement) => {
        if (!text.test(statement.sql)) return;
        beforeWrite = undefined;
        await action();
      };
    },
    later(ms: number) {
      time += ms;
    },
    rows: () => db.run(sql("SELECT * FROM clockify_addon_deliveries ORDER BY message_id")),
    get now() {
      return time;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

for (const store of postgresUrl ? (["sqlite", "postgres"] as const) : (["sqlite"] as const))
  describe(`ctx.deliver on ${store}`, () => {
    it("sends a message once, with its ID and a signature, and keeps no body afterwards", async () => {
      const it = await bench("leave", store);
      const sign = { header: "x-report-signature", secret: "a secret of the receiver" };
      expect(await it.deliver({ sign, headers: { "x-report-id": "report-1" } })).toEqual({
        status: "delivered",
        sends: 1,
      });
      expect(await it.deliver({ sign, body: { hours: 9 } })).toMatchObject({ status: "delivered" });
      expect(it.receiver.received).toHaveLength(1);
      const [post] = it.receiver.received;
      expect(post).toMatchObject({ method: "POST", path: "/hook", body: '{"hours":7.5}' });
      expect(post!.headers).toMatchObject({
        "content-type": "application/json",
        "idempotency-key": "report-1",
        "x-report-id": "report-1",
      });
      const [, timestamp, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
        String(post!.headers["x-report-signature"]),
      )!;
      expect(mac).toBe(
        createHmac("sha256", sign.secret).update(`${timestamp}.${post!.body}`).digest("hex"),
      );
      const [row] = await it.rows();
      expect(row!.body).toBeNull();
      expect(JSON.stringify(row)).not.toContain("127.0.0.1");
    });

    it("waits out a 429 across a restart, and sends the text that it stored first", async () => {
      const it = await bench("leave", store);
      it.receiver.answer({ status: 429, retryAfter: 7200 });
      const first = await it.deliver();
      expect(first).toEqual({
        status: "waiting",
        reason: "The receiver answered HTTP 429.",
        until: it.now + 2 * HOUR,
        mayHaveArrived: false,
        sends: 1,
      });
      it.later(HOUR);
      expect(await it.deliver({ body: { hours: 8 } })).toEqual(first);
      expect(it.receiver.received).toHaveLength(1);
      it.later(HOUR);
      expect(await it.deliver({ body: { hours: 8 } })).toEqual({ status: "delivered", sends: 2 });
      const { received } = it.receiver;
      expect(received.map(({ body }) => body)).toEqual(['{"hours":7.5}', '{"hours":7.5}']);
      expect(new Set(received.map(({ headers }) => headers["idempotency-key"])).size).toBe(1);
    });

    it("counts a 2xx answer whose body breaks as delivered", async () => {
      const it = await bench("send-again", store);
      it.receiver.answer("broken-body");
      expect(await it.deliver()).toEqual({ status: "delivered", sends: 1 });
      it.later(24 * HOUR);
      expect(await it.deliver()).toEqual({ status: "delivered", sends: 1 });
      expect(it.receiver.received).toHaveLength(1);
    });

    it("keeps a message that a wrong address refused, and sends it to the corrected one", async () => {
      const it = await bench("leave", store);
      for (const [n, status] of [301, 401, 403, 404, 410].entries()) {
        const id = `report-${n}`;
        it.receiver.answer(status);
        const waiting = {
          status: "waiting",
          reason: `The receiver answered HTTP ${status}.`,
          until: null,
          mayHaveArrived: false,
        };
        expect(await it.deliver({ id })).toMatchObject(waiting);
        it.later(48 * HOUR);
        expect(await it.deliver({ id })).toMatchObject(waiting);
        expect(await it.deliver({ id, url: it.receiver.origin + "/right" })).toMatchObject({
          status: "delivered",
        });
      }
      expect(it.receiver.received.map(({ path }) => path)).toEqual(
        Array.from({ length: 5 }, () => ["/hook", "/right"]).flat(),
      );
    });

    it("starts over a refused message only for a higher attempt, with the body of that call", async () => {
      const it = await bench("leave", store);
      it.receiver.answer(422);
      const refused = {
        status: "refused",
        reason: "The receiver answered HTTP 422.",
        sends: 1,
      };
      expect(await it.deliver({ attempt: 1 })).toEqual(refused);
      expect(await it.deliver({ attempt: 1, body: { hours: 8 } })).toEqual(refused);
      expect(await it.deliver({ attempt: 2, body: { hours: 8 } })).toMatchObject({
        status: "delivered",
      });
      expect(await it.deliver({ attempt: 3 })).toMatchObject({ status: "delivered" });
      expect(it.receiver.received.map(({ body }) => body)).toEqual([
        '{"hours":7.5}',
        '{"hours":8}',
      ]);
    });

    it.each<[LostAnswer, ReceiverAnswer]>([
      ["leave", 500],
      ["leave", 504],
      ["leave", "drop"],
      ["send-again", 500],
      ["send-again", 504],
      ["send-again", "drop"],
    ])("does what the spec decided after a lost answer: %s, %s", async (choice, answer) => {
      const it = await bench(choice, store);
      it.receiver.answer(answer);
      const first = await it.deliver();
      it.later(HOUR);
      const second = await it.deliver({ body: { hours: 8 }, attempt: 2 });
      if (choice === "leave") {
        expect(first).toMatchObject({ status: "unknown", sends: 1 });
        expect(second).toEqual(first);
        expect(it.receiver.received).toHaveLength(1);
      } else {
        expect(first).toMatchObject({ status: "waiting", mayHaveArrived: true, sends: 1 });
        expect(second).toMatchObject({ status: "delivered" });
        expect(it.receiver.received.map(({ body }) => body)).toEqual([
          '{"hours":7.5}',
          '{"hours":7.5}',
        ]);
      }
    });

    it("stops after the most sends, and never calls a message refused that may have arrived", async () => {
      const it = await bench("send-again", store);
      it.receiver.answer(500, 500, 429, 429, 503, 422);
      const run = async (id: string) => {
        const result = await it.deliver({ id, maxSends: 2 });
        it.later(24 * HOUR);
        return result;
      };
      await run("a");
      const stopped = {
        status: "waiting",
        reason: "The receiver answered HTTP 500. The add-on stopped after 2 sends.",
        until: null,
        mayHaveArrived: true,
        sends: 2,
      };
      expect(await run("a")).toEqual(stopped);
      expect(await run("a")).toEqual(stopped);
      await run("b");
      expect(await run("b")).toMatchObject({ status: "waiting", until: null, sends: 2 });
      await run("c");
      const refused = { status: "waiting", until: null, mayHaveArrived: true, sends: 2 };
      expect(await run("c")).toMatchObject(refused);
      expect(await run("c")).toMatchObject(refused);
      expect(it.receiver.received).toHaveLength(6);
      // A person asks for both again. They may have arrived, so the text stays.
      for (const id of ["a", "c"])
        expect(await it.deliver({ id, attempt: 2, body: { hours: 8 } })).toMatchObject({
          status: "delivered",
          sends: 1,
        });
      expect(new Set(it.receiver.received.map(({ body }) => body))).toEqual(
        new Set(['{"hours":7.5}']),
      );
    });

    it("stops after ten sends unless the message says another limit, and counts per address", async () => {
      const it = await bench("send-again", store, { reply: () => 503 });
      for (let n = 0; n < DEFAULT_MAX_SENDS + 2; n++) {
        await it.deliver();
        it.later(DAY);
      }
      expect(it.receiver.received).toHaveLength(10);
      expect(await it.deliver({ url: it.receiver.origin + "/right" })).toMatchObject({
        status: "waiting",
        until: it.now + FIRST_RETRY_MS,
        sends: 1,
      });
    });

    it("doubles the wait up to half a day, and follows Retry-After up to a week", async () => {
      const it = await bench("send-again", store);
      const wait = async (answer: ReceiverAnswer, id: string) => {
        it.receiver.answer(answer);
        const result = await it.deliver({ id });
        if (result.status !== "waiting" || result.until === null) throw new Error(result.status);
        const ms = result.until - it.now;
        it.later(ms);
        return ms / MINUTE;
      };
      const waits = [];
      for (let n = 0; n < 9; n++) waits.push(await wait(n % 2 ? 429 : 500, "a"));
      expect(waits).toEqual([5, 10, 20, 40, 80, 160, 320, 640, 720]);
      expect(await wait({ status: 503, retryAfter: 7200 }, "b")).toBe(120);
      expect(await wait({ status: 429, retryAfter: 30 * 86_400 }, "c")).toBe(7 * 24 * 60);
    });

    it("tells an answer about the message from one that comes before it", async () => {
      const it = await bench("leave", store);
      for (const status of [400, 409, 411, 412, 413, 415, 417, 422, 428, 431]) {
        it.receiver.answer(status);
        expect(await it.deliver({ id: `m-${status}` }), `${status}`).toMatchObject({
          status: "refused",
        });
      }
      for (const status of [408, 425]) {
        it.receiver.answer(status);
        expect(await it.deliver({ id: `m-${status}` }), `${status}`).toMatchObject({
          status: "waiting",
          until: it.now + FIRST_RETRY_MS,
          mayHaveArrived: false,
        });
      }
    });

    it("answers for each state after the address changed, and lets later messages go", async () => {
      for (const choice of ["leave", "send-again"] as const) {
        const it = await bench(choice, store);
        const right = it.receiver.origin + "/right";
        it.receiver.answer(200, 422, 503, 404);
        await it.run({ id: "delivered" }, { id: "refused" }, { id: "lost" }, { id: "address" });
        await it.deliver({ id: "cut-off", url: "https://10.0.0.8/hook" });
        await it.db.run(
          sql(
            "UPDATE clockify_addon_deliveries SET state = 'sending', claim = 'gone', sends = 1, due_at = 0 WHERE message_id = 'cut-off'",
          ),
        );
        it.later(HOUR);
        const all = ["delivered", "refused", "lost", "address", "cut-off", "new"].map((id) => ({
          id,
          url: right,
        }));
        const lost = choice === "leave" ? "unknown" : "delivered";
        // The cut-off send becomes a lost answer first. A later run sends it when the spec says so.
        expect(await it.run(...all)).toEqual([
          "delivered",
          "refused",
          lost,
          "delivered",
          choice === "leave" ? "unknown" : "waiting",
          "delivered",
        ]);
        expect(await it.run(...all)).toEqual([
          "delivered",
          "refused",
          lost,
          "delivered",
          lost,
          "delivered",
        ]);
      }
    });

    it("does not take the word of another receiver after a lost answer", async () => {
      for (const choice of ["leave", "send-again"] as const) {
        const it = await bench(choice, store, {
          reply: ({ method, path }) => (path === "/right" ? 200 : method === "GET" ? 404 : 503),
        });
        const readBack = it.receiver.origin + "/right/report-1";
        // The first receiver cannot be asked yet: only its own origin is allowed.
        expect(await it.deliver({ readBack: "http://127.0.0.1:1/x" })).toMatchObject({
          status: "unknown",
        });
        const moved = { url: it.receiver.origin + "/right", readBack };
        await it.deliver(moved);
        expect(await it.deliver(moved)).toMatchObject({
          status: choice === "leave" ? "unknown" : "delivered",
        });
        expect(it.receiver.received.some(({ method }) => method === "GET")).toBe(false);
      }
    });

    it("lets the messages that waited go before one that fails in every run", async () => {
      const it = await bench("send-again", store, {
        reply: ({ headers }) =>
          headers["idempotency-key"] === "a" ? { status: 503, retryAfter: 60 } : 200,
      });
      const messages = [{ id: "a" }, { id: "b" }, { id: "c" }];
      expect(await it.run(...messages)).toEqual(["waiting", "waiting", "waiting"]);
      it.later(DAY);
      expect(await it.run(...messages)).toEqual(["waiting", "delivered", "delivered"]);
      it.later(DAY);
      await it.run({ id: "a" });
      expect(it.receiver.received.map(({ headers }) => headers["idempotency-key"])).toEqual([
        "a",
        "b",
        "c",
        "a",
      ]);
    });

    it("does not wait for a message that no job brings any more", async () => {
      const it = await bench("send-again", store);
      it.receiver.answer(429);
      await it.run({ id: "a" }, { id: "dropped" });
      for (let n = 0; n < 2; n++) {
        it.later(DAY);
        await it.run({ id: "a" });
      }
      expect(await it.deliver({ id: "a" })).toMatchObject({ status: "delivered" });
    });

    it("sends nothing in a run that lost its job", async () => {
      const it = await bench("leave", store);
      it.before(/SET state = 'sending'/, () =>
        it.db.run(sql("UPDATE clockify_job_leases SET owner = 'another run'")),
      );
      await it.start((ctx) => ctx.deliver(it.message())).catch(() => undefined);
      expect(it.receiver.received).toEqual([]);
      expect(await it.rows()).toMatchObject([{ state: "waiting" }]);
    });

    it("records an answer only for the claim that sent", async () => {
      const it = await bench("leave", store);
      it.before(/SET state = \?, reason/, () =>
        it.db.run(sql("UPDATE clockify_addon_deliveries SET claim = 'another run'")),
      );
      expect(await it.deliver()).toMatchObject({
        status: "waiting",
        reason: "Another run sends the message.",
      });
      expect(await it.rows()).toMatchObject([{ state: "sending", claim: "another run" }]);
    });

    it("asks the receiver after a lost answer when it can be asked", async () => {
      let lookup = 500;
      const it = await bench("leave", store, {
        reply: ({ method }) => (method === "GET" ? lookup : 503),
      });
      const readBack = it.receiver.origin + "/hook/report-1";
      expect(await it.deliver({ readBack })).toMatchObject({ status: "unknown" });
      lookup = 404;
      expect(await it.deliver({ readBack })).toMatchObject({ status: "refused" });
      lookup = 200;
      expect(await it.deliver({ readBack, attempt: 2 })).toMatchObject({ status: "delivered" });
      expect(it.receiver.received.map(({ method }) => method)).toEqual([
        "POST",
        "GET",
        "GET",
        "POST",
        "GET",
      ]);
    });

    it("sends again after a lost answer when the receiver says that it does not have the message", async () => {
      let lookup = 404;
      const it = await bench("send-again", store, {
        reply: ({ method }) => (method === "GET" ? lookup : 503),
      });
      const readBack = it.receiver.origin + "/hook/report-1";
      expect(await it.deliver({ readBack })).toMatchObject({
        status: "waiting",
        mayHaveArrived: false,
      });
      it.later(HOUR);
      lookup = 200;
      expect(await it.deliver({ readBack })).toEqual({ status: "delivered", sends: 2 });
    });

    it("reads a send that a stopped process left behind as a lost answer", async () => {
      for (const choice of ["leave", "send-again"] as const) {
        const it = await bench(choice, store);
        expect(await it.deliver({ id: "before" })).toMatchObject({ status: "delivered" });
        await it.deliver({ url: "https://10.0.0.8/hook" });
        await it.db.run(
          sql(
            "UPDATE clockify_addon_deliveries SET state = 'sending', claim = 'gone', sends = 1, due_at = ?, address = (SELECT address FROM clockify_addon_deliveries WHERE message_id = 'before') WHERE message_id = 'report-1'",
            [it.now + DELIVERY_CLAIM_MS],
          ),
        );
        expect(await it.deliver()).toMatchObject({ status: "waiting", mayHaveArrived: true });
        it.later(DELIVERY_CLAIM_MS);
        const reason = "The add-on stopped during the send.";
        expect(await it.deliver()).toMatchObject(
          choice === "leave" ? { status: "unknown", reason } : { status: "waiting", reason },
        );
        it.later(HOUR);
        await it.deliver();
        expect(it.receiver.received).toHaveLength(choice === "leave" ? 1 : 2);
      }
    });

    it("lets one of two runs send a message", async () => {
      const it = await bench("leave", store);
      const results = await Promise.all(
        ["a", "b", "c"].map((subject) => it.start((ctx) => ctx.deliver(it.message()), subject)),
      );
      expect(results.every(({ status }) => status === "succeeded")).toBe(true);
      expect(it.receiver.received).toHaveLength(1);
    });
  });

describe("ctx.deliver", () => {
  it("does not let a receiver that asks to wait or cannot be reached hold up the other messages", async () => {
    const it = await bench();
    it.receiver.answer({ status: 429, retryAfter: 60 });
    const urls = [it.receiver.origin + "/slow", it.receiver.origin + "/other"];
    const done = await it.start(async (ctx) => {
      const results = [];
      for (const url of urls)
        for (const id of ["1", "2", "3"])
          results.push(await ctx.deliver(it.message({ id: url.at(-1) + id, url })));
      return results.map(({ status }) => status);
    });
    expect(done).toMatchObject({
      result: ["waiting", "waiting", "waiting", "delivered", "delivered", "delivered"],
    });
    expect(it.receiver.received).toHaveLength(4);
    it.later(FIRST_RETRY_MS);
    expect(await it.deliver({ id: "w2", url: urls[0] })).toMatchObject({ status: "delivered" });
  });

  it("gives up on a receiver that never answers after the deadline, once for a run", async () => {
    const it = await bench();
    it.receiver.answer("no-answer");
    const started = performance.now();
    const done = await it.start(async (ctx) => [
      await ctx.deliver(it.message({ id: "1" })),
      await ctx.deliver(it.message({ id: "2" })),
      await ctx.deliver(it.message({ id: "3" })),
    ]);
    expect(done).toMatchObject({
      result: [
        { status: "unknown", reason: "The receiver did not answer." },
        { status: "waiting", mayHaveArrived: false, sends: 0 },
        { status: "waiting", mayHaveArrived: false, sends: 0 },
      ],
    });
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("asks a receiver that hangs once for a run, however many answers were lost", async () => {
    let hangs = false;
    const it = await bench("leave", "sqlite", { reply: () => (hangs ? "no-answer" : 500) });
    const messages = ["1", "2", "3"].map((id) => ({
      id,
      readBack: `${it.receiver.origin}/hook/${id}`,
    }));
    expect(await it.run(...messages)).toEqual(["unknown", "unknown", "unknown"]);
    await it.db.run(
      sql(
        "UPDATE clockify_addon_deliveries SET state = 'sending', claim = 'gone', due_at = 0 WHERE message_id = '3'",
      ),
    );
    hangs = true;
    const before = it.receiver.received.length;
    const started = performance.now();
    expect(await it.run(...messages, { id: "4" })).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "waiting",
    ]);
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(it.receiver.received).toHaveLength(before + 1);
  }, 45_000);

  it("holds the other messages after a send that hangs, also when the receiver has the message", async () => {
    const it = await bench("leave", "sqlite", {
      reply: ({ method }) => (method === "GET" ? 200 : "no-answer"),
    });
    const readBack = it.receiver.origin + "/hook/1";
    expect(await it.run({ id: "1", readBack }, { id: "2", readBack })).toEqual([
      "delivered",
      "waiting",
    ]);
  }, 30_000);

  it("does not follow a redirect", async () => {
    const it = await bench();
    it.receiver.answer({ status: 307, location: it.receiver.origin + "/elsewhere" });
    expect(await it.deliver()).toMatchObject({ status: "waiting", until: null });
    expect(it.receiver.received.map(({ path }) => path)).toEqual(["/hook"]);
    // A redirected question has no answer either.
    it.receiver.answer(500, { status: 302, location: it.receiver.origin + "/elsewhere" });
    const readBack = it.receiver.origin + "/hook/2";
    expect(await it.deliver({ id: "2", readBack })).toMatchObject({ status: "unknown" });
    expect(it.receiver.received).toHaveLength(3);
  });

  it("asks only at an address that it may send to", async () => {
    const it = await bench();
    const other = await testReceiver();
    onTestFinished(() => other.close());
    it.receiver.answer(500);
    expect(await it.deliver({ readBack: other.origin + "/hook/report-1" })).toMatchObject({
      status: "unknown",
    });
    expect(other.received).toEqual([]);
  });

  it("waits when nothing listens at the address", async () => {
    const it = await bench();
    await it.receiver.close();
    expect(await it.deliver()).toMatchObject({
      status: "waiting",
      reason: "The receiver could not be reached.",
      until: it.now + FIRST_RETRY_MS,
      mayHaveArrived: false,
    });
  });

  it("sends only to https addresses on public hosts", async () => {
    const it = await bench();
    for (const url of ["http://example.com/hook", "https://10.0.0.8/hook", "https://localhost/x"]) {
      expect(await it.deliver({ url })).toMatchObject({ status: "waiting", until: null, sends: 0 });
      expect(await addressProblem(url)).toBeTruthy();
    }
    expect(await addressProblem("https://example.com/hook")).toBeUndefined();
    // A local origin allows itself and nothing else, and never a host that is not loopback.
    expect(await addressProblem("http://127.0.0.1:1/x", "http://127.0.0.1:1")).toBeUndefined();
    expect(await addressProblem("http://127.0.0.1:2/x", "http://127.0.0.1:1")).toBeTruthy();
    expect(await addressProblem("http://10.0.0.8/x", "http://10.0.0.8")).toBeTruthy();
  });

  it("asks for the decision of the spec, and refuses a message that it could not send", async () => {
    const undecided = await bench(null);
    const done = await undecided.start((ctx) =>
      ctx.deliver(undecided.message()).then(
        () => "sent",
        (error: Error) => error.message,
      ),
    );
    expect(done).toMatchObject({ result: expect.stringContaining('"delivery.lostAnswer"') });
    expect(undecided.receiver.received).toEqual([]);
    const it = await bench();
    const failed = async (fields: Partial<DeliveryMessage>) =>
      (await it.start((ctx) => ctx.deliver(it.message(fields)))).status;
    for (const fields of [
      { id: "" },
      { id: "two\nlines" },
      { maxSends: 0 },
      { attempt: 1.5 },
      { headers: { "bad header": "x" } },
      { sign: { header: "x-signature", secret: "" } },
      { body: undefined as never },
      { body: ["x".repeat(1_048_577)] },
    ])
      expect(await failed(fields), JSON.stringify(fields).slice(0, 60)).toBe("failed");
    expect(await it.rows()).toEqual([]);
  });

  it("deletes the messages of a removed installation", async () => {
    const it = await bench();
    await it.deliver();
    expect(await it.rows()).toHaveLength(1);
    expect((await it.clock.sendLifecycle("DELETED")).ok).toBe(true);
    expect(await it.rows()).toEqual([]);
  });
});
