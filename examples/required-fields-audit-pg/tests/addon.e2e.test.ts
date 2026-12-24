import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import {
  exampleDeliveries,
  fillWorkspace,
  refusalLog,
  watchUpdates,
} from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  routes,
  schedules,
  webhookExamples,
} from "../src/generated/fixtures.js";
import { operations } from "../src/generated/operations.js";
import { assets } from "../src/generated/pages.js";
import expected from "../manifest.json" with { type: "json" };
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import {
  createPostgresDatabase,
  sql,
} from "@apet97/clockify-addon-sdk/stores/postgres";
const jobPolls = 500;
const pollMs = 10;

test("signed Clockify installation, pages, actions, deliveries and removal", async (t) => {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok);
  const manifest = validated.value;
  const parentOrigin = "https://app.clockify.me";
  // The add-on runs on this machine's clock, so its workspace does too. The emulator's own clock stands still, so
  // its limit of requests in one second is off. It holds more rows than one page of each list in uses.
  const clock = emulateAddon({
    manifest,
    role: "owner",
    handler: (req) => dispatch(req),
    now: new Date().toISOString(),
    rateLimit: false,
    decisions: "model",
  });
  t.after(() => clock.close());
  fillWorkspace(clock, Object.values(operations).flat());
  const updates = watchUpdates(clock);
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64");

  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(
    connectionString,
    "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.",
  );
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => pool.end());
  const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  cleanup.defer(async () => {
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    const result = await pool.query(
      "SELECT 1 FROM pg_namespace WHERE nspname = $1",
      [schema],
    );
    assert.equal(result.rowCount, 0);
  });
  const db = createPostgresDatabase(pool, { schema });
  const [selected] = await db.run(sql("SELECT current_schema() AS name"));
  assert.equal(selected?.name, schema);
  const server = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin,
    publicKey: clock.publicKeyPem,
    fetch: refusalLog().watch(clock.fetch),
    db,
    codec: tokenCodec(secret),
    schedule: "manual",
  });
  cleanup.defer(() => server.close());
  function dispatch(request: Request): Promise<Response> {
    // On a busy machine the server can close a resting connection as the next request takes it.
    request.headers.set("connection", "close");
    return fetch(
      server.url + request.url.slice(manifest.baseUrl.length),
      request,
    );
  }
  const jobs = server.addon.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read needs no Clockify client.")),
  );
  const { db: jobStore } = server.addon.stores;
  /** Wait until no job runs, then say how the last run of each job ended. */
  async function settled() {
    for (let poll = 0; ; poll++) {
      const runs =
        (await jobStore?.run({
          sql: "SELECT kind, status FROM clockify_job_receipts ORDER BY started_at",
          params: [],
        })) ?? [];
      if (poll === jobPolls || runs.every(({ status }) => status !== "running"))
        return new Map(
          runs.map(({ kind, status }) => [
            (JSON.parse(String(kind)) as string[])[0],
            status,
          ]),
        );
      await delay(pollMs);
    }
  }
  async function finished(subjectId: string, succeeded: string) {
    let subject = await jobs.status(subjectId);
    for (
      let poll = 0;
      poll < jobPolls && subject?.status !== "unowned";
      poll++
    ) {
      await delay(pollMs);
      subject = await jobs.status(subjectId);
    }
    assert.equal(subject?.state, succeeded, subjectId);
  }

  const get = (path: string) => dispatch(new Request(manifest.baseUrl + path));
  const served = await get("/manifest");
  assert.equal(served.status, 200);
  assert.deepEqual(await served.json(), expected);
  assert.equal((await get("/healthz")).status, 200);
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const pages = [
    ...(manifest.components ?? []),
    ...(typeof manifest.settings === "string"
      ? [{ path: manifest.settings, accessLevel: "ADMINS" }]
      : []),
  ];
  for (const { path, accessLevel } of pages) {
    assert.equal((await get(path)).status, 401, path);
    const page = await clock.sendComponent(path);
    assert.equal(page.status, 200, path);
    assert.ok(page.headers.get("content-type")?.startsWith("text/html"), path);
    // Clockify shows the tab of a page for everyone to each person. A page that only some can use says who they are.
    assert.equal(
      (await clock.sendComponent(path, { role: "member" })).status,
      accessLevel === "ADMINS" ? 403 : 200,
      path +
        (accessLevel === "ADMINS"
          ? " is for admins."
          : " is for everyone: answer 200, and say in the page who can use it."),
    );
  }
  for (const [path, { body }] of Object.entries(assets)) {
    const asset = await get(path);
    assert.equal(asset.status, 200, path);
    assert.equal(await asset.text(), body, path);
  }
  for (const {
    path,
    method,
    admin,
    start,
    url = path,
    params,
    body,
  } of routes) {
    const response = await clock.sendFromComponent(url, { method, body });
    // A sample path parameter or body may name nothing (a 404 is a fine answer), so a route only has to
    // accept the caller and not fail. tests/routes.test.ts checks what each route answers.
    if (params || !start)
      assert.ok(
        response.status < 500 && ![401, 403, 405].includes(response.status),
        path + " returned " + response.status,
      );
    else assert.equal(response.status, 200, path);
    // A view may send a file such as a CSV; only a JSON reply carries a job status.
    const json = (response.headers.get("content-type") ?? "").startsWith(
      "application/json",
    );
    const reply = (json ? await response.json() : {}) as {
      status?: unknown;
      subjectId?: unknown;
    };
    if (!json) await response.body?.cancel();
    if (start) {
      assert.equal(reply.status, "started", path);
      await finished(String(reply.subjectId), start.succeeded);
    }
    if (admin)
      assert.equal(
        (await clock.sendFromComponent(url, { method, body, role: "member" }))
          .status,
        403,
        path,
      );
  }
  if (schedules.length) {
    await settled();
    // Jobs with one open run per workspace take turns: a refused one starts when the other has ended.
    for (const turn of schedules.keys()) {
      const outcomes = await server.addon.runSchedules();
      if (turn === 0)
        assert.deepEqual(
          outcomes.map(({ job }) => job),
          schedules,
        );
      for (const outcome of outcomes)
        if (outcome.status === "started") await outcome.completion;
      if (!outcomes.some(({ status }) => status === "refused")) break;
    }
    // The installation or an action may have started a job already, so it is not due again. That run counts.
    const ended = await settled();
    for (const job of schedules) assert.equal(ended.get(job), "succeeded", job);
  }
  for (const { type } of manifest.lifecycle ?? []) {
    if (type === "STATUS_CHANGED")
      assert.ok(
        (await clock.sendLifecycle(type, { status: "ACTIVE" })).ok,
        type,
      );
    if (type === "SETTINGS_UPDATED")
      assert.ok((await clock.sendLifecycle(type, { settings: [] })).ok, type);
  }
  // A handler reads the record again, and it may be gone by then: each event comes about a record that the emulator
  // holds and, unless it reports a new record, also about one that nobody has.
  for (const { event, path, payload: example, once } of webhookExamples)
    for (const { about, payload } of exampleDeliveries(
      event,
      example,
      clock.state,
    )) {
      const send = () =>
        clock.sendWebhook(
          event,
          { ...payload, workspaceId: clock.workspaceId },
          { path },
        );
      const delivery = await send();
      assert.ok(
        delivery.ok,
        event + " about " + about + " returned " + delivery.status,
      );
      if (once)
        assert.equal((await send()).status, 204, event + " about " + about);
    }
  assert.ok((await clock.sendLifecycle("DELETED")).ok);
  assert.equal(
    (await clock.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status,
    401,
  );
  // Clockify resets what the body of an update leaves out.
  assert.deepEqual(updates.lost, []);
});
