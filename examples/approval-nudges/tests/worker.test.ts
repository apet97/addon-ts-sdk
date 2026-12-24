/**
 * The built Worker in workerd with a D1 database, in a workspace with 300 people. Cloudflare stops a run that passes a
 * limit, and nobody would hear of it. So the test counts the queries where Cloudflare does, at the database.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  outsideReceiver,
  refusalLog,
} from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { build } from "esbuild";
import {
  convertV4MiniflareOptions,
  Miniflare,
  Response as WorkerResponse,
} from "miniflare";
import { addon } from "../src/generated/addon.js";
import {
  managerByGroup,
  openSlack,
  OTHER,
  OWNER,
  person,
  timesheet,
} from "./office.js";

const PEOPLE = Array.from({ length: 300 }, (_, index) => person(index + 1));
/** For one run on the paid plan. A query is a subrequest too, and a batch is one query. */
const LIMITS = { queries: 1000, subrequests: 10_000 };
const MINUTE = 60_000;

/** The Worker of src/index.ts, with a clock that the test sets and a count of the queries. */
const WORKER = `
import { env } from "cloudflare:workers";
import { worker } from "@apet97/clockify-addon-sdk/runtime/worker";
import { addon } from "./src/generated/addon.ts";
import { tokenCodec } from "./src/generated/codec.ts";
let ahead = 0;
let queries = 0;
const statement = (inner) => ({
  inner,
  bind: (...values) => statement(inner.bind(...values)),
  all: () => (queries++, inner.all()),
});
const DB = {
  prepare: (text) => statement(env.DB.prepare(text)),
  batch: (list) => (queries++, env.DB.batch(list.map(({ inner }) => inner))),
};
const app = worker(addon, {
  publicKey: env.PUBLIC_KEY,
  codec: tokenCodec(env.ADDON_KEY),
  now: () => Date.now() + ahead,
});
export default {
  fetch(request, bindings, context) {
    if (request.url.endsWith("/queries")) return Response.json(queries);
    ahead = Number(request.headers.get("x-now")) - Date.now();
    return app.fetch(request, { ...bindings, DB }, context);
  },
  scheduled(event, bindings, context) {
    ahead = event.scheduledTime - Date.now();
    return app.scheduled(event, { ...bindings, DB }, context);
  },
};
`;

async function startWorker(
  t: TestContext,
  options: { readonly now: string; readonly seed: object },
) {
  const { manifest } = await addon.compile();
  const clock = emulateAddon({
    manifest,
    role: "owner",
    decisions: "model",
    // The emulator's clock stands still during a run, so its limit for one second would never end.
    rateLimit: false,
    ...options,
    handler: (request) => dispatch(request),
  });
  t.after(() => clock.close());
  const slack = openSlack(clock);
  const outside = await outsideReceiver(addon.definition.outside);
  outside.answer = slack.receive;
  t.after(() => outside.close());
  const { outputFiles } = await build({
    bundle: true,
    format: "esm",
    write: false,
    target: "es2022",
    external: ["cloudflare:workers"],
    stdin: { resolveDir: process.cwd(), contents: WORKER },
  });
  const clockify = refusalLog().watch(clock.fetch);
  let requests = 0;
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0]!.text,
      compatibilityDate: "2026-07-12",
      bindings: {
        PUBLIC_BASE_URL: manifest.baseUrl,
        CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me",
        PUBLIC_KEY: clock.publicKeyPem,
        ADDON_KEY: Buffer.alloc(32, "key").toString("base64"),
        ...outside.variables,
      },
      d1Databases: ["DB"],
      unsafeTriggerHandlers: true,
      async outboundService(request) {
        requests++;
        const call = request.url.startsWith(outside.origin) ? fetch : clockify;
        const response = await call(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body: request.body && (await request.arrayBuffer()),
        });
        return new WorkerResponse(await response.arrayBuffer(), {
          status: response.status,
          headers: Object.fromEntries(response.headers),
        });
      },
    }),
  );
  t.after(() => runtime.dispose());
  async function dispatch(request: Request): Promise<Response> {
    const response = await runtime.dispatchFetch(request.url, {
      method: request.method,
      headers: {
        ...Object.fromEntries(request.headers),
        "x-now": String(clock.now()),
      },
      body: request.body && (await request.arrayBuffer()),
    });
    return new Response(response.body && (await response.arrayBuffer()), {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    });
  }
  const queries = async () =>
    (await (
      await runtime.dispatchFetch(`${manifest.baseUrl}/queries`)
    ).json()) as number;
  const db = await runtime.getD1Database("DB");

  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const saved = await clock.sendFromComponent("/actions/connect", {
    method: "POST",
    body: { token: slack.token },
  });
  assert.equal(saved.status, 200, await saved.text());
  return {
    clock,
    slack,
    /** Start the cron trigger every five minutes from an instant on. The most expensive run must fit the limits. */
    async runs(from: string, times: number) {
      const highest = { queries: 0, subrequests: 0 };
      for (let run = 1; run <= times; run++) {
        const at = Date.parse(from) + (run - 1) * 5 * MINUTE;
        await clock.advance(at - clock.now());
        const before = { queries: await queries(), requests };
        await runtime.dispatchFetch(
          `http://localhost/cdn-cgi/local/scheduled?time=${at}`,
        );
        for (;;) {
          const last = await db
            .prepare(
              "SELECT status FROM clockify_job_receipts ORDER BY started_at DESC",
            )
            .first<{ status: string }>();
          if (last?.status === "succeeded") break;
          assert.equal(last?.status, "running");
          await delay(20);
        }
        const cost = (await queries()) - before.queries;
        highest.queries = Math.max(highest.queries, cost);
        highest.subrequests = Math.max(
          highest.subrequests,
          cost + requests - before.requests,
        );
      }
      t.diagnostic(`${from}: ${JSON.stringify(highest)}`);
      assert.ok(highest.queries < LIMITS.queries);
      assert.ok(highest.subrequests < LIMITS.subrequests);
      return highest;
    },
  };
}

test("on Monday 300 people get one message each before 12:00, and no run passes a limit", async (t) => {
  const { clock, slack, runs } = await startWorker(t, {
    now: "2026-12-20T10:00:00Z",
    seed: { users: PEOPLE },
  });
  // It is Monday in the first time zone, and the run reads 20 profiles. Each run of the morning reads 20 more.
  await runs("2026-12-20T10:00:00Z", 1);
  await runs("2026-12-21T09:00:00Z", 16);
  // The emulated workspace has two people of its own.
  const everybody = PEOPLE.length + 2;
  assert.equal(slack.messages.length, everybody);
  assert.equal(new Set(slack.messages.map(({ to }) => to)).size, everybody);
  const tab = await clock.sendComponent("/components/reminders");
  assert.match(await tab.text(), /302\s+on\s+Monday/);
});

test("on Wednesday 300 open timesheets fit, also when Clockify names each person's managers one by one", async (t) => {
  const team = managerByGroup(OTHER, ...PEOPLE.map(({ id }) => id));
  const { slack, runs } = await startWorker(t, {
    now: "2026-12-23T08:55:00Z",
    seed: {
      users: [person(0, { roles: [team] }), ...PEOPLE],
      approvals: PEOPLE.map(({ id }, index) =>
        timesheet(index, id, "2026-12-14", "2026-12-20"),
      ),
    },
  });
  const { subrequests } = await runs("2026-12-23T09:00:00Z", 1);
  assert.ok(subrequests > PEOPLE.length, "the run asks for each person");
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [person(0).id],
  );
});

test("on Wednesday 1,000 open timesheets take some runs, and the manager of the last one gets the message too", async (t) => {
  const many = Array.from({ length: 1000 }, (_, index) => person(index + 1));
  const all = many.map(({ id }) => id);
  const managerOf = (...team: (string | undefined)[]) => ({
    role: "TEAM_MANAGER",
    entities: team.map((id) => ({ id, source: null })),
  });
  const { slack, runs } = await startWorker(t, {
    now: "2026-12-23T08:55:00Z",
    seed: {
      users: [
        // The only manager of the first person gets no reminder, so the owner gets a message. The admin gets none about
        // that, because the admin manages the last person. Nobody knows this before the fourth run.
        person(2000, {
          settings: { timeZone: "Nowhere/Town" },
          roles: [managerByGroup(OTHER, ...all)],
        }),
        person(2001, { roles: [managerOf(OTHER, ...all.slice(1))] }),
        person(2002, {
          roles: [{ role: "WORKSPACE_ADMIN" }, managerOf(all.at(-1))],
        }),
        ...many,
      ],
      approvals: all.map((id, index) =>
        // IDs of one length keep this order in Clockify's list.
        timesheet(index + 1000, id, "2026-12-14", "2026-12-20"),
      ),
    },
  });
  await runs("2026-12-23T09:00:00Z", 5);
  assert.deepEqual(
    slack.messages.map(({ to, text }) => `${to} ${text}`).sort(),
    [
      `${OWNER} Timesheets wait for approval in Clockify, and no manager gets a reminder about them today.`,
      ...[2001, 2002].map(
        (number) =>
          `${person(number).id} Timesheets wait for your approval in Clockify.`,
      ),
    ],
  );
});
