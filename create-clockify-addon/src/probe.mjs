import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { addonTables, cleanupCheck, tableTexts } from "./cleanup.mjs";
import { compileSpec } from "./compile.mjs";
import { createExercise } from "./exercise.mjs";
import { pagesOf } from "./first-pages.mjs";
import { acceptedForeign, refused } from "./foreign-requests.mjs";
import { memoryCodec, watchLinks } from "./link-pages.mjs";
import { giveOddNames, watchNames } from "./odd-names.mjs";
import { operatorSecrets } from "./outside.mjs";
import { cloneOf } from "./planted/clone.mjs";
import { otherWorkspace, secondWorkspace } from "./second-workspace.mjs";
import { stopSignals } from "./project-tools.mjs";
import { currencyOf, keepLocal, unmet, watchTraffic } from "./traffic.mjs";
import { addPeople, countedDatabase } from "./worker-load.mjs";

const parentOrigin = "https://app.clockify.me";
const minHstsSeconds = 31_536_000;
const keyBytes = 32;
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/;
/** What openTwin says when the add-on refuses its installation: the status, and why. */
const refusedInstallation = /^INSTALLED answered (\d+)\.(?: (.*))?$/s;
/** Longer than the second in which the kit counts the requests to Clockify, so that no request waits for an earlier one. */
const betweenRequestsMs = 2_000;
/**
 * A local budget for the add-on's own work on one request, with its pauses. Marketplace guidance asks for timely answers
 * without a number.
 */
export const responseBudgetMs = 2_000;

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
    const [
      { Miniflare, convertV4MiniflareOptions },
      { createD1Database },
      { localD1, localD1Options },
    ] = await Promise.all([
      load("miniflare"),
      load("@apet97/clockify-addon-sdk/stores/d1"),
      load("@apet97/clockify-addon-sdk/testing"),
    ]);
    const worker = new Miniflare(convertV4MiniflareOptions(localD1Options));
    return {
      db: createD1Database(localD1(worker)),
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

/** The same add-on with each run of a job in its own trace, so that no job counts the calls of another one. */
export function tracedJobs(redefineAddon, addon, traffic) {
  const jobs = Object.entries(addon.definition.jobs ?? {});
  if (!jobs.length) return addon;
  return redefineAddon(addon, {
    jobs: Object.fromEntries(
      jobs.map(([name, job]) => [
        name,
        {
          ...job,
          run: (ctx) => traffic.job(name, () => job.run(ctx), ctx.workspaceId),
        },
      ]),
    ),
  });
}

/**
 * Run the project's add-on in the emulator and record each runtime check. Load resolves packages from the project.
 * `again` does an earlier run once more, with one of the messages of its jobs refused.
 */
export async function main(load, output, again) {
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
    { ClockifySignatureParser },
    { emulateAddon },
    {
      exampleDeliveries,
      fillWorkspace,
      formatRefusal,
      limitedSettings,
      openTwin,
      refusalLog,
      watchMessages,
    },
    { LINK_HEADER, redefineAddon },
    { findOperation },
    { behavior },
    { addon },
    fixtures,
  ] = await Promise.all([
    load("@apet97/clockify-addon-sdk"),
    load("@apet97/clockify115-testkit/addon"),
    load("@apet97/clockify-addon-sdk/testing"),
    load("@apet97/clockify-addon-sdk/define"),
    load("@apet97/clockify115-sdk/operations"),
    load("@apet97/clockify115-sdk/behavior"),
    import(file("src/generated/addon.ts")),
    import(file("src/generated/fixtures.ts")),
  ]);
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(keyBytes)),
  ).toString("base64");
  const links = watchLinks(
    storage.db
      ? (await import(file("src/generated/codec.ts"))).tokenCodec(secret)
      : await memoryCodec(load),
  );
  /** What the checks type into each field for a secret. */
  const typed = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const errors = [];
  const timings = [];
  // The twin's clock starts at this machine's time, so a handler that reads the machine's clock finds its records too.
  const now = again?.now ?? new Date().toISOString();
  const jobs = watchMessages(addon, undefined, again?.first);
  /** The refusals that say something about the add-on, and not about a value or a failure that a check made up. */
  const refusals = refusalLog();
  const quiet = () => !traffic.counts("refusals");
  let emulator;
  let limited;
  let twin;
  const isPaged = (operation) =>
    Boolean(findOperation(operation) && pagesOf(behavior, operation));
  const { pathname: basePath } = new URL(manifest.baseUrl);
  const names = watchNames();
  /** The pages that showed a secret which a person typed. */
  const secretPages = new Set();
  /** Let the checks look at each answer of the add-on. `other` tells that the second workspace got it. */
  const shown = (handler, other) => async (request) => {
    const response = await handler(request);
    const { pathname } = new URL(request.url);
    const path = basePath === "/" ? pathname : pathname.slice(basePath.length);
    const answer = {
      at: `${request.method} ${path}`,
      html: response.headers.get("content-type")?.startsWith("text/html"),
      text: await cloneOf(response).text(),
    };
    names.answer(answer);
    if (request.method === "GET" && answer.text.includes(typed))
      secretPages.add(answer.at);
    second.answer(answer, other);
    return response;
  };
  /** The emulator with records for everything that the add-on uses. */
  const filled = (clock) => {
    fillWorkspace(
      clock,
      [...plan.slots, ...plan.kept].flatMap(({ uses = [] }) => uses),
    );
    return clock;
  };
  const second = secondWorkspace({
    Parser: ClockifySignatureParser,
    addonKey: manifest.key,
    isPaged,
    first: () => emulator,
    open: () =>
      filled(
        emulateAddon({
          manifest,
          role: "owner",
          decisions: "model",
          now: new Date(emulator.now()).toISOString(),
          ...otherWorkspace,
          handler: shown((request) => twin.app.fetchHandler(request), true),
        }),
      ),
  });
  // A body that the emulator cannot send, such as broken JSON, replaces the one of the request to its path.
  let raw;
  const emulate = ({ handler, ...options }) => {
    emulator = filled(
      emulateAddon({
        ...options,
        manifest,
        handler: shown((request) => {
          const { url, method, headers } = request;
          if (!raw || !new URL(url).pathname.endsWith(raw.path))
            return handler(request);
          const { body } = raw;
          raw = undefined;
          return handler(new Request(url, { method, headers, body }));
        }),
      }),
    );
    giveOddNames(emulator.state);
    limited = limitedSettings(emulator, manifest.settings);
    return timedEmulator(emulator, timed);
  };
  const traffic = watchTraffic(
    () => emulator.requests,
    isPaged,
    () => currencyOf(emulator),
  );
  const counted =
    target.store === "d1"
      ? countedDatabase(storage.db, traffic.query)
      : undefined;
  /**
   * Time a request: how long this machine works on it, without the emulator's part, and the add-on's pauses, which pass
   * on the twin's clock. A pause also stands for the rate limit of Clockify.
   */
  const timed = async (label, request) => {
    await twin?.advance(betweenRequestsMs);
    const clock = () => twin?.now() ?? emulator.now();
    const paused = clock();
    const started = traffic.workMs();
    try {
      return (await traffic.during(label, request)).value;
    } finally {
      const worked = traffic.workMs() - started;
      if (traffic.counts("time"))
        timings.push({ label, ms: worked + clock() - paused });
    }
  };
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
    const reported = errors.length;
    const accepted = await acceptedForeign({
      emulateAddon,
      clock,
      manifest,
      now,
      handler: (request) => app.fetchHandler(request),
      pages,
      routes: fixtures.routes,
      webhookExamples: fixtures.webhookExamples,
    });
    // The kit reports a signed webhook of another workspace, and only this check sends one.
    for (const error of errors.slice(reported)) error.expected = true;
    check(
      "auth.foreign",
      accepted,
      "Requests signed by another key, for another add-on or with another workspace are refused.",
      "The add-on accepts requests that are not for it:",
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
        access.push(
          `${path} (${member.status}${accessLevel === "ADMINS" ? "" : ". It is for everyone: answer 200, and say in the page who can use it"})`,
        );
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
        typed,
        secretPages,
        directory,
        fixtures,
        exampleDeliveries,
        viewers: spec.decisions?.["people.viewers"]?.choice,
        sends: Object.values(spec.outside ?? {}).some(({ sends }) => sends),
        isWrite: (operation) => findOperation(operation)?.effect !== "read",
        links: {
          made: links.made,
          header: LINK_HEADER,
          origin: new URL(manifest.baseUrl).origin,
        },
        second,
        ...(typeof manifest.settings === "object" &&
          spec.lifecycle?.settingsUpdated && { limited }),
        limits: limited,
        addPeople: () => addPeople(emulator),
        worker: counted,
        sendStranger: (path, init) =>
          timed(`${init.method} ${path.split("?")[0]}`, () =>
            shown((request) => app.fetchHandler(request))(
              new Request(manifest.baseUrl + path, init),
            ),
          ),
        sendRoute: (path, { raw: body, ...options }) => {
          const [route] = path.split("?");
          if (body !== undefined) raw = { path: route, body };
          return timed(`${options.method} ${route}`, () =>
            clock.sendFromComponent(path, options),
          );
        },
      }).run()),
    );
    const { lost, compared } = twin.updates;
    checks.push({
      id: "updates.kept",
      status: lost.length ? "fail" : compared ? "pass" : "skip",
      message: lost.length
        ? `An update of the add-on reset fields that its body does not name. ${lost.join(" ")}`
        : compared
          ? "Each update of the add-on kept the fields that its body does not name."
          : "The add-on sent no update that replaces a record in this run.",
    });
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
    await second.remove(scan);
    const { calls: messages } = twin.outside;
    checks.push(names.check(messages), second.check(messages));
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
    checks.push(cleanupCheck({ before, after, tables }));
  }

  const logs = capture();
  /** Why the add-on refused its installation. */
  let why;
  try {
    let refused;
    const { value, calls } = await traffic.during("INSTALLED", () =>
      openTwin({
        addon: tracedJobs(redefineAddon, jobs.addon, traffic),
        emulate,
        emulator: { now },
        // The probe closes the store itself, after it has looked at the tables.
        ...(storage.db && {
          database: async () => ({ db: counted?.db ?? storage.db }),
        }),
        transport: (request, next) =>
          second.transport(request, () =>
            traffic.transport(request, refusals.watch(next, quiet)),
          ),
        env: {
          codec: links.codec,
          parser: second.parser,
          onError: (error, context) => {
            const place = errors.length;
            errors.push({
              text: inspect({ error, context }, { depth: 8 }),
              // This copy hides a text with a word such as "key". The emulator notes the text of the same error.
              get summary() {
                return twin ? twin.errors[place] : why;
              },
            });
          },
        },
      }).catch((error) => {
        [, refused, why] = refusedInstallation.exec(error.message) ?? [];
        if (!refused) throw error;
      }),
    );
    twin = value;
    // Without an installation the add-on answers nothing else.
    if (refused) {
      const missing = unmet(calls);
      installed([`INSTALLED (${refused}${missing && `: ${missing}`})`]);
    } else {
      jobs.attach(twin.outside);
      await runtimeChecks();
    }
  } finally {
    logs.restore();
    await second.close();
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
    [emulator.authToken, secret, typed, ...secrets].some((value) =>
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
          message: `The add-on reported ${unexpected.length} errors. First: ${unexpected[0].summary}`,
        }
      : {
          id: "errors",
          status: "pass",
          message: "The add-on reported no errors.",
        },
  );
  const messages = {
    now,
    senders: jobs.senders(),
    // A run beside it that sent the rest shows nothing about the job.
    over: jobs.over && !jobs.unclear,
    undone: jobs.leftUndone(),
  };
  await writeFile(
    output,
    JSON.stringify({
      checks,
      refusals: refusals.refusals.map(formatRefusal),
      inferred: refusals.inferred,
      messages,
    }),
  );
}
