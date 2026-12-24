import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import {
  defineAddon,
  job,
  type AddonInstance,
  type AddonJobContext,
  type DeliveryMessage,
  type DeliveryResult,
  type LostAnswer,
  type WithOutside,
} from "../src/define";
import { DEFAULT_MAX_SENDS, DELIVERY_CLAIM_MS, FIRST_RETRY_MS } from "../src/define/deliver";
import type { OutsideEnv } from "../src/define/outside";
import { sql, type SqlDatabase, type SqlStatement } from "../src/stores/sql";
import { outsideReceiver, type OutsideAnswer, type OutsideReceiver } from "../src/testing";
import { ownDatabase, postgresUrl } from "./own-database";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const origin = "https://messages.example";
/** The address that a person typed for the service `hook`. */
const hook = "https://hooks.example.com/hook";
const outside = {
  hook: { address: { typedBy: "ADMINS" }, sends: ["the hours of each person"] },
  chat: { address: { variable: "CHAT_API_URL" }, sends: ["the hours of each person"] },
  calendar: { address: { typedBy: "ADMINS" }, reads: ["the holidays"] },
} as const;

type Context = WithOutside<AddonJobContext, typeof outside>;
type Run = (ctx: Context) => unknown;

/** An installed add-on with one job that runs what a test gives it, a clock that a test moves, and a receiver. */
async function bench(
  lostAnswer: LostAnswer | null = "leave",
  store: "sqlite" | "postgres" = "sqlite",
  { answer, ...env }: OutsideEnv & Partial<Pick<OutsideReceiver, "answer">> = {},
) {
  const stored = await ownDatabase(store);
  let beforeWrite: ((statement: SqlStatement) => Promise<unknown>) | undefined;
  let queries = 0;
  const db: SqlDatabase = {
    dialect: stored.dialect,
    async run(statement) {
      queries++;
      await beforeWrite?.(statement);
      return stored.run(statement);
    },
    async atomic(statements) {
      queries++;
      for (const statement of statements) await beforeWrite?.(statement);
      return stored.atomic(statements);
    },
  };
  const receiver = await outsideReceiver(outside);
  onTestFinished(() => receiver.close());
  if (answer) receiver.answer = answer;
  let run: Run = () => undefined;
  const addon = defineAddon({
    key: "messages",
    name: "Messages",
    baseUrl: origin,
    store,
    outside,
    ...(lostAnswer && { delivery: { lostAnswer } }),
    jobs: { send: job({ concurrency: "parallel", run: (ctx) => run(ctx as Context) }) },
  });
  const { manifest } = await addon.compile();
  const clock = emulateAddon({ manifest, handler: (request) => app.fetchHandler(request) });
  onTestFinished(() => clock.close());
  let time = Date.parse("2026-12-14T09:00:00Z");
  const errors: string[] = [];
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const boot = (more: OutsideEnv = env) =>
    addon.instantiate({
      variables: receiver.variables,
      ...more,
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: clock.fetch,
      db,
      codec: createClockifyAesGcmTokenCodec(key),
      now: () => time,
      onError: (error) => void errors.push((error as Error).message),
    });
  let app: AddonInstance = await boot();
  onTestFinished(() => app.shutdown());
  expect((await clock.sendLifecycle("INSTALLED")).ok).toBe(true);
  const identity = { workspaceId: clock.workspaceId, addonId: clock.addonId };
  async function start<T>(next: (ctx: Context) => T, subjectId: string = crypto.randomUUID()) {
    run = next;
    const links = app.links(identity);
    const started = await app.jobs
      .forInstallation(identity, async () => ({
        settings: {},
        clockify: {} as never,
        links,
        storage: {} as never,
        secrets: {} as never,
        outside: {} as never,
        variables: {},
        now: () => time,
      }))
      .start("send", { subjectId });
    if (started.status !== "started") throw new Error(started.reason);
    return started.completion;
  }
  const message = (fields: Partial<DeliveryMessage> = {}): DeliveryMessage => ({
    id: "report-1",
    to: hook,
    body: { hours: 7.5 },
    ...fields,
  });
  return {
    db,
    clock,
    receiver,
    /** The messages of the errors that the add-on reported to `onError`. */
    errors,
    start,
    message,
    /** Stop the add-on and start it again on the same database, with other variables when a test gives some. */
    async restart(more?: OutsideEnv) {
      await app.shutdown();
      app = await boot(more);
    },
    /** Bring one message in a job run of its own. */
    async deliver(
      fields: Partial<DeliveryMessage> = {},
      service: keyof typeof outside = "hook",
    ): Promise<DeliveryResult> {
      const done = await start((ctx) => ctx.deliver(service, message(fields)));
      if (done.status !== "succeeded") throw new Error(JSON.stringify(done));
      return done.result as DeliveryResult;
    },
    /** Why `ctx.deliver` throws for a message. A failed job does not say it. */
    async refusal(fields: Partial<DeliveryMessage> = {}, service = "hook") {
      const done = await start((ctx) =>
        ctx.deliver(service as "hook", message(fields)).then(
          () => "sent",
          (error: Error) => error.message,
        ),
      );
      return done.status === "succeeded" ? done.result : done.status;
    },
    /** Bring several messages in one job run, in this order. Returns the status of each. */
    async run(...messages: Partial<DeliveryMessage>[]): Promise<string[]> {
      const done = await start(async (ctx) => {
        const results = [];
        for (const fields of messages)
          results.push((await ctx.deliver("hook", message(fields))).status);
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
    /** How many queries `action` sends. A transaction is one, as in D1. */
    async queriesOf(action: () => Promise<unknown>) {
      const before = queries;
      await action();
      return queries - before;
    },
    get now() {
      return time;
    },
  };
}

/** Read a 2xx answer of a service that answers 200 for a failure too, as the Slack Web API does. */
const readAnswer: DeliveryMessage["readAnswer"] = (answer) => {
  const { ok, error } = answer as { ok: boolean; error?: string };
  if (ok) return "accepted";
  const reason = `The service says ${error}.`;
  return error === "too_long" ? { refused: reason } : { later: reason };
};
const failure = (error: string) => Response.json({ ok: false, error });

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
      expect(it.receiver.calls).toHaveLength(1);
      const [post] = it.receiver.calls;
      expect(post).toMatchObject({ method: "POST", path: "/hook", body: '{"hours":7.5}' });
      expect(Object.fromEntries(post!.headers)).toMatchObject({
        "content-type": "application/json",
        "idempotency-key": "report-1",
        "x-report-id": "report-1",
      });
      const [, timestamp, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
        post!.headers.get("x-report-signature")!,
      )!;
      expect(mac).toBe(
        createHmac("sha256", sign.secret).update(`${timestamp}.${post!.body}`).digest("hex"),
      );
      const [row] = await it.rows();
      expect(row!.body).toBeNull();
      expect(JSON.stringify(row)).not.toMatch(/hooks\.example\.com|127\.0\.0\.1/);
    });

    it("waits out a 429 across a restart, and sends the text that it stored first", async () => {
      const it = await bench("leave", store);
      it.receiver.answerNext({ status: 429, retryAfter: 7200 });
      const first = await it.deliver();
      expect(first).toEqual({
        status: "waiting",
        reason: "The receiver answered HTTP 429.",
        until: it.now + 2 * HOUR,
        mayHaveArrived: false,
        sends: 1,
      });
      it.later(HOUR);
      await it.restart();
      expect(await it.deliver({ body: { hours: 8 } })).toEqual(first);
      expect(it.receiver.calls).toHaveLength(1);
      it.later(HOUR);
      expect(await it.deliver({ body: { hours: 8 } })).toEqual({ status: "delivered", sends: 2 });
      const { calls } = it.receiver;
      expect(calls.map(({ body }) => body)).toEqual(['{"hours":7.5}', '{"hours":7.5}']);
      expect(new Set(calls.map(({ headers }) => headers.get("idempotency-key"))).size).toBe(1);
    });

    it("counts a 2xx answer whose body breaks as delivered", async () => {
      const it = await bench("send-again", store);
      it.receiver.answerNext("broken-body");
      expect(await it.deliver()).toEqual({ status: "delivered", sends: 1 });
      it.later(24 * HOUR);
      expect(await it.deliver()).toEqual({ status: "delivered", sends: 1 });
      expect(it.receiver.calls).toHaveLength(1);
    });

    it("keeps a message that a wrong address refused, for the corrected one or until the address works", async () => {
      const it = await bench("leave", store);
      for (const status of [301, 401, 403, 404, 410])
        for (const path of ["/right", "/hook"]) {
          const id = `report-${status}${path}`;
          it.receiver.answerNext(status);
          const waiting = {
            status: "waiting",
            reason: `The receiver answered HTTP ${status}.`,
            until: it.now + FIRST_RETRY_MS,
            mayHaveArrived: false,
            sends: 1,
          };
          expect(await it.deliver({ id })).toEqual(waiting);
          expect(await it.deliver({ id })).toEqual(waiting);
          // A corrected address gets the message at once.
          if (path === "/hook") it.later(FIRST_RETRY_MS);
          expect(await it.deliver({ id, to: "https://hooks.example.com" + path })).toEqual({
            status: "delivered",
            sends: path === "/hook" ? 2 : 1,
          });
        }
      expect(it.receiver.calls.map(({ path }) => path)).toEqual(
        Array.from({ length: 5 }, () => ["/hook", "/right", "/hook", "/hook"]).flat(),
      );
      // It can be an answer about one message, so the others go, unless the service asks to wait.
      it.receiver.answerNext(403, 200, { status: 403, retryAfter: 60 });
      expect(await it.run({ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" })).toEqual([
        "waiting",
        "delivered",
        "waiting",
        "waiting",
      ]);
      expect(it.receiver.calls).toHaveLength(23);
    });

    it("starts over a refused message only for a higher attempt, with the body of that call", async () => {
      const it = await bench("leave", store);
      it.receiver.answerNext(422);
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
      expect(it.receiver.calls.map(({ body }) => body)).toEqual(['{"hours":7.5}', '{"hours":8}']);
    });

    it("refuses a message of more than 1 MiB before it is sent, and goes on with the others", async () => {
      const it = await bench("send-again", store);
      const large = { lines: "x".repeat(1_048_576) };
      expect(await it.run({ id: "large", body: large }, { id: "next" })).toEqual([
        "refused",
        "delivered",
      ]);
      const refused = {
        status: "refused",
        reason: "The message is too large: it has 1048588 bytes, and the most is 1048576.",
        sends: 0,
      };
      // It is final as each refused message is: only a higher attempt starts it over.
      expect(await it.deliver({ id: "large" })).toEqual(refused);
      expect(await it.deliver({ id: "large", body: large, attempt: 2 })).toEqual(refused);
      expect(it.receiver.calls).toHaveLength(1);
      expect(await it.deliver({ id: "large", attempt: 3 })).toEqual({
        status: "delivered",
        sends: 1,
      });
      // A message that is stored goes on with its stored text, also one that may have arrived.
      for (const [id, answer] of [["later", 429] as const, ["lost", 503] as const]) {
        it.receiver.answerNext(answer);
        await it.deliver({ id });
        it.later(HOUR);
        const attempt = id === "lost" ? 2 : 1;
        expect(await it.deliver({ id, body: large, attempt }), id).toMatchObject({
          status: "delivered",
        });
      }
      expect(new Set(it.receiver.calls.map(({ body }) => body))).toEqual(
        new Set(['{"hours":7.5}']),
      );
    });

    it.each<[LostAnswer, OutsideAnswer]>([
      ["leave", 500],
      ["leave", 504],
      ["leave", "drop"],
      ["send-again", 500],
      ["send-again", 504],
      ["send-again", "drop"],
    ])("does what the spec decided after a lost answer: %s, %s", async (choice, answer) => {
      const it = await bench(choice, store);
      it.receiver.answerNext(answer);
      const first = await it.deliver();
      it.later(HOUR);
      const second = await it.deliver({ body: { hours: 8 }, attempt: 2 });
      if (choice === "leave") {
        expect(first).toMatchObject({ status: "unknown", sends: 1 });
        expect(second).toEqual(first);
        expect(it.receiver.calls).toHaveLength(1);
      } else {
        expect(first).toMatchObject({ status: "waiting", mayHaveArrived: true, sends: 1 });
        expect(second).toMatchObject({ status: "delivered" });
        expect(it.receiver.calls.map(({ body }) => body)).toEqual([
          '{"hours":7.5}',
          '{"hours":7.5}',
        ]);
      }
    });

    it.each<[LostAnswer, OutsideAnswer]>([
      ["leave", 503],
      ["leave", "drop"],
      ["leave", "broken-body"],
      ["send-again", "broken-body"],
    ])(
      "sends an unknown message once more only when a person says that it did not arrive: %s, %s",
      async (choice, answer) => {
        const it = await bench(choice, store);
        const deliver = (fields: Partial<DeliveryMessage> = {}) =>
          it.deliver({ readAnswer: () => "accepted", ...fields });
        const unknown = { status: "unknown", sends: 1 };
        it.receiver.answerNext(answer, answer);
        expect(await deliver()).toMatchObject(unknown);
        it.later(DAY);
        // The word of a person counts for one attempt. A job that runs again brings the same attempt.
        expect(await deliver({ notReceived: true })).toMatchObject(unknown);
        if (choice === "leave") expect(await deliver({ attempt: 2 })).toMatchObject(unknown);
        expect(it.receiver.calls).toHaveLength(1);
        const again = { attempt: 3, notReceived: true, body: { hours: 8 } };
        for (let run = 0; run < 3; run++) {
          expect(await deliver(again)).toMatchObject(unknown);
          it.later(DAY);
        }
        expect(it.receiver.calls).toHaveLength(2);
        expect(await deliver({ ...again, attempt: 4 })).toEqual({
          status: "delivered",
          sends: 1,
        });
        expect(await deliver({ ...again, attempt: 5 })).toMatchObject({ status: "delivered" });
        // The receiver can still know the message by its ID, and the text is the one that it may have.
        expect(it.receiver.calls.map(({ body }) => body)).toEqual(Array(3).fill('{"hours":7.5}'));
        expect(
          new Set(it.receiver.calls.map(({ headers }) => headers.get("idempotency-key"))),
        ).toEqual(new Set(["report-1"]));
      },
    );

    it("asks a receiver that can answer, whatever a person says", async () => {
      const it = await bench("leave", store, { answer: () => 503 });
      const readBack = hook + "/report-1";
      await it.deliver({ readBack });
      it.later(DAY);
      const asked = await it.deliver({ readBack, attempt: 2, notReceived: true });
      expect(asked).toMatchObject({ status: "unknown" });
      expect(it.receiver.calls.filter(({ method }) => method === "POST")).toHaveLength(1);
    });

    it("stops after the most sends, and never calls a message refused that may have arrived", async () => {
      const it = await bench("send-again", store);
      it.receiver.answerNext(500, 500, 429, 429, 503, 422);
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
      expect(it.receiver.calls).toHaveLength(6);
      // A person asks for both again. They may have arrived, so the text stays.
      for (const id of ["a", "c"])
        expect(await it.deliver({ id, attempt: 2, body: { hours: 8 } })).toMatchObject({
          status: "delivered",
          sends: 1,
        });
      expect(new Set(it.receiver.calls.map(({ body }) => body))).toEqual(
        new Set(['{"hours":7.5}']),
      );
    });

    it.each<[LostAnswer, number]>([
      ["send-again", 503],
      ["leave", 404],
    ])(
      "stops after ten sends unless the message says another limit, and counts per address: %s, %s",
      async (choice, status) => {
        const it = await bench(choice, store, { answer: () => status });
        for (let n = 0; n < DEFAULT_MAX_SENDS + 2; n++) {
          await it.deliver();
          it.later(DAY);
        }
        expect(it.receiver.calls).toHaveLength(10);
        expect(await it.deliver()).toMatchObject({
          reason: `The receiver answered HTTP ${status}. The add-on stopped after 10 sends.`,
          until: null,
        });
        expect(await it.deliver({ to: "https://hooks.example.com/right" })).toMatchObject({
          status: "waiting",
          until: it.now + FIRST_RETRY_MS,
          sends: 1,
        });
      },
    );

    it("doubles the wait up to half a day, and follows Retry-After up to a week", async () => {
      const it = await bench("send-again", store);
      const wait = async (answer: OutsideAnswer, id: string) => {
        it.receiver.answerNext(answer);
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
        it.receiver.answerNext(status);
        expect(await it.deliver({ id: `m-${status}` }), `${status}`).toMatchObject({
          status: "refused",
        });
      }
      for (const status of [408, 425]) {
        it.receiver.answerNext(status);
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
        const right = "https://hooks.example.com/right";
        it.receiver.answerNext(200, 422, 503, 404);
        await it.run({ id: "delivered" }, { id: "refused" }, { id: "lost" }, { id: "address" });
        await it.deliver({ id: "cut-off", to: "https://10.0.0.8/hook" });
        await it.db.run(
          sql(
            "UPDATE clockify_addon_deliveries SET state = 'sending', claim = 'gone', sends = 1, due_at = 0 WHERE message_id = 'cut-off'",
          ),
        );
        it.later(HOUR);
        const all = ["delivered", "refused", "lost", "address", "cut-off", "new"].map((id) => ({
          id,
          to: right,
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
          answer: ({ method, path }) => (path === "/right" ? 200 : method === "GET" ? 404 : 503),
        });
        const right = "https://hooks.example.com/right";
        // The first receiver cannot be asked: the add-on does not call that address.
        expect(await it.deliver({ readBack: "https://10.0.0.8/x" })).toMatchObject({
          status: "unknown",
        });
        const moved = { to: right, readBack: right + "/report-1" };
        await it.deliver(moved);
        expect(await it.deliver(moved)).toMatchObject({
          status: choice === "leave" ? "unknown" : "delivered",
        });
        expect(it.receiver.calls.some(({ method }) => method === "GET")).toBe(false);
      }
    });

    it("lets the messages that waited go before one that fails in every run", async () => {
      const it = await bench("send-again", store, {
        answer: ({ headers }) =>
          headers.get("idempotency-key") === "a" ? { status: 503, retryAfter: 60 } : 200,
      });
      const messages = [{ id: "a" }, { id: "b" }, { id: "c" }];
      expect(await it.run(...messages)).toEqual(["waiting", "waiting", "waiting"]);
      it.later(DAY);
      expect(await it.run(...messages)).toEqual(["waiting", "delivered", "delivered"]);
      it.later(DAY);
      await it.run({ id: "a" });
      expect(it.receiver.calls.map(({ headers }) => headers.get("idempotency-key"))).toEqual([
        "a",
        "b",
        "c",
        "a",
      ]);
    });

    it("reads many messages that wait with a few queries, so that a run comes to the others", async () => {
      const failing = "/failing/";
      const it = await bench("send-again", store, {
        answer: ({ path }) => (path.includes(failing) ? 503 : 200),
      });
      const many = Array.from({ length: 200 }, (_, at) => ({
        id: `m-${at}`,
        to: `${hook}${failing}${at}`,
      }));
      await it.run(...many);
      it.later(MINUTE);
      let statuses: string[] = [];
      const queries = await it.queriesOf(async () => {
        statuses = await it.run(...many, { id: "new" });
      });
      expect(statuses).toEqual([...many.map(() => "waiting"), "delivered"]);
      // The job itself needs some of them.
      expect(queries).toBeLessThan(25);
      // Each one goes again when it is due.
      const before = it.receiver.calls.length;
      it.later(4 * MINUTE);
      await it.run(...many);
      expect(it.receiver.calls).toHaveLength(before + 200);
    });

    it("reads many messages to one address that asks to wait with a few queries, and keeps their order", async () => {
      const it = await bench("send-again", store, { answer: () => 429 });
      const many = Array.from({ length: 200 }, (_, at) => ({ id: `m-${at}` }));
      const ids = () => it.receiver.calls.map(({ headers }) => headers.get("idempotency-key"));
      await it.run(...many);
      it.later(MINUTE);
      expect(await it.queriesOf(() => it.run(...many))).toBeLessThan(25);
      // The jobs bring the messages in the other order now, and those that never went are still first.
      for (let turn = 0; turn < 3; turn++) {
        it.later(FIRST_RETRY_MS);
        await it.run(...many.slice(0, 4).reverse());
      }
      expect(ids()[0]).toBe("m-0");
      expect(new Set(ids())).toEqual(new Set(["m-0", "m-1", "m-2", "m-3"]));
    });

    it("sends again at once in a run that read the wait, when a person raises the attempt", async () => {
      let status = 429;
      const it = await bench("leave", store, { answer: () => status });
      const two = [{ id: "m-1" }, { id: "m-2" }, { id: "m-3" }];
      await it.run(...two);
      status = 200;
      it.later(1);
      expect(await it.run(two[2]!, { ...two[0], attempt: 2 }, two[1]!)).toEqual([
        "waiting",
        "delivered",
        "delivered",
      ]);
    });

    it("does not wait for a message that no job brings any more", async () => {
      const it = await bench("send-again", store);
      it.receiver.answerNext(429);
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
      await it.start((ctx) => ctx.deliver("hook", it.message())).catch(() => undefined);
      expect(it.receiver.calls).toEqual([]);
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
        answer: ({ method }) => (method === "GET" ? lookup : 503),
      });
      const readBack = hook + "/report-1";
      expect(await it.deliver({ readBack })).toMatchObject({ status: "unknown" });
      lookup = 404;
      expect(await it.deliver({ readBack })).toMatchObject({ status: "refused" });
      lookup = 200;
      expect(await it.deliver({ readBack, attempt: 2 })).toMatchObject({ status: "delivered" });
      expect(it.receiver.calls.map(({ method }) => method)).toEqual([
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
        answer: ({ method }) => (method === "GET" ? lookup : 503),
      });
      const readBack = hook + "/report-1";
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
        await it.deliver({ to: "https://10.0.0.8/hook" });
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
        expect(it.receiver.calls).toHaveLength(choice === "leave" ? 1 : 2);
      }
    });

    it("does not take a 200 for delivered when readAnswer finds a refusal in its body", async () => {
      const it = await bench("send-again", store);
      it.receiver.answerNext(failure("too_long"));
      const refused = { status: "refused", reason: "The service says too_long.", sends: 1 };
      expect(await it.deliver({ readAnswer })).toEqual(refused);
      it.later(DAY);
      expect(await it.deliver({ readAnswer, body: { hours: 8 } })).toEqual(refused);
      expect(it.receiver.calls).toHaveLength(1);
      expect(await it.deliver({ readAnswer, body: { hours: 8 }, attempt: 2 })).toEqual({
        status: "delivered",
        sends: 1,
      });
      expect(it.receiver.calls.map(({ body }) => body)).toEqual(['{"hours":7.5}', '{"hours":8}']);
      // Without the function the status decides, and it always decides over another answer than 2xx.
      it.receiver.answerNext(failure("too_long"));
      expect(await it.deliver({ id: "report-2" })).toEqual({ status: "delivered", sends: 1 });
      it.receiver.answerNext(new Response("null", { status: 404 }));
      expect(await it.deliver({ id: "report-3", readAnswer })).toMatchObject({
        status: "waiting",
        reason: "The receiver answered HTTP 404.",
      });
      expect(it.errors).toEqual([]);
    });

    it("sends a message again when a 200 says that the service can take it later", async () => {
      const it = await bench("leave", store);
      it.receiver.answerNext(failure("service_unavailable"));
      const waiting = {
        status: "waiting",
        reason: "The service says service_unavailable.",
        until: it.now + FIRST_RETRY_MS,
        mayHaveArrived: false,
        sends: 1,
      };
      expect(await it.deliver({ readAnswer })).toEqual(waiting);
      expect(await it.deliver({ readAnswer })).toEqual(waiting);
      // The other messages do not wait for it.
      expect(await it.deliver({ id: "report-2", readAnswer })).toMatchObject({
        status: "delivered",
      });
      it.later(FIRST_RETRY_MS);
      for (let run = 0; run < 2; run++)
        expect(await it.deliver({ readAnswer })).toEqual({ status: "delivered", sends: 2 });
      expect(it.receiver.calls.map(({ headers }) => headers.get("idempotency-key"))).toEqual([
        "report-1",
        "report-2",
        "report-1",
      ]);
    });

    it("stops after the most sends when each 200 says later, and starts over at once when the secret changed", async () => {
      const it = await bench("leave", store, {
        answer: ({ headers }) =>
          headers.get("authorization") === "Bearer right"
            ? Response.json({ ok: true })
            : failure("invalid_auth"),
      });
      const saved = (token: string, saves: number) =>
        it.deliver({
          readAnswer,
          headers: { authorization: `Bearer ${token}` },
          maxSends: 2,
          attempt: saves,
        });
      expect(await saved("wrong", 1)).toMatchObject({ until: it.now + FIRST_RETRY_MS, sends: 1 });
      it.later(DAY);
      const stopped = {
        status: "waiting",
        reason: "The service says invalid_auth. The add-on stopped after 2 sends.",
        until: null,
        mayHaveArrived: false,
        sends: 2,
      };
      expect(await saved("wrong", 1)).toEqual(stopped);
      it.later(DAY);
      expect(await saved("right", 1)).toEqual(stopped);
      expect(it.receiver.calls).toHaveLength(2);
      expect(await saved("wrong", 2)).toMatchObject({ until: it.now + FIRST_RETRY_MS, sends: 1 });
      expect(await saved("right", 3)).toEqual({ status: "delivered", sends: 1 });
      expect(it.receiver.calls).toHaveLength(4);
    });

    it.each<LostAnswer>(["leave", "send-again"])(
      "sends once when nobody can read a 2xx answer, and only a person starts it over: %s",
      async (choice) => {
        const it = await bench(choice, store);
        const large = JSON.stringify("x".repeat(1_048_576));
        const answers: [OutsideAnswer, string][] = [
          ["broken-body", "its body did not arrive"],
          [204, "its body is not JSON"],
          [new Response("<html>"), "its body is not JSON"],
          [new Response(large), "its body is too large"],
          [
            new Response(large, { headers: { "content-length": String(large.length) } }),
            "its body is too large",
          ],
          // The function cannot read this one, so it throws.
          [Response.json(null), "its answer does not tell whether it has the message"],
        ];
        const unknown = (why: string, status = 200) => ({
          status: "unknown",
          reason: `The receiver answered HTTP ${status}, but ${why}.`,
          sends: 1,
        });
        for (const [n, [answer, why]] of answers.entries()) {
          const fields = { id: `report-${n}`, readAnswer };
          const expected = unknown(why, answer === 204 ? 204 : 200);
          it.receiver.answerNext(answer);
          expect(await it.deliver(fields)).toEqual(expected);
          const triedAt = async () =>
            (await it.rows()).find((row) => row.message_id === fields.id)!.tried_at;
          const sent = await triedAt();
          it.later(DAY);
          expect(await it.deliver(fields)).toEqual(expected);
          expect(await it.deliver({ ...fields, to: `${hook}/other` })).toEqual(expected);
          // A later call takes no claim, so another run never reads that a send is on its way.
          expect(await triedAt()).toEqual(sent);
        }
        expect(it.receiver.calls).toHaveLength(answers.length);
        expect(it.errors).toEqual([expect.stringContaining("null")]);

        const again = await it.deliver({
          id: "report-0",
          readAnswer,
          body: { hours: 8 },
          attempt: 2,
        });
        const [first, ...others] = it.receiver.calls
          .filter(({ headers }) => headers.get("idempotency-key") === "report-0")
          .map(({ body }) => body);
        // As after each lost answer: the person decides over `send-again` only, and the text stays the same.
        if (choice === "leave") expect(again).toEqual(unknown("its body did not arrive"));
        else expect(again).toEqual({ status: "delivered", sends: 1 });
        expect(others).toEqual(choice === "leave" ? [] : [first]);
      },
    );

    it("asks the receiver after a 2xx answer that nobody can read, and follows what it says", async () => {
      let lookup = 500;
      const it = await bench("send-again", store, {
        answer: ({ method }) => (method === "GET" ? lookup : Response.json({ ok: true })),
      });
      const fields = { readAnswer, readBack: `${hook}/report-1` };
      // Another receiver cannot say what the first one has.
      const elsewhere = { ...fields, to: `${hook}/other` };
      const unknown = { status: "unknown", sends: 1 };
      it.receiver.answerNext("broken-body");
      expect(await it.deliver(fields)).toMatchObject(unknown);
      expect(await it.deliver(elsewhere)).toMatchObject(unknown);
      // It is asked before a person's decision counts, and it still cannot say.
      expect(await it.deliver({ ...fields, attempt: 2 })).toMatchObject(unknown);
      expect(await it.deliver(elsewhere)).toMatchObject(unknown);
      // A run stops before it records what the receiver said.
      const stop = () => Promise.reject(new Error("The run stops."));
      it.before(/SET state = \?, reason/, stop);
      await expect(it.deliver(fields)).rejects.toThrow();
      it.later(DELIVERY_CLAIM_MS);
      expect(await it.deliver(elsewhere)).toMatchObject(unknown);
      const posts = () => it.receiver.calls.filter(({ method }) => method === "POST");
      expect(posts()).toHaveLength(1);

      lookup = 404;
      expect(await it.deliver(fields)).toMatchObject({ status: "waiting", mayHaveArrived: false });
      it.later(FIRST_RETRY_MS);
      expect(await it.deliver(fields)).toEqual({ status: "delivered", sends: 2 });
      expect(posts()).toHaveLength(2);
    });

    it("lets a person send an unread message to another address, for which the first receiver cannot speak", async () => {
      const it = await bench("send-again", store);
      const at = (path: string) => ({
        readAnswer,
        to: hook + path,
        readBack: `${hook}${path}/report-1`,
      });
      it.receiver.answerNext("broken-body", 500);
      expect(await it.deliver(at("/old"))).toMatchObject({ status: "unknown" });
      // The new address alone is no decision to risk a second copy.
      expect(await it.deliver(at("/new"))).toMatchObject({ status: "unknown" });
      expect(await it.deliver({ ...at("/new"), attempt: 2, body: { hours: 8 } })).toEqual({
        status: "delivered",
        sends: 1,
      });
      expect(it.receiver.calls.map(({ method, path, body }) => [method, path, body])).toEqual([
        ["POST", "/hook/old", '{"hours":7.5}'],
        ["GET", "/hook/old/report-1", ""],
        ["POST", "/hook/new", '{"hours":7.5}'],
      ]);
    });

    it("counts the answer of the last send only when a person repeats an unread message", async () => {
      const it = await bench("send-again", store);
      it.receiver.answerNext("broken-body");
      expect(await it.deliver({ readAnswer })).toMatchObject({ status: "unknown" });
      const stop = () => Promise.reject(new Error("The run stops."));
      it.before(/SET state = \?, reason/, stop);
      await expect(it.deliver({ readAnswer, attempt: 2 })).rejects.toThrow();
      it.later(DELIVERY_CLAIM_MS);
      // The second send has a lost answer, and the spec says what follows.
      expect(await it.deliver({ readAnswer, attempt: 2 })).toMatchObject({
        status: "waiting",
        until: it.now + FIRST_RETRY_MS,
        mayHaveArrived: true,
      });
    });

    it("lets one of two runs send a message", async () => {
      const it = await bench("leave", store);
      const results = await Promise.all(
        ["a", "b", "c"].map((subject) =>
          it.start((ctx) => ctx.deliver("hook", it.message()), subject),
        ),
      );
      expect(results.every(({ status }) => status === "succeeded")).toBe(true);
      expect(it.receiver.calls).toHaveLength(1);
    });
  });

describe("ctx.deliver", () => {
  it("does not let a receiver that asks to wait or cannot be reached hold up the other messages", async () => {
    const it = await bench();
    it.receiver.answerNext({ status: 429, retryAfter: 60 });
    const addresses = ["https://hooks.example.com/slow", "https://hooks.example.com/other"];
    const done = await it.start(async (ctx) => {
      const results = [];
      for (const to of addresses)
        for (const id of ["1", "2", "3"])
          results.push(await ctx.deliver("hook", it.message({ id: to.at(-1) + id, to })));
      return results.map(({ status }) => status);
    });
    expect(done).toMatchObject({
      result: ["waiting", "waiting", "waiting", "delivered", "delivered", "delivered"],
    });
    expect(it.receiver.calls).toHaveLength(4);
    it.later(FIRST_RETRY_MS);
    expect(await it.deliver({ id: "w2", to: addresses[0] })).toMatchObject({ status: "delivered" });
  });

  it("ends the wait after a 429 when a person raises the attempt, and waits again when the receiver asks again", async () => {
    const it = await bench();
    it.receiver.answerNext({ status: 429, retryAfter: 600 }, { status: 429, retryAfter: 600 });
    expect(await it.deliver({ id: "1" })).toMatchObject({ status: "waiting" });
    expect(await it.deliver({ id: "2" })).toMatchObject({ status: "waiting" });
    expect(it.receiver.calls).toHaveLength(1);
    expect(await it.deliver({ id: "1", attempt: 2 })).toMatchObject({ status: "waiting" });
    expect(await it.deliver({ id: "2" })).toMatchObject({ status: "waiting" });
    expect(it.receiver.calls).toHaveLength(2);
    expect(await it.deliver({ id: "1", attempt: 3 })).toMatchObject({ status: "delivered" });
    expect(await it.deliver({ id: "2" })).toMatchObject({ status: "delivered" });
  });

  it("gives up after the deadline on a receiver that never answers and on a name that is never found, once for a run", async () => {
    const silent = await bench();
    silent.receiver.answerNext("no-answer");
    const unresolved = await bench("leave", "sqlite", {
      variables: { CHAT_API_URL: "https://chat.example.com" },
      resolveHost: () => new Promise(() => undefined),
    });
    const three = ({ start, message }: typeof silent) =>
      start(async (ctx) => [
        await ctx.deliver("hook", message({ id: "1" })),
        await ctx.deliver("hook", message({ id: "2" })),
        await ctx.deliver("hook", message({ id: "3" })),
      ]);
    const held = { status: "waiting", mayHaveArrived: false, sends: 0 };
    const started = performance.now();
    const [answered, found] = await Promise.all([three(silent), three(unresolved)]);
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(answered).toMatchObject({
      result: [{ status: "unknown", reason: "The receiver did not answer." }, held, held],
    });
    // Nothing left the add-on, so the message is not lost.
    expect(found).toMatchObject({
      result: [
        { status: "waiting", reason: "The receiver could not be reached.", mayHaveArrived: false },
        held,
        held,
      ],
    });
  }, 30_000);

  it("asks a receiver that hangs once for a run, however many answers were lost", async () => {
    let hangs = false;
    const it = await bench("leave", "sqlite", { answer: () => (hangs ? "no-answer" : 500) });
    const messages = ["1", "2", "3"].map((id) => ({ id, readBack: `${hook}/${id}` }));
    expect(await it.run(...messages)).toEqual(["unknown", "unknown", "unknown"]);
    await it.db.run(
      sql(
        "UPDATE clockify_addon_deliveries SET state = 'sending', claim = 'gone', due_at = 0 WHERE message_id = '3'",
      ),
    );
    hangs = true;
    const before = it.receiver.calls.length;
    const started = performance.now();
    expect(await it.run(...messages, { id: "4" })).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "waiting",
    ]);
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(it.receiver.calls).toHaveLength(before + 1);
  }, 45_000);

  it("holds the other messages after a send that hangs, also when the receiver has the message", async () => {
    const it = await bench("leave", "sqlite", {
      answer: ({ method }) => (method === "GET" ? 200 : "no-answer"),
    });
    const readBack = hook + "/1";
    expect(await it.run({ id: "1", readBack }, { id: "2", readBack })).toEqual([
      "delivered",
      "waiting",
    ]);
  }, 30_000);

  it("reads the body of an answer until the deadline, once for a run", async () => {
    const hanging = createServer((_request, response) => void response.writeHead(200).write("{"));
    await new Promise<void>((resolve) => hanging.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      hanging.closeAllConnections();
      hanging.close();
    });
    const it = await bench();
    await it.restart({
      variables: {
        ...it.receiver.variables,
        OUTSIDE_LOCAL_ORIGIN: `http://127.0.0.1:${(hanging.address() as AddressInfo).port}`,
      },
    });
    const started = performance.now();
    expect(await it.run({ id: "1", readAnswer }, { id: "2", readAnswer })).toEqual([
      "unknown",
      "waiting",
    ]);
    expect(performance.now() - started).toBeLessThan(15_000);
    it.later(FIRST_RETRY_MS);
    // Without the function the body does not matter.
    expect(await it.run({ id: "3" })).toEqual(["delivered"]);
  }, 30_000);

  it("reports a readAnswer that does not say what the answer means", async () => {
    const it = await bench("send-again");
    const late = (() => Promise.resolve("accepted")) as unknown as typeof readAnswer;
    expect(await it.deliver({ readAnswer: late })).toMatchObject({ status: "unknown" });
    expect(it.errors).toEqual([
      'readAnswer must return "accepted", { refused: reason } or { later: reason }.',
    ]);
  });

  it("does not follow a redirect", async () => {
    const it = await bench();
    const elsewhere = (status: number) =>
      new Response(null, { status, headers: { location: it.receiver.origin + "/elsewhere" } });
    it.receiver.answerNext(elsewhere(307));
    expect(await it.deliver()).toMatchObject({
      status: "waiting",
      reason: "The receiver answered HTTP 307.",
      until: it.now + FIRST_RETRY_MS,
    });
    expect(it.receiver.calls.map(({ path }) => path)).toEqual(["/hook"]);
    // A redirected question has no answer either.
    it.receiver.answerNext(500, elsewhere(302));
    expect(await it.deliver({ id: "2", readBack: hook + "/2" })).toMatchObject({
      status: "unknown",
    });
    expect(it.receiver.calls).toHaveLength(3);
  });

  it("asks only at an address that it may send to", async () => {
    const it = await bench();
    it.receiver.answerNext(500);
    expect(await it.deliver({ readBack: "https://10.0.0.8/hook/report-1" })).toMatchObject({
      status: "unknown",
    });
    expect(it.receiver.calls.map(({ method }) => method)).toEqual(["POST"]);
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

  it("sends to a typed address only when it is https on a public host, and asks for another one", async () => {
    const it = await bench();
    const refused = { status: "waiting", until: null, mayHaveArrived: false };
    for (const to of [
      "http://example.com/hook",
      "https://10.0.0.8/hook",
      "https://localhost/x",
      "hooks.example.com/services/s3cr3t",
      '"https://hooks.example.com/services/s3cr3t"',
      "",
    ]) {
      const result = await it.deliver({ to });
      expect(result).toMatchObject({
        ...refused,
        reason: expect.stringMatching(/^The address is not allowed: the address /),
        sends: 0,
      });
      // A job stores the reason and a page shows it, and the path of a chat webhook is its token.
      expect(JSON.stringify(result)).not.toContain("s3cr3t");
    }
    expect(it.receiver.calls).toEqual([]);
    expect(await it.deliver()).toEqual({ status: "delivered", sends: 1 });
    // The name of a public host can belong to a private address. The check comes before the send.
    const inside = await bench("leave", "sqlite", {
      variables: { CHAT_API_URL: "https://chat.example.com" },
      resolveHost: () => Promise.resolve(["10.0.0.7"]),
    });
    expect(await inside.deliver()).toEqual({
      status: "waiting",
      reason: "The address is not allowed: the name of the host belongs to a private address.",
      until: inside.now + FIRST_RETRY_MS,
      mayHaveArrived: false,
      sends: 1,
    });
    expect(inside.receiver.calls).toEqual([]);
  });

  it("continues the address that the operator set, cannot leave it, and follows a corrected one", async () => {
    const it = await bench();
    it.receiver.answerNext(404);
    const send = (fields: object = {}) =>
      it.deliver({ to: "/messages?draft=1", ...fields }, "chat");
    const waiting = { status: "waiting", until: it.now + FIRST_RETRY_MS, sends: 1 };
    expect(await send()).toMatchObject(waiting);
    expect(await send()).toMatchObject(waiting);
    await it.restart({
      variables: { ...it.receiver.variables, CHAT_API_URL: "https://chat.example.com/api/v2" },
    });
    expect(await send()).toEqual({ status: "delivered", sends: 1 });
    expect(it.receiver.calls.map(({ path }) => path)).toEqual([
      "/messages?draft=1",
      "/api/v2/messages?draft=1",
    ]);
    const stored = await it.rows();
    for (const away of ["https://other.example.com/", "../admin", "/%2e%2e/admin"])
      for (const fields of [{ to: away }, { to: "/messages", readBack: away }])
        expect(await it.refusal({ id: "away", ...fields }, "chat"), away).toContain(
          "the declared address of chat",
        );
    expect(await it.rows()).toEqual(stored);
    expect(it.receiver.calls).toHaveLength(2);
  });

  it("sends only to a service that the add-on declares with `sends`, and says what to declare", async () => {
    const it = await bench();
    for (const service of ["fax", "toString"])
      expect(await it.refusal({}, service)).toMatch(
        new RegExp(`^ctx\\.deliver\\("${service}", .*"outside" of addon\\.spec\\.json.*typedBy`),
      );
    // The person who approved the add-on read that it only reads there.
    expect(await it.refusal({}, "calendar")).toMatch(
      /^outside\.calendar .*Say in sends what it is/,
    );
    expect(await it.rows()).toEqual([]);
  });

  it("counts the same ID for two services as two messages", async () => {
    const it = await bench();
    expect(await it.deliver()).toMatchObject({ status: "delivered" });
    expect(await it.deliver({ to: "/messages" }, "chat")).toMatchObject({ status: "delivered" });
    expect(it.receiver.calls.map(({ path }) => path)).toEqual(["/hook", "/messages"]);
    // A message that goes first at one service does not hold up this ID at the other.
    it.receiver.answerNext(429);
    for (const id of ["a", "b"]) await it.deliver({ id, to: "/messages" }, "chat");
    it.later(HOUR);
    expect(await it.deliver({ id: "a" })).toMatchObject({ status: "delivered" });
  });

  it("asks for the decision of the spec, and refuses a message that it could not send", async () => {
    const undecided = await bench(null);
    expect(await undecided.refusal()).toContain('"delivery.lostAnswer"');
    expect(undecided.receiver.calls).toEqual([]);
    const it = await bench();
    const failed = async (fields: Partial<DeliveryMessage>) =>
      (await it.start((ctx) => ctx.deliver("hook", it.message(fields)))).status;
    for (const fields of [
      { id: "" },
      { id: "two\nlines" },
      { maxSends: 0 },
      { attempt: 1.5 },
      { headers: { "bad header": "x" } },
      { sign: { header: "x-signature", secret: "" } },
      { body: undefined as never },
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

  it("tells the owner of the add-on when a message to a declared address stops, and a released one goes out", async () => {
    const it = await bench("send-again");
    it.receiver.answer = () => 401;
    const send = () => it.deliver({ to: "/messages" }, "chat");
    let result = await send();
    for (let sends = 1; sends < 10; sends++) {
      it.later(DAY);
      result = await send();
    }
    expect(result).toMatchObject({ status: "waiting", until: null, sends: 10 });
    // Until then a later send could help, so nobody had to know.
    expect(it.errors).toEqual([
      expect.stringMatching(
        /^The message report-1 to chat was not delivered, and the add-on does not send it again by itself\. The receiver answered HTTP 401\. The add-on stopped after 10 sends\./,
      ),
    ]);
    it.receiver.answer = () => 200;
    it.later(DAY);
    expect(await send()).toMatchObject({ status: "waiting", until: null });
    // The statement of docs/guides/deployment-and-operations.md.
    await it.db.run(
      sql(
        "UPDATE clockify_addon_deliveries SET sends = 0, due_at = 0 WHERE service = 'chat' AND state = 'waiting' AND due_at IS NULL AND may_have_arrived = 0",
      ),
    );
    expect(await send()).toEqual({ status: "delivered", sends: 1 });
    expect(it.errors).toHaveLength(1);

    // The people who typed an address see the state in the add-on, and only they can correct it.
    it.receiver.answer = () => 401;
    expect(await it.deliver({ id: "report-2", maxSends: 1 })).toMatchObject({ until: null });
    expect(it.errors).toHaveLength(1);
  });
});
