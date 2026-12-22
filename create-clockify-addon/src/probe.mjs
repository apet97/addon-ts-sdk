import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { addonTables, cleanupCheck } from "./cleanup.mjs";
import { compileSpec } from "./compile.mjs";
import { createExercise } from "./exercise.mjs";
import { operatorSecrets } from "./outside.mjs";
import { keepLocal, unmet, watchTraffic } from "./traffic.mjs";

const parentOrigin = "https://app.clockify.me";
const minHstsSeconds = 31_536_000;
const keyBytes = 32;
const refused = new Set([401, 403]);
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
/** What openTwin says when the add-on refuses its installation. */
const refusedInstallation = /^INSTALLED answered (\d+)\.$/;
/** Longer than the second in which the kit counts the requests to Clockify, so that no request waits for an earlier one. */
const betweenRequestsMs = 2_000;
/** Signals after which a local add-on process closes its store before it ends. */
export const stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"];

/** A local budget for one request in the emulator. Marketplace guidance asks for timely answers without a number. */
export const responseBudgetMs = 2_000;

/** The rows of every table in the database, as JSON text per table. */
async function tableTexts(db) {
  const tables = await db.run({
    sql:
      db.dialect === "postgres"
        ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'"
        : "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_'",
    params: [],
  });
  const texts = [];
  for (const { name } of tables) {
    const rows = await db.run({
      sql: `SELECT * FROM "${String(name).replaceAll('"', '""')}"`,
      params: [],
    });
    texts.push([
      String(name),
      JSON.stringify(rows, (_, value) =>
        typeof value === "bigint" ? String(value) : value,
      ),
    ]);
  }
  return texts;
}

/** Time each request that the emulator sends to the add-on. */
function timedEmulator(emulator, timed) {
  return Object.assign(Object.create(emulator), {
    sendLifecycle: (type, ...rest) =>
      timed(`lifecycle ${type}`, () => emulator.sendLifecycle(type, ...rest)),
    sendComponent: (path, ...rest) =>
      timed(`GET ${path}`, () => emulator.sendComponent(path, ...rest)),
    sendWebhook: (event, ...rest) =>
      timed(`webhook ${event}`, () => emulator.sendWebhook(event, ...rest)),
  });
}

/** Collect console and stdout/stderr output, keeping the last max lines, until restore is called. */
export function capture(max = Infinity) {
  const lines = [];
  const restore = [];
  const add = (text) => {
    lines.push(text);
    if (lines.length > max) lines.shift();
    return true;
  };
  for (const name of ["log", "info", "warn", "error", "debug"]) {
    const original = console[name];
    console[name] = (...args) =>
      add(
        args
          .map((arg) =>
            typeof arg === "string" ? arg : inspect(arg, { depth: 8 }),
          )
          .join(" "),
      );
    restore.push(() => (console[name] = original));
  }
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = (chunk) => add(String(chunk));
    restore.push(() => (stream.write = write));
  }
  return { lines, add, restore: () => restore.forEach((undo) => undo()) };
}

/** Open the project's store for a local run: in memory, or a schema that close() drops. Load resolves packages from the project. */
export async function database(store, load) {
  if (store === "memory") return {};
  if (store === "d1") {
    const [{ Miniflare, convertV4MiniflareOptions }, { createD1Database }] =
      await Promise.all([
        load("miniflare"),
        load("@apet97/clockify-addon-sdk/stores/d1"),
      ]);
    const worker = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: "export default {}",
        d1Databases: ["DB"],
      }),
    );
    return {
      db: createD1Database(await worker.getD1Database("DB")),
      close: () => worker.dispose(),
    };
  }
  if (store === "sqlite") {
    const { createSqliteDatabase } = await load(
      "@apet97/clockify-addon-sdk/stores/sqlite",
    );
    const db = createSqliteDatabase(":memory:");
    return { db, close: () => db.close() };
  }
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    return {
      skip: "Set CLOCKIFY_TEST_POSTGRES_URL to run the runtime checks.",
    };
  const [{ default: pg }, { createPostgresDatabase }] = await Promise.all([
    load("pg"),
    load("@apet97/clockify-addon-sdk/stores/postgres"),
  ]);
  const pool = new pg.Pool({ connectionString });
  const schema = "ready_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  let closing;
  return {
    db: createPostgresDatabase(pool, { schema }),
    close: () =>
      (closing ??= pool
        .query("DROP SCHEMA " + schema + " CASCADE")
        .then(() => pool.end())),
  };
}

/** Whether the input of an operation has a field for the page: in its query, its body or a filter in the body. */
function takesPage(schema) {
  const { properties = {} } = schema ?? {};
  return (
    Object.hasOwn(properties, "page") ||
    Object.values(properties).some(takesPage)
  );
}

/** The same add-on with each run of a job in its own trace, so that no job counts the calls of another one. */
function tracedJobs(defineAddon, addon, traffic) {
  const { definition } = addon;
  const jobs = Object.entries(definition.jobs ?? {});
  if (!jobs.length) return addon;
  return defineAddon({
    ...definition,
    // The definition holds the webhooks and the job of a projection already.
    projections: undefined,
    jobs: Object.fromEntries(
      jobs.map(([name, job]) => [
        name,
        { ...job, run: (ctx) => traffic.job(name, () => job.run(ctx)) },
      ]),
    ),
  });
}

/** Run the project's add-on in the emulator and record each runtime check. Load resolves packages from the project. */
export async function main(load, output) {
  const directory = process.cwd();
  const file = (name) => pathToFileURL(join(directory, name)).href;
  const json = async (name) =>
    JSON.parse(await readFile(join(directory, name), "utf8"));
  const [{ clockifyAddon: target }, manifest, spec] = await Promise.all([
    json("package.json"),
    json("manifest.json"),
    json("addon.spec.json"),
  ]);
  const plan = compileSpec(spec, { directory, source: directory });
  const checks = [];
  /** `unshown` holds what failed because it needs an answer that a local run cannot give. */
  const check = (id, failures, passed, failed, count = 1, unshown = []) =>
    checks.push(
      failures.length
        ? { id, status: "fail", message: `${failed} ${failures.join(", ")}.` }
        : unshown.length
          ? {
              id,
              status: "warn",
              message: `This check has no answer for a call of these, so they are not shown: ${unshown.join(", ")}.`,
            }
          : count
            ? { id, status: "pass", message: passed }
            : { id, status: "skip", message: "Nothing to check." },
    );
  const opened = database(target.store, load);
  for (const signal of stopSignals)
    process.once(signal, () =>
      opened
        .then(
          (storage) => storage.close?.(),
          () => undefined,
        )
        .finally(() => process.kill(process.pid, signal)),
    );
  const storage = await opened;
  if (storage.skip) {
    await writeFile(
      output,
      JSON.stringify({
        checks: [{ id: "runtime", status: "skip", message: storage.skip }],
      }),
    );
    return;
  }
  keepLocal();
  const [
    { emulateAddon },
    { exampleDeliveries, fillWorkspace, openTwin },
    { defineAddon },
    { findOperation },
    { addon },
    fixtures,
  ] = await Promise.all([
    load("@apet97/clockify115-testkit/addon"),
    load("@apet97/clockify-addon-sdk/testing"),
    load("@apet97/clockify-addon-sdk/define"),
    load("@apet97/clockify115-sdk/operations"),
    import(file("src/generated/addon.ts")),
    import(file("src/generated/fixtures.ts")),
  ]);
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(keyBytes)),
  ).toString("base64");
  const codec =
    storage.db &&
    (await import(file("src/generated/codec.ts"))).tokenCodec(secret);
  const errors = [];
  const timings = [];
  // The twin's clock starts at this machine's time, so a handler that reads the machine's clock finds its records too.
  const now = new Date().toISOString();
  let emulator;
  let unlogged;
  let twin;
  // A body that the emulator cannot send, such as broken JSON, replaces the one of the request to its path.
  let raw;
  const emulate = ({ handler, ...options }) => {
    emulator = emulateAddon({
      ...options,
      manifest,
      handler: (request) => {
        const { url, method, headers } = request;
        if (!raw || !new URL(url).pathname.endsWith(raw.path))
          return handler(request);
        const { body } = raw;
        raw = undefined;
        return handler(new Request(url, { method, headers, body }));
      },
    });
    ({ fetch: unlogged } = emulator);
    fillWorkspace(
      emulator,
      plan.slots.flatMap((slot) => slot.uses ?? []),
    );
    return timedEmulator(emulator, timed);
  };
  const traffic = watchTraffic(
    () => emulator.requests,
    (operation) => takesPage(findOperation(operation)?.input),
  );
  /** Time a request: the time that this machine works on it, and the add-on's pauses, which pass on the twin's clock. */
  const timed = async (label, request) => {
    await twin?.advance(betweenRequestsMs);
    const clock = () => twin?.now() ?? emulator.now();
    const paused = clock();
    const started = process.hrtime.bigint();
    try {
      return (await traffic.during(label, request)).value;
    } finally {
      const worked = Number(process.hrtime.bigint() - started) / 1e6;
      if (traffic.counts("time"))
        timings.push({ label, ms: worked + clock() - paused });
    }
  };
  const stranger = emulateAddon({
    manifest,
    role: "owner",
    now,
    handler: (request) => twin.app.fetchHandler(request),
  });
  const installed = (failures) =>
    check(
      "lifecycle.installed",
      failures,
      "The add-on accepts a signed installation.",
      "The installation failed:",
    );

  /** Check the add-on after its installation. */
  async function runtimeChecks() {
    const { app, clock } = twin;
    const send = (method, path) =>
      timed(`${method} ${path}`, () =>
        app.fetchHandler(
          new Request(manifest.baseUrl + path, {
            method,
            ...(method === "POST" && {
              body: "{}",
              headers: { "content-type": "application/json" },
            }),
          }),
        ),
      );
    const served = await send("GET", "/manifest");
    check(
      "manifest",
      served.status === 200 && isDeepStrictEqual(await served.json(), manifest)
        ? []
        : [`GET /manifest (${served.status})`],
      "The add-on serves manifest.json at /manifest.",
      "The served manifest differs from manifest.json:",
    );
    const hsts = /max-age=(\d+)/.exec(
      served.headers.get("strict-transport-security") ?? "",
    );
    check(
      "hsts",
      hsts && Number(hsts[1]) >= minHstsSeconds ? [] : ["GET /manifest"],
      "HTTPS responses send HSTS for at least one year.",
      "Send strict-transport-security with max-age of at least 31536000 on",
    );
    const pages = [
      ...(manifest.components ?? []),
      ...(typeof manifest.settings === "string"
        ? [{ path: manifest.settings, accessLevel: "ADMINS" }]
        : []),
    ];
    const routes = [
      ...(manifest.lifecycle ?? []).map(({ path }) => ["POST", path]),
      ...(manifest.webhooks ?? []).map(({ path }) => ["POST", path]),
      ...pages.map(({ path }) => ["GET", path]),
      ...fixtures.routes.map(({ method, path }) => [method, path]),
    ];
    const open = [];
    for (const [method, path] of routes) {
      const { status } = await send(method, path);
      if (!refused.has(status)) open.push(`${method} ${path} (${status})`);
    }
    check(
      "auth.unsigned",
      open,
      "Every route refuses requests without a Clockify signature.",
      "These routes answer unsigned requests:",
    );
    installed([]);
    const foreign = [];
    if (!refused.has((await stranger.sendLifecycle("INSTALLED")).status))
      foreign.push("INSTALLED");
    for (const { path } of pages)
      if (!refused.has((await stranger.sendComponent(path)).status))
        foreign.push(path);
    for (const { event, path, payload } of fixtures.webhookExamples)
      if (
        !refused.has(
          (
            await stranger.sendWebhook(
              event,
              { ...payload, workspaceId: stranger.workspaceId },
              { path },
            )
          ).status,
        )
      )
        foreign.push(path);
    // Signed for this installation, but naming another workspace in the payload.
    const elsewhere = clock.workspaceId.replace(/.$/, (last) =>
      last === "0" ? "1" : "0",
    );
    for (const { event, path, payload } of fixtures.webhookExamples)
      if (
        !refused.has(
          (
            await clock.sendWebhook(
              event,
              { ...payload, workspaceId: elsewhere },
              { path },
            )
          ).status,
        )
      )
        foreign.push(`${path} (another workspace)`);
    check(
      "auth.foreign",
      foreign,
      "Requests signed by another key, or naming another workspace, are refused.",
      "These routes accept another signing key or workspace:",
    );
    const rendered = [];
    const headers = [];
    const access = [];
    const unshown = [];
    for (const { path, accessLevel } of pages) {
      const { value: page, calls } = await traffic.during(`GET ${path}`, () =>
        clock.sendComponent(path),
      );
      const missing = page.status === 500 && unmet(calls);
      if (missing) {
        unshown.push(`${path}: ${missing}`);
        continue;
      }
      const policy = page.headers.get("content-security-policy") ?? "";
      if (
        page.status !== 200 ||
        !page.headers.get("content-type")?.startsWith("text/html")
      )
        rendered.push(`${path} (${page.status})`);
      else if (
        !policy.includes("frame-ancestors " + parentOrigin) ||
        page.headers.get("x-content-type-options") !== "nosniff"
      )
        headers.push(path);
      const member = await clock.sendComponent(path, { role: "member" });
      if (member.status !== (accessLevel === "ADMINS" ? 403 : 200))
        access.push(`${path} (${member.status})`);
    }
    check(
      "components.render",
      rendered,
      "Every page renders HTML for the owner.",
      "These pages do not render:",
      pages.length,
      unshown,
    );
    check(
      "components.headers",
      headers,
      "Pages send the Clockify frame policy and nosniff.",
      "These pages lack the frame policy or nosniff:",
      pages.length,
    );
    check(
      "components.access",
      access,
      "Pages follow their access level for members.",
      "These pages ignore their access level:",
      pages.length,
    );
    checks.push(
      ...(await createExercise({
        app,
        clock,
        traffic,
        storage,
        plan,
        pages,
        errors,
        directory,
        fixtures,
        exampleDeliveries,
        sendRoute: (path, { raw: body, ...options }) => {
          const [route] = path.split("?");
          if (body !== undefined) raw = { path: route, body };
          return timed(`${options.method} ${route}`, () =>
            clock.sendFromComponent(path, options),
          );
        },
      }).run()),
    );
    if (storage.db) {
      // Every table, not only the installation store: a handler may copy the token anywhere.
      const plain = [];
      for (const [table, text] of await tableTexts(storage.db))
        if (text.includes(clock.authToken)) plain.push(table);
      check(
        "tokens.stored",
        plain,
        "The installation token is encrypted at rest in every table.",
        "The installation token is stored in plain text in",
      );
    }
    const identity = { workspaceId: clock.workspaceId, addonId: clock.addonId };
    // The SDK reads the database's catalogue and counts every row of every table that holds the
    // workspace's ID in any column, whatever the spec declares.
    const scan = () =>
      app.residualData(identity).then(
        (counts) => ({ counts }),
        (error) => ({ error }),
      );
    const tables = storage.db ? await addonTables(storage.db) : [];
    const before = await scan();
    const deleted = await clock.sendLifecycle("DELETED");
    const removed = [];
    if (!deleted.ok) removed.push(`DELETED (${deleted.status})`);
    if (await app.stores.installations.load(clock.workspaceId, clock.addonId))
      removed.push("stored installation");
    for (const { path } of pages)
      if ((await clock.sendComponent(path)).status === 200) removed.push(path);
    check(
      "lifecycle.deleted",
      removed,
      "Removal deletes the installation and closes its pages.",
      "Removal left these in place:",
    );
    const after = await scan();
    checks.push(cleanupCheck(before, after, tables));
  }

  const logs = capture();
  try {
    let refused;
    const { value, calls } = await traffic.during("INSTALLED", () =>
      openTwin({
        addon: tracedJobs(defineAddon, addon, traffic),
        emulate,
        emulator: { now },
        // The probe closes the store itself, after it has looked at the tables.
        ...(storage.db && { database: async () => ({ db: storage.db }) }),
        transport: (request, next) =>
          traffic.transport(
            request,
            traffic.counts("refusals") ? next : unlogged,
          ),
        env: {
          codec,
          onError: (error, context) =>
            errors.push({
              text: inspect({ error, context }, { depth: 8 }),
              summary: `${context.source}: ${error instanceof Error ? error.message : String(error)}`,
            }),
        },
      }).catch((error) => {
        [, refused] = refusedInstallation.exec(error.message) ?? [];
        if (!refused) throw error;
      }),
    );
    twin = value;
    // Without an installation the add-on answers nothing else.
    if (refused) {
      const missing = unmet(calls);
      installed([`INSTALLED (${refused}${missing && `: ${missing}`})`]);
    } else await runtimeChecks();
  } finally {
    logs.restore();
    await stranger.close();
    await twin?.close();
    await storage.close?.();
  }
  const slow = timings
    .filter(({ ms }) => ms > responseBudgetMs)
    .map(({ label, ms }) => `${label} (${Math.round(ms)} ms)`);
  check(
    "performance",
    [...new Set(slow)],
    `Every page, lifecycle and webhook request answered within the local budget of ${responseBudgetMs} ms.`,
    `These requests took longer than the local budget of ${responseBudgetMs} ms. Move slow work to a job:`,
  );
  const text = [...logs.lines, ...errors.map((report) => report.text)].join(
    "\n",
  );
  const secrets = twin
    ? operatorSecrets(addon.definition, twin.outside.variables)
    : [];
  const leaked =
    [emulator.authToken, secret, ...secrets].some((value) =>
      text.includes(value),
    ) || jwt.test(text);
  check(
    "logs.redacted",
    leaked ? ["log output"] : [],
    "Logs and error reports hold no tokens or keys.",
    "A token or key appears in",
  );
  // The exercise makes Clockify fail and sends wrong input, so the errors of those steps are no news.
  const unexpected = errors.filter((error) => !error.expected);
  checks.push(
    unexpected.length
      ? {
          id: "errors",
          status: "warn",
          message: `The add-on reported ${unexpected.length} errors. First: ${unexpected[0].summary.replace(jwt, "[token]")}`,
        }
      : {
          id: "errors",
          status: "pass",
          message: "The add-on reported no errors.",
        },
  );
  // The twin writes a line for each kind of request that the emulator refused the add-on.
  const refusals = logs.lines.filter((line) => line.includes("E_TWIN_REFUSAL"));
  await writeFile(output, JSON.stringify({ checks, refusals }));
}
