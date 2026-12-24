import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import {
  exampleDeliveries,
  fillWorkspace,
  clockedWorker,
  scheduledWeek,
  outsideReceiver,
  refusalLog,
  watchUpdates,
} from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  routes,
  schedules,
  webhookExamples,
} from "../src/generated/fixtures.js";
import { metadata, operations } from "../src/generated/operations.js";
import { assets } from "../src/generated/pages.js";
import expected from "../manifest.json" with { type: "json" };
import { build } from "esbuild";
import {
  Miniflare,
  convertV4MiniflareOptions,
  Response as WorkerResponse,
} from "miniflare";
import { setTimeout as delay } from "node:timers/promises";
const jobPolls = 500;
const pollMs = 10;
/** A run that does not end holds the next one back, and it ends with the process. */
const endless = (job: string) =>
  `The job ${job} did not end in time. Let each run end and store how far it came. The next run goes on, with every: minute at the soonest.`;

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
  const outside = await outsideReceiver(metadata.outside);
  t.after(() => outside.close());
  const bundle = await build({
    bundle: true,
    format: "esm",
    write: false,
    target: "es2022",
    external: ["cloudflare:workers"],
    stdin: { resolveDir: process.cwd(), contents: clockedWorker },
  });
  const twinFetch = refusalLog().watch(clock.fetch);
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: "2026-07-12",
      bindings: {
        PUBLIC_BASE_URL: manifest.baseUrl,
        CLOCKIFY_PARENT_ORIGIN: parentOrigin,
        PUBLIC_KEY: clock.publicKeyPem,
        ...outside.variables,
        ADDON_KEY: secret,
      },
      d1Databases: ["DB"],
      unsafeTriggerHandlers: true,
      async outboundService(request) {
        const response = await (
          request.url.startsWith(outside.origin) ? fetch : twinFetch
        )(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body: request.body && (await request.arrayBuffer()),
        });
        return new WorkerResponse(
          response.body && (await response.arrayBuffer()),
          {
            status: response.status,
            headers: Object.fromEntries(response.headers),
          },
        );
      },
    }),
  );
  t.after(() => runtime.dispose());
  async function dispatch(request: Request): Promise<Response> {
    const response = await runtime.dispatchFetch(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: request.body && (await request.arrayBuffer()),
    });
    return new Response(response.body && (await response.arrayBuffer()), {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    });
  }
  const db = await runtime.getD1Database("DB");
  /** Wait until no job runs and done() holds, then say how the last run of each job ended. */
  async function settled(done: (ended: Map<string, string>) => boolean) {
    for (let poll = 0; ; poll++) {
      const { results: runs } = await db
        .prepare(
          "SELECT kind, status FROM clockify_job_receipts ORDER BY started_at",
        )
        .all<{ kind: string; status: string }>();
      const ended = new Map(
        runs.map(({ kind, status }) => [
          (JSON.parse(kind) as string[])[0]!,
          status,
        ]),
      );
      if (
        poll === jobPolls ||
        (runs.every(({ status }) => status !== "running") && done(ended))
      )
        return ended;
      await delay(pollMs);
    }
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
      assert.equal(
        (await settled((ended) => ended.has(start.job))).get(start.job),
        "succeeded",
        path,
      );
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
    const all = (ended: Map<string, string>) =>
      schedules.every((job) => ended.has(job));
    // The installation or an action may have started a scheduled job already. That run counts.
    let ended = await settled(() => true);
    // Jobs with one open run per workspace take turns: a refused one starts when the other has ended.
    for (const turn of schedules.keys()) {
      if (turn > 0 && all(ended)) break;
      assert.equal(
        (
          await runtime.dispatchFetch(
            "http://localhost/cdn-cgi/local/scheduled",
          )
        ).status,
        200,
      );
      const { size } = ended;
      ended = await settled((now) => all(now) || now.size > size);
    }
    for (const job of schedules) {
      assert.notEqual(ended.get(job), "running", endless(job));
      assert.equal(ended.get(job), "succeeded", job);
    }
  }
  // A job with a rule about days or hours can have nothing to do now, so the Worker's clock goes through a week.
  const week = await scheduledWeek({
    clock,
    db,
    start: (at) =>
      runtime.dispatchFetch(
        "http://localhost/cdn-cgi/local/scheduled?time=" + at,
      ),
    outside,
  });
  for (const line of week.lines) t.diagnostic(line);
  assert.deepEqual(week.failed, []);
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
