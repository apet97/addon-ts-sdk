import { emulateAddon } from "@apet97/clockify115-testkit/addon";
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
import { DELIVERY_CLAIM_MS, FIRST_RETRY_MS } from "../src/define/deliver";
import { createPostgresDatabase } from "../src/stores/postgres";
import { sql, type SqlDatabase } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { testReceiver, type ReceiverAnswer } from "../src/testing";

const HOUR = 3_600_000;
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
  const db = await database(store);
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
  const clock = emulateAddon({ manifest, handler: (request) => app.fetchHandler(request) });
  onTestFinished(() => clock.close());
  let time = Date.parse("2026-12-14T09:00:00Z");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const boot = () =>
    addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: clock.fetch,
      db,
      codec: createClockifyAesGcmTokenCodec(key),
      now: () => time,
      onError: () => undefined,
    });
  const app = await boot();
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
      expect(await run("a")).toEqual({
        status: "unknown",
        reason: "The receiver answered HTTP 500. The add-on stopped after 2 sends.",
        sends: 2,
      });
      expect(await run("a")).toMatchObject({ status: "unknown", sends: 2 });
      await run("b");
      expect(await run("b")).toMatchObject({ status: "waiting", until: null, sends: 2 });
      await run("c");
      expect(await run("c")).toMatchObject({ status: "unknown" });
      expect(it.receiver.received).toHaveLength(6);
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
