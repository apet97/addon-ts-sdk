import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { routes, webhookExamples } from "../src/generated/fixtures.js";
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
  assert.equal(selected.name, schema);
  const server = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin,
    publicKey: clock.publicKeyPem,
    fetch: refusalLog().watch(clock.fetch),
    db,
    codec: tokenCodec(secret),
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
  for (const { path, method, admin, start } of routes) {
    const response = await clock.sendFromComponent(path, { method });
    assert.equal(response.status, 200, path);
    const reply = (await response.json()) as {
      status?: unknown;
      subjectId?: unknown;
    };
    if (start) {
      assert.equal(reply.status, "started", path);
      await finished(String(reply.subjectId), start.succeeded);
    }
    if (admin)
      assert.equal(
        (await clock.sendFromComponent(path, { method, role: "member" }))
          .status,
        403,
        path,
      );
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
  for (const { event, path, payload, once } of webhookExamples) {
    const send = () =>
      clock.sendWebhook(
        event,
        { ...payload, workspaceId: clock.workspaceId },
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
