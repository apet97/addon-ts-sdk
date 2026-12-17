import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { capture, database, stopSignals } from "./probe.mjs";
import { uses } from "./ready.mjs";

const studioPath = "/__studio";
const servicePath =
  /^\/(?:api\/v1|report\/v1|pto|locations|screenshots)(?:\/|$)/;
const keyBytes = 32;
const keptLines = 200;
const keptEntries = 50;
const shownErrorLines = 6;
const periodAheadMs = 86_400_000;
const drainMs = 3_000;
const jobShutdownMs = 3_000;
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const secretField = /token|secret|password|authorization/i;
const sameSite = new Set([undefined, "same-origin", "none"]);
const roles = [
  "owner",
  "admin",
  "team_manager",
  "project_manager",
  "team_manager+project_manager",
  "member",
];
const plans = ["TRIAL", "FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"];
const themes = ["DEFAULT", "DARK"];
const pagePolicy =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";
const assets = {
  [studioPath]: ["studio.html", "text/html; charset=utf-8"],
  [studioPath + "/studio.js"]: ["studio.js", "text/javascript; charset=utf-8"],
};

function hide(value, secrets) {
  if (typeof value === "string")
    return secrets
      .reduce((text, secret) => text.replaceAll(secret, "[secret]"), value)
      .replace(jwt, "[token]");
  if (Array.isArray(value)) return value.map((item) => hide(item, secrets));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        secretField.test(key) ? "[redacted]" : hide(item, secrets),
      ]),
    );
  return value;
}

function toRequest(incoming, origin) {
  const { method } = incoming;
  return new Request(origin + incoming.url, {
    method,
    headers: Object.entries(incoming.headersDistinct).flatMap(
      ([name, values]) => values.map((value) => [name, value]),
    ),
    ...(method !== "GET" &&
      method !== "HEAD" && { body: Readable.toWeb(incoming), duplex: "half" }),
  });
}

async function respond(outgoing, response) {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
  else outgoing.end();
}

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Serve the Studio page, the add-on and the Clockify emulator on one loopback origin. Load resolves packages from the project. */
export async function main(load, port) {
  const directory = process.cwd();
  const file = (name) => pathToFileURL(join(directory, name)).href;
  const read = async (name) =>
    JSON.parse(await readFile(join(directory, name), "utf8"));
  const [{ clockifyAddon: target }, manifest, spec] = await Promise.all([
    read("package.json"),
    read("manifest.json"),
    read("addon.spec.json"),
  ]);
  const operations = [...new Set(uses(spec))].sort();
  const pages = [
    ...(manifest.components ?? []),
    ...(typeof manifest.settings === "string"
      ? [
          {
            type: "SETTINGS",
            label: "Settings",
            path: manifest.settings,
            accessLevel: "ADMINS",
          },
        ]
      : []),
  ];
  const boot = crypto.randomUUID();
  const activity = [];
  let readiness = { status: "pending" };
  let failure;
  let session;
  let queue = Promise.resolve();
  const opened = Promise.withResolvers();
  const serial = (task) => (queue = queue.then(task, task));
  const server = createServer((incoming, outgoing) =>
    handle(incoming)
      .catch((error) => reply({ message: describe(error) }, 500))
      .then((response) => respond(outgoing, response))
      .catch(() => outgoing.destroy()),
  );
  await new Promise((done, fail) =>
    server.once("error", fail).listen(Number(port), "127.0.0.1", done),
  );
  const origin = new URL("http://127.0.0.1:" + server.address().port).origin;
  const host = new URL(origin).host;
  const logs = capture(keptLines);

  function describe(error) {
    const text = hide(inspect(error), session ? [session.secret] : [])
      .replaceAll(pathToFileURL(directory).href, ".")
      .replaceAll(directory, ".");
    return text.split("\n").slice(0, shownErrorLines).join("\n");
  }

  function note(label, status) {
    activity.push({
      at: new Date().toISOString(),
      label,
      status: String(status),
    });
    activity.splice(0, activity.length - keptEntries);
    return { label, status: String(status) };
  }

  async function open({ role, plan }) {
    const [{ emulateAddon }, { canPerform }, { addon }, fixtures] =
      await Promise.all([
        load("@apet97/clockify115-testkit/addon"),
        load("@apet97/clockify115-sdk/capabilities"),
        import(file("src/generated/addon.ts")),
        import(file("src/generated/fixtures.ts")),
      ]);
    const storage = await database(target.store, load);
    if (storage.skip)
      throw new Error(storage.skip.replace("the runtime checks", "the Studio"));
    const secret = Buffer.from(
      crypto.getRandomValues(new Uint8Array(keyBytes)),
    ).toString("base64");
    let app;
    let claim;
    let emulator;
    async function close() {
      try {
        await app?.shutdown();
      } finally {
        try {
          await emulator?.close();
        } finally {
          await storage.close?.();
        }
      }
    }
    try {
      emulator = emulateAddon({
        manifest: { ...manifest, baseUrl: origin },
        serviceOrigin: origin,
        role,
        plan,
        handler: (request) =>
          claim && new URL(request.url).searchParams.has("auth_token")
            ? claim(request)
            : app.fetchHandler(request),
      });
      app = await addon.instantiate({
        parentOrigin: origin,
        developer: true,
        localEmulatorOrigin: origin,
        publicOrigin: origin,
        publicKey: emulator.publicKeyPem,
        fetch: emulator.fetch,
        db: storage.db,
        codec:
          storage.db &&
          (await import(file("src/generated/codec.ts"))).tokenCodec(secret),
        jobOptions: { shutdownWaitMs: jobShutdownMs },
      });
    } catch (error) {
      await close();
      throw error;
    }
    const caller = role.includes("+") ? { roles: role.split("+") } : { role };
    const capabilities = operations.map((operation) => {
      const { status, evidence, reason, requiredPlan } = canPerform(operation, {
        ...caller,
        plan,
        tokenType: "apiKey",
        settings: emulator.settings,
      });
      return {
        operation,
        status,
        evidence,
        reason: requiredPlan ? `needs ${requiredPlan}` : (reason ?? ""),
      };
    });
    return {
      role,
      plan,
      capabilities,
      secret,
      emulator,
      app,
      fixtures,
      identity: [emulator.workspaceId, emulator.addonId],
      async signed(path, options) {
        let url;
        claim = (request) => {
          url = request.url;
          return new Response(null, { status: 204 });
        };
        try {
          await emulator.sendComponent(path, options);
        } finally {
          claim = undefined;
        }
        if (!url) throw new Error(`The emulator did not open ${path}.`);
        return url;
      },
      close,
    };
  }

  async function start(options) {
    try {
      session = await open(options);
      failure = undefined;
      const installed = await session.emulator.sendLifecycle("INSTALLED");
      note("INSTALLED", installed.status);
    } catch (error) {
      failure = describe(error);
    }
  }

  async function state() {
    const { emulator, app, identity, fixtures } = session ?? {};
    const secrets = session ? [session.secret, emulator.authToken] : [];
    return {
      boot,
      origin,
      name: manifest.name,
      key: manifest.key,
      runtime: target.runtime,
      store: target.store,
      failure,
      roles,
      plans,
      themes,
      session: session && { role: session.role, plan: session.plan },
      capabilities: session?.capabilities ?? [],
      pages,
      settings:
        typeof manifest.settings === "object" ? manifest.settings : undefined,
      webhooks: fixtures?.webhookExamples ?? [],
      schedules: app?.schedules ?? [],
      users: emulator?.state.users.map(({ id, name }) => ({ id, name })) ?? [],
      installation: hide(
        await app?.stores.installations.load(...identity),
        secrets,
      ),
      savedSettings: hide(
        await app?.stores.settings.load(...identity),
        secrets,
      ),
      requests: (emulator?.requests ?? [])
        .slice(-keptEntries)
        .map(({ method, path, status, kind }) => ({
          method,
          path,
          status,
          kind,
        })),
      activity,
      logs: hide(logs.lines, secrets),
      readiness,
    };
  }

  async function act(input) {
    if (input?.kind === "verify") {
      readiness = { status: "pending" };
      process.send?.({ type: "verify" });
      return note("Readiness checks", "started");
    }
    if (input?.kind === "session") {
      if (!roles.includes(input.role) || !plans.includes(input.plan))
        return reply({ message: "Choose a listed role and plan." }, 400);
      const previous = session;
      session = undefined;
      await previous?.close();
      await start({ role: input.role, plan: input.plan });
      return note(
        `Session: ${input.role} on ${input.plan}`,
        failure ? "failed" : "ready",
      );
    }
    if (!session)
      return reply({ message: failure ?? "The add-on is not running." }, 409);
    const { emulator, app } = session;
    switch (input?.kind) {
      case "lifecycle": {
        if (input.type !== "INSTALLED" && input.type !== "DELETED")
          return reply({ message: "Send INSTALLED or DELETED." }, 400);
        return note(
          input.type,
          (await emulator.sendLifecycle(input.type)).status,
        );
      }
      case "status": {
        if (input.status !== "ACTIVE" && input.status !== "INACTIVE")
          return reply({ message: "Send ACTIVE or INACTIVE." }, 400);
        const sent = await emulator.sendLifecycle("STATUS_CHANGED", {
          status: input.status,
        });
        return note(`STATUS_CHANGED ${input.status}`, sent.status);
      }
      case "settings": {
        const valid =
          Array.isArray(input.settings) &&
          input.settings.every(
            (item) =>
              typeof item?.id === "string" && typeof item.name === "string",
          );
        if (!valid)
          return reply(
            { message: "Send settings as id, name and value." },
            400,
          );
        const sent = await emulator.sendLifecycle("SETTINGS_UPDATED", {
          settings: input.settings,
        });
        return note("SETTINGS_UPDATED", sent.status);
      }
      case "webhook": {
        const hook = manifest.webhooks?.find(
          ({ event, path }) => event === input.event && path === input.path,
        );
        if (
          !hook ||
          typeof input.payload !== "object" ||
          input.payload === null
        )
          return reply(
            {
              message: "Choose a manifest webhook and send an object payload.",
            },
            400,
          );
        const sent = await emulator.sendWebhook(
          hook.event,
          { ...input.payload, workspaceId: emulator.workspaceId },
          { path: hook.path, idempotencyKey: input.idempotencyKey },
        );
        return note(
          input.again ? `${hook.event} again` : hook.event,
          sent.status,
        );
      }
      case "schedules": {
        const outcomes = await app.runSchedules(
          input.ahead ? { now: Date.now() + periodAheadMs } : {},
        );
        for (const outcome of outcomes) {
          const label = `Job ${outcome.job}`;
          if (outcome.status !== "started") {
            note(label, `${outcome.status} (${outcome.reason})`);
            continue;
          }
          note(label, "started");
          outcome.completion.then(
            (result) => note(label, result.status),
            (error) => note(label, describe(error)),
          );
        }
        return outcomes.length
          ? { label: "Scheduled jobs", status: `${outcomes.length} checked` }
          : note("Scheduled jobs", "none started");
      }
      default:
        return reply({ message: "Unknown action." }, 400);
    }
  }

  async function handle(incoming) {
    if (incoming.headers.host !== host)
      return new Response(`Open the Studio at ${origin}${studioPath}.`, {
        status: 421,
      });
    if (!sameSite.has(incoming.headers["sec-fetch-site"]))
      return reply({ message: "Open the Studio from its own page." }, 403);
    await opened.promise;
    const url = new URL(incoming.url, origin);
    const asset = assets[url.pathname];
    if (asset && incoming.method === "GET")
      return new Response(
        await readFile(new URL("./" + asset[0], import.meta.url)),
        {
          headers: {
            "content-type": asset[1],
            "content-security-policy": pagePolicy,
            "cache-control": "no-store",
          },
        },
      );
    if (url.pathname === studioPath + "/state")
      return reply(await serial(state));
    if (url.pathname === studioPath + "/preview") {
      const page = pages.find(
        ({ path }) => path === url.searchParams.get("path"),
      );
      if (!page || !session)
        return reply({ message: failure ?? "No such page." }, 404);
      const theme = themes.find(
        (name) => name === url.searchParams.get("theme"),
      );
      return Response.redirect(
        await serial(() => session.signed(page.path, { theme })),
        302,
      );
    }
    if (url.pathname === studioPath + "/action") {
      if (
        incoming.method !== "POST" ||
        incoming.headers.origin !== origin ||
        !incoming.headers["content-type"]?.startsWith("application/json")
      )
        return reply(
          { message: "Send a JSON POST from the Studio page." },
          403,
        );
      const input = await toRequest(incoming, origin).json();
      const result = await serial(() => act(input));
      return result instanceof Response ? result : reply(result);
    }
    if (!session)
      return reply({ message: failure ?? "The add-on is not running." }, 503);
    const request = toRequest(incoming, origin);
    if (servicePath.test(url.pathname))
      return incoming.headers["x-addon-token"]
        ? session.emulator.fetch(request)
        : reply({ message: "Send the add-on token in X-Addon-Token." }, 403);
    const response = await session.app.fetchHandler(request);
    if (pages.some(({ path }) => path === url.pathname))
      note(`Page ${url.pathname}`, response.status);
    return response;
  }

  let stopping;
  const stop = () =>
    (stopping ??= (async () => {
      server.closeAllConnections();
      server.close();
      await Promise.race([Promise.allSettled([queue]), delay(drainMs)]);
      try {
        await session?.close();
      } finally {
        logs.restore();
        process.exit(0);
      }
    })());
  for (const signal of stopSignals) process.once(signal, stop);
  process.once("disconnect", stop);
  process.on("message", (message) => {
    if (message?.type === "readiness")
      readiness = { status: "done", ...message.report };
  });
  await serial(() => start({ role: roles[0], plan: plans[0] }));
  opened.resolve();
  process.send?.({
    type: "listening",
    origin,
    port: server.address().port,
    failure,
  });
}
