import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  routes,
  schedules,
  webhookExamples,
} from "../src/generated/fixtures.js";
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
  const clock = emulateAddon({
    manifest,
    role: "owner",
    decisions: "model",
    handler: (req) => dispatch(req),
  });
  t.after(() => clock.close());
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
    return fetch(
      server.url + request.url.slice(manifest.baseUrl.length),
      request,
    );
  }
  const jobs = server.addon.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read needs no Clockify client.")),
  );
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
    assert.equal(
      (await clock.sendComponent(path, { role: "member" })).status,
      accessLevel === "ADMINS" ? 403 : 200,
      path,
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
  const started = await server.addon.runSchedules();
  assert.deepEqual(
    started.map(({ job, status }) => [job, status]),
    schedules.map((job) => [job, "started"]),
  );
  for (const outcome of started)
    if (outcome.status === "started")
      assert.equal((await outcome.completion).status, "succeeded", outcome.job);
  for (const { type } of manifest.lifecycle ?? []) {
    if (type === "STATUS_CHANGED")
      assert.ok(
        (await clock.sendLifecycle(type, { status: "ACTIVE" })).ok,
        type,
      );
    if (type === "SETTINGS_UPDATED")
      assert.ok((await clock.sendLifecycle(type, { settings: [] })).ok, type);
  }
  // Each example names a record the emulator holds, so a handler that reads the entity again finds it.
  const tables = [
    [/TIMER|TIME_ENTRY/, "entries"],
    [/PROJECT/, "projects"],
    [/CLIENT/, "clients"],
    [/TAG/, "tags"],
  ] as const;
  const seeded = (event: string) => {
    const table = tables.find(([pattern]) => pattern.test(event))?.[1];
    const record = table ? clock.state[table][0] : undefined;
    return record
      ? {
          id: record.id,
          ...(typeof record.userId === "string" && { userId: record.userId }),
        }
      : {};
  };
  for (const { event, path, payload, once } of webhookExamples) {
    const send = () =>
      clock.sendWebhook(
        event,
        { ...payload, ...seeded(event), workspaceId: clock.workspaceId },
        { path },
      );
    const delivery = await send();
    assert.ok(delivery.ok, event + " returned " + delivery.status);
    if (once) assert.equal((await send()).status, 204, event);
  }
  assert.ok((await clock.sendLifecycle("DELETED")).ok);
  assert.equal(
    (await clock.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status,
    401,
  );
});
