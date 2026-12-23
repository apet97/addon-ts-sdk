import { readFileSync } from "node:fs";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import {
  AddonDefinitionError,
  DEFAULT_LINK_EXPIRY_SECONDS,
  FEED_KEY_PARAMETER,
  LINK_HEADER,
  MAX_LINK_EXPIRY_SECONDS,
  action,
  component,
  defineAddon,
  job,
  httpResponse,
  json,
  linkPage,
  view,
  webhook,
  type CompiledAddon,
  type LinkContext,
  type RuntimeEnv,
} from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin } from "../src/testing";

const base = { key: "client-review", name: "Client review", baseUrl: "https://review.example" };
const parentOrigin = "https://app.clockify.me";
const start = Date.parse("2026-12-16T12:00:00Z");

async function codec() {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  return createClockifyAesGcmTokenCodec(key);
}

function reviewAddon(store: "sqlite" | "memory" = "sqlite") {
  const seen: Array<Pick<LinkContext, "subject" | "workspaceId" | "addonId" | "expiresAt">> = [];
  const decisions: unknown[] = [];
  const addon = defineAddon({
    ...base,
    store,
    links: {
      review: linkPage({
        title: "Review hours",
        scriptPath: "/assets/page.js",
        uses: ["workspaces.get"],
        async handler(ctx) {
          const { subject, workspaceId, addonId, expiresAt } = ctx;
          seen.push({ subject, workspaceId, addonId, expiresAt });
          const workspace = await ctx.clockify.workspaces.get();
          return `Hours for ${subject} in ${workspace.id}`;
        },
        parseBody(input: unknown) {
          if (input === null || typeof input !== "object" || !("decision" in input))
            throw new Error("Missing decision.");
          const { decision } = input;
          if (decision !== "approve" && decision !== "reject") throw new Error("Bad decision.");
          return { decision };
        },
        submit(ctx) {
          decisions.push([ctx.subject, ctx.body.decision]);
          return { recorded: ctx.body.decision };
        },
      }),
      other: linkPage({ handler: () => "other" }),
    },
    components: {
      share: component.sidebar({
        async handler(ctx) {
          return ctx.links.url("review", { subject: "request-1" });
        },
      }),
      remind: component.widget({
        async handler(ctx) {
          const run = await ctx.jobs.start("remind");
          if (run.status !== "started") return run.reason;
          const done = await run.completion;
          return done.status === "succeeded" ? String(done.result) : done.status;
        },
      }),
    },
    ...(store === "sqlite" && {
      jobs: { remind: job({ run: (ctx) => ctx.links.url("review", { subject: "request-2" }) }) },
    }),
  });
  return { addon, seen, decisions };
}

async function installed(addon: CompiledAddon, options: RuntimeEnv = {}) {
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({ manifest, handler: (request) => app.fetchHandler(request) });
  const db = createSqliteDatabase(":memory:");
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    fetch: emulator.fetch,
    db,
    codec: await codec(),
    ...options,
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
    await db.close();
  });
  expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
  const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
  const credential = (url: string) => {
    const { hash, origin, pathname } = new URL(url);
    expect(origin + pathname).toMatch(/^https:\/\/review\.example\/links\/(review|other)$/);
    expect(hash.startsWith("#link=")).toBe(true);
    return decodeURIComponent(hash.slice("#link=".length));
  };
  const request = (path: string, init: RequestInit = {}) =>
    app.fetchHandler(new Request(base.baseUrl + path, init));
  const open = (token: string, path = "/links/review") =>
    request(path, { headers: { [LINK_HEADER]: token } });
  const post = (token: string, body: unknown, headers: Record<string, string> = {}) =>
    request("/links/review", {
      method: "POST",
      headers: {
        [LINK_HEADER]: token,
        "content-type": "application/json",
        origin: base.baseUrl,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  return { app, emulator, ids, credential, request, open, post };
}

/** The add-on in the twin of the kit, as a generated project tests it. */
async function twinOf(addon: CompiledAddon) {
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    env: { codec: await codec() },
    database: async () => {
      const db = createSqliteDatabase(":memory:");
      return { db, close: () => db.close() };
    },
  });
  onTestFinished(() => twin.close());
  return { twin, links: twin.app.links(twin.clock) };
}

describe("signed links", () => {
  it("opens in a test as a person opens it, and sends the form of the page", async () => {
    const { addon, decisions } = reviewAddon();
    const { twin, links } = await twinOf(addon);
    const link = await links.url("review", { subject: "client-42", expiresIn: 60 });
    expect(await twin.open(link)).toEqual({
      status: 200,
      body: `Hours for client-42 in ${twin.clock.workspaceId}`,
    });
    expect(await twin.open(link, { decision: "approve" })).toEqual({
      status: 200,
      body: { recorded: "approve" },
    });
    expect(decisions).toEqual([["client-42", "approve"]]);
    expect((await twin.open(link.slice(0, -4))).status).toBe(401);
    await twin.advance(61_000);
    expect((await twin.open(link)).status).toBe(401);
    await expect(twin.open("https://other.example/links/review#link=x")).rejects.toThrow(
      "This link leads to https://other.example, and the add-on is at https://review.example.",
    );
  });

  it("opens a feed in a test", async () => {
    const hours = linkPage({ feed: true, handler: (ctx) => json({ of: ctx.subject }) });
    const { twin, links } = await twinOf(
      defineAddon({ ...base, store: "sqlite", links: { hours } }),
    );
    expect(await twin.open(await links.url("hours", { subject: "client-42" }))).toEqual({
      status: 200,
      body: { of: "client-42" },
    });
  });

  it("serves a static page without a credential and the content only with a valid one", async () => {
    const { addon, seen } = reviewAddon();
    const { emulator, ids, credential, request, open } = await installed(addon);
    const shared = await emulator.sendComponent("/components/share");
    expect(shared.status).toBe(200);
    const url = await shared.text();
    const token = credential(url);
    const shell = await request("/links/review");
    expect(shell.status).toBe(200);
    const page = await shell.text();
    expect(page).toContain("<title>Review hours</title>");
    expect(page).toContain('<script type="module" src="/assets/page.js"></script>');
    expect(page).not.toContain("request-1");
    expect(shell.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(shell.headers.get("referrer-policy")).toBe("no-referrer");
    expect(seen).toEqual([]);
    const content = await open(token);
    expect(content.status).toBe(200);
    expect(await content.text()).toBe(`Hours for request-1 in ${ids.workspaceId}`);
    expect(content.headers.get("cache-control")).toBe("no-store");
    expect(content.headers.get("vary")).toBe(LINK_HEADER);
    expect(seen).toEqual([{ subject: "request-1", ...ids, expiresAt: expect.any(Number) }]);
    expect(seen[0]!.expiresAt - Date.now()).toBeGreaterThan(
      (DEFAULT_LINK_EXPIRY_SECONDS - 60) * 1000,
    );
  });

  it("refuses a changed, foreign, repeated or oversized credential with one status", async () => {
    const { addon, seen } = reviewAddon();
    const { app, ids, credential, request, open } = await installed(addon);
    const token = credential(await app.links(ids).url("review", { subject: "request-1" }));
    const other = credential(await app.links(ids).url("other", { subject: "request-1" }));
    const middle = token.lastIndexOf(":") + 8;
    const flipped =
      token.slice(0, middle) + (token[middle] === "A" ? "B" : "A") + token.slice(middle + 1);
    for (const candidate of [flipped, other, "x".repeat(5000), "not a credential"])
      expect((await open(candidate)).status).toBe(401);
    expect((await open(token, "/links/other")).status).toBe(401);
    expect((await open(other, "/links/other")).status).toBe(200);
    const repeated = await request("/links/review", {
      headers: [
        [LINK_HEADER, token],
        [LINK_HEADER, token],
      ],
    });
    expect(repeated.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it("stops a link at its expiry, after deactivation and after reinstallation", async () => {
    const { addon } = reviewAddon();
    let clock = start;
    const { app, emulator, ids, credential, open } = await installed(addon, {
      now: () => clock,
    });
    const links = app.links(ids);
    const token = credential(await links.url("review", { subject: "request-1", expiresIn: 3600 }));
    clock += 3_599_000;
    expect((await open(token)).status).toBe(200);
    clock += 1000;
    expect((await open(token)).status).toBe(401);
    clock = start + 10 * 86_400_000;
    const late = credential(
      await links.url("review", { subject: "request-1", expiresIn: MAX_LINK_EXPIRY_SECONDS }),
    );
    clock = start;
    expect((await open(late)).status).toBe(401);
    const fresh = credential(await links.url("review", { subject: "request-1" }));
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" })).status).toBe(
      204,
    );
    expect((await open(fresh)).status).toBe(401);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(204);
    expect((await open(fresh)).status).toBe(200);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect((await open(fresh)).status).toBe(401);
    await expect(links.url("review", { subject: "request-1" })).rejects.toThrow(
      "The installation is no longer available.",
    );
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect((await open(fresh)).status).toBe(401);
    // A reinstall gets a new addonId, as on Clockify.
    expect(emulator.addonId).not.toBe(ids.addonId);
    const renewed = credential(
      await app
        .links({ ...ids, addonId: emulator.addonId })
        .url("review", { subject: "request-1" }),
    );
    expect((await open(renewed)).status).toBe(200);
  });

  it("stops the links of one subject when somebody revokes them, and opens the ones made later", async () => {
    const { addon } = reviewAddon();
    // The clock stands still: a link made at the time of the revocation is a new one.
    const { app, emulator, ids, credential, open, post } = await installed(addon, {
      now: () => start,
    });
    const links = app.links(ids);
    const make = async (subject: string, id = "review") =>
      credential(await links.url(id, { subject, expiresIn: MAX_LINK_EXPIRY_SECONDS }));
    const old = [await make("client-1"), await make("client-1")];
    const others = [await make("client-2"), await make("client-1", "other")];
    for (const token of old) expect((await open(token)).status).toBe(200);
    for (let round = 0; round < 2; round++) {
      expect(await links.revoke("review", { subject: "client-1" })).toBe(true);
      for (const token of old) {
        expect((await open(token)).status).toBe(401);
        expect((await post(token, { decision: "approve" })).status).toBe(401);
      }
      expect((await open(others[0]!)).status).toBe(200);
      expect((await open(others[1]!, "/links/other")).status).toBe(200);
      const next = await make("client-1");
      expect((await open(next)).status).toBe(200);
      old.push(next);
    }
    await expect(links.revoke("absent", { subject: "client-1" })).rejects.toThrow(
      "Unknown link absent.",
    );
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect(await app.residualData(ids)).toEqual({});
  });

  it("makes a page link for a quarter of a year", async () => {
    const { addon } = reviewAddon();
    let clock = start;
    const { app, ids, credential, open } = await installed(addon, { now: () => clock });
    const token = credential(
      await app.links(ids).url("review", { subject: "client-1", expiresIn: 60 * 86_400 }),
    );
    clock += 60 * 86_400_000 - 1;
    expect((await open(token)).status).toBe(200);
    clock += 1;
    expect((await open(token)).status).toBe(401);
  });

  it("reads the clock at each check, so fake timers expire a link without a now option", async () => {
    const { addon } = reviewAddon();
    const { app, ids, credential, open } = await installed(addon);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const token = credential(
      await app.links(ids).url("review", { subject: "request-1", expiresIn: 60 }),
    );
    expect((await open(token)).status).toBe(200);
    vi.setSystemTime(Date.now() + 60_000);
    expect((await open(token)).status).toBe(401);
  });

  it("accepts a validated same-origin submission and refuses others", async () => {
    const { addon, decisions } = reviewAddon();
    const { app, ids, credential, post } = await installed(addon);
    const token = credential(await app.links(ids).url("review", { subject: "request-1" }));
    const accepted = await post(token, { decision: "approve" });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ recorded: "approve" });
    expect((await post(token, { decision: "maybe" })).status).toBe(400);
    expect(
      (await post(token, { decision: "reject" }, { origin: "https://evil.example" })).status,
    ).toBe(403);
    expect(
      (await post(token, { decision: "reject" }, { origin: "", "sec-fetch-site": "cross-site" }))
        .status,
    ).toBe(403);
    expect((await post("changed", { decision: "reject" })).status).toBe(401);
    expect(decisions).toEqual([["request-1", "approve"]]);
  });

  it("mints links in jobs and checks the subject, the expiry and the link name", async () => {
    const { addon } = reviewAddon();
    const { app, emulator, ids, credential, open } = await installed(addon);
    const reminded = await emulator.sendComponent("/components/remind");
    expect(reminded.status).toBe(200);
    expect(await (await open(credential(await reminded.text()))).text()).toMatch(
      /^Hours for request-2 /,
    );
    const links = app.links(ids);
    for (const expiresIn of [59, MAX_LINK_EXPIRY_SECONDS + 1, 60.5])
      await expect(links.url("review", { subject: "request-1", expiresIn })).rejects.toThrow(
        RangeError,
      );
    for (const subject of ["", "x".repeat(257)])
      await expect(links.url("review", { subject })).rejects.toThrow(TypeError);
    await expect(links.url("absent", { subject: "request-1" })).rejects.toThrow(
      AddonDefinitionError,
    );
    const token = credential(await links.url("review", { subject: "x".repeat(256) }));
    expect((await open(token)).status).toBe(200);
  });

  it("uses a process key for memory storage and needs the codec for SQL storage", async () => {
    const memory = reviewAddon("memory").addon;
    const { manifest } = await memory.compile();
    const emulator = emulateAddon({ manifest, handler: (request) => app.fetchHandler(request) });
    onTestFinished(() => emulator.close());
    const app = await memory.instantiate({
      parentOrigin,
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
    });
    onTestFinished(() => app.shutdown());
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const url = await app.links(emulator).url("review", { subject: "request-1" });
    const token = decodeURIComponent(new URL(url).hash.slice("#link=".length));
    const content = await app.fetchHandler(
      new Request(base.baseUrl + "/links/review", { headers: { [LINK_HEADER]: token } }),
    );
    expect(content.status).toBe(200);
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    await expect(reviewAddon().addon.instantiate({ parentOrigin, db })).rejects.toThrow(
      "Signed links need the token codec of the SQL store.",
    );
  });

  it("validates link declarations and their routes", () => {
    const compile =
      (links: object, extra: object = {}) =>
      () =>
        defineAddon({ ...base, store: "memory", links: links as never, ...extra }).compile({
          operations: [],
        });
    expect(compile({ review: {} })).toThrow("Missing handler for link review.");
    expect(compile({ review: { handler: () => "", submit: "no" } })).toThrow(
      "Supply a submit function for link review.",
    );
    expect(compile({ review: { handler: () => "", parseBody: () => ({}) } })).toThrow(
      "Link review declares parseBody without submit.",
    );
    expect(
      compile(
        { review: { handler: () => "", path: "/components/share" } },
        { components: { share: { type: "sidebar", handler: () => "" } } },
      ),
    ).toThrow("Duplicate route GET /components/share.");
    expect(compile({ review: { handler: () => "", path: "/links/review/" } })).toThrow(
      "Invalid route path /links/review/.",
    );
  });
});

describe("feed links", () => {
  function feedAddon() {
    const served: string[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      links: {
        hours: linkPage({
          feed: true,
          uses: ["workspaces.get"],
          async handler(ctx) {
            served.push(ctx.subject);
            const workspace = await ctx.clockify.workspaces.get();
            return httpResponse({
              status: 200,
              headers: { "content-type": "text/csv; charset=utf-8" },
              body: `workspace,subject\r\n${workspace.id},${ctx.subject}\r\n`,
            });
          },
        }),
        review: linkPage({ handler: () => "page" }),
      },
    });
    return { addon, served };
  }
  const feedKey = (url: string) => {
    const { origin, pathname, searchParams, hash } = new URL(url);
    expect(origin + pathname).toBe("https://review.example/links/hours");
    expect(hash).toBe("");
    return searchParams.get(FEED_KEY_PARAMETER)!;
  };

  it("serves the handler's response to the current key, by query or bearer header, until revoked", async () => {
    const { addon, served } = feedAddon();
    const { app, ids, request } = await installed(addon);
    const links = app.links(ids);
    const url = await links.url("hours", { subject: "feed-1" });
    const key = feedKey(url);
    const pulled = await request(new URL(url).pathname + new URL(url).search);
    expect(pulled.status).toBe(200);
    expect(pulled.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(pulled.headers.get("cache-control")).toBe("no-store");
    expect(await pulled.text()).toBe(`workspace,subject\r\n${ids.workspaceId},feed-1\r\n`);
    const bearer = await request("/links/hours", { headers: { authorization: `Bearer ${key}` } });
    expect(bearer.status).toBe(200);
    expect((await request("/links/hours")).status).toBe(401);
    expect(
      (await request(`/links/hours?key=${encodeURIComponent(key)}&key=${encodeURIComponent(key)}`))
        .status,
    ).toBe(401);
    const rotated = feedKey(await links.url("hours", { subject: "feed-1" }));
    expect((await request(`/links/hours?key=${encodeURIComponent(key)}`)).status).toBe(401);
    expect((await request(`/links/hours?key=${encodeURIComponent(rotated)}`)).status).toBe(200);
    expect(await links.revoke("hours", { subject: "feed-1" })).toBe(true);
    expect(await links.revoke("hours", { subject: "feed-1" })).toBe(false);
    expect((await request(`/links/hours?key=${encodeURIComponent(rotated)}`)).status).toBe(401);
    expect(served).toEqual(["feed-1", "feed-1", "feed-1"]);
  });

  it("works past the page-link expiry, stops at uninstall and keeps page and feed credentials apart", async () => {
    const { addon } = feedAddon();
    let clock = start;
    const { app, emulator, ids, request, open, credential } = await installed(addon, {
      now: () => clock,
    });
    const links = app.links(ids);
    const key = feedKey(await links.url("hours", { subject: "feed-1" }));
    clock += 2 * MAX_LINK_EXPIRY_SECONDS * 1000;
    expect((await request(`/links/hours?key=${encodeURIComponent(key)}`)).status).toBe(200);
    expect((await open(key, "/links/review")).status).toBe(401);
    const page = credential(await links.url("review", { subject: "feed-1" }));
    expect((await request(`/links/hours?key=${encodeURIComponent(page)}`)).status).toBe(401);
    await expect(links.url("hours", { subject: "feed-1", expiresIn: 3600 })).rejects.toThrow(
      "omit expiresIn",
    );
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect(await app.residualData(ids)).toEqual({});
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    expect((await request(`/links/hours?key=${encodeURIComponent(key)}`)).status).toBe(401);
  });

  it("refuses a feed key minted by a handler that outlives an uninstall and a reinstall (TLA-TS-01 V2)", async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const onError = vi.fn();
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      links: { hours: linkPage({ feed: true, handler: () => "rows" }) },
      actions: (action) => ({
        mint: action({
          async handler(ctx) {
            started.resolve();
            await gate.promise;
            return json({ url: await ctx.links.url("hours", { subject: "feed-1" }) });
          },
        }),
      }),
    });
    const { emulator } = await installed(addon, { onError });
    const minting = emulator.sendFromComponent("/actions/mint", { method: "POST", body: {} });
    await started.promise;
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    gate.resolve();
    expect((await minting).status).toBe(401);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/its write was refused/) }),
      expect.objectContaining({ source: "storage" }),
    );
  });

  it("takes a call of another system with the current key, and no call without it", async () => {
    const received: unknown[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      links: {
        deals: linkPage({
          feed: true,
          handler: () => json({ ok: true }),
          submit(ctx) {
            const { rawBody, headers } = ctx.request;
            received.push({
              subject: ctx.subject,
              body: ctx.body,
              raw: new TextDecoder().decode(rawBody),
              signature: headers["x-signature"],
            });
            return { text: "Taken." };
          },
        }),
        review: linkPage({ handler: () => "page", submit: () => undefined }),
      },
    });
    const { app, ids, request, credential } = await installed(addon);
    const links = app.links(ids);
    const url = new URL(await links.url("deals", { subject: "crm" }));
    // No Origin and no Sec-Fetch-Site: another server sends neither.
    const send = (path: string, body: string, headers: Record<string, string> = {}) =>
      request(path, { method: "POST", body, headers });
    const taken = await send(url.pathname + url.search, '{"deal": 7}', {
      "content-type": "application/json",
      "x-signature": "abc",
    });
    expect(taken.status).toBe(200);
    expect(await taken.json()).toEqual({ text: "Taken." });
    expect(taken.headers.get("cache-control")).toBe("no-store");
    const typed = "command=%2Fclock&text=in";
    const bearer = { authorization: `Bearer ${url.searchParams.get(FEED_KEY_PARAMETER)}` };
    expect((await send("/links/deals", typed, bearer)).status).toBe(200);
    expect(received).toEqual([
      { subject: "crm", body: { deal: 7 }, raw: '{"deal": 7}', signature: "abc" },
      { subject: "crm", body: typed, raw: typed, signature: undefined },
    ]);
    expect((await send("/links/deals", "{}")).status).toBe(401);
    const page = credential(await links.url("review", { subject: "crm" }));
    expect((await send(`/links/deals?key=${encodeURIComponent(page)}`, "{}")).status).toBe(401);
    // The page keeps its own rule: only its own origin sends its form.
    expect((await send("/links/review", "{}", { [LINK_HEADER]: page })).status).toBe(403);
    await links.revoke("deals", { subject: "crm" });
    expect((await send(url.pathname + url.search, "{}")).status).toBe(401);
    expect(received).toHaveLength(2);
  });
});

describe("link pages", () => {
  it("are typed by their uses and parsed body", () => {
    linkPage({
      uses: ["workspaces.get"],
      handler: async (ctx) => json(await ctx.clockify.workspaces.get()),
      parseBody: (input: unknown) => ({ note: String(input) }),
      submit: (ctx) => ctx.body.note.toUpperCase(),
    });
    linkPage({
      handler(ctx) {
        // @ts-expect-error Declare the operation in uses.
        void ctx.clockify.workspaces;
        return ctx.subject;
      },
    });
    expect(vi.isMockFunction(linkPage)).toBe(false);
  });
});

it("calls Clockify with the token that the description of ctx.clockify names for each kind of handler", async () => {
  const uses = ["workspaces.get"] as const;
  let kind = "";
  let viewer: string | null = null;
  const tokens = new Map<string, Set<string>>();
  const call =
    (name: string) => async (ctx: { clockify: { workspaces: { get(): Promise<unknown> } } }) => {
      kind = name;
      await ctx.clockify.workspaces.get();
      return httpResponse({ status: 204 });
    };
  const addon = defineAddon({
    ...base,
    store: "sqlite",
    onStatusChanged: { uses, handler: call("lifecycle hook") },
    webhooks: [webhook({ events: "NEW_TAG", uses, handler: call("webhook") })],
    jobs: {
      sweep: job({
        uses,
        run: async (ctx) => {
          await call("job")(ctx);
        },
      }),
    },
    links: { review: linkPage({ title: "Review", uses, handler: call("link page") }) },
    components: {
      panel: component.sidebar({
        uses,
        handler: call("component"),
        actions: {
          save: action({ uses, handler: call("action") }),
          sweep: action({
            handler: async (ctx) => {
              const run = await ctx.jobs.start("sweep");
              if (run.status === "started") await run.completion;
              return { ok: true };
            },
          }),
        },
        views: { list: view({ uses, handler: call("view") }) },
      }),
    },
  });
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({
    manifest,
    handler: (request) => {
      viewer = new URL(request.url).searchParams.get("auth_token") ?? viewer;
      return app.fetchHandler(request);
    },
  });
  const db = createSqliteDatabase(":memory:");
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    db,
    codec: await codec(),
    fetch: (input, init) => {
      const token = new Request(input, init).headers.get("x-addon-token");
      const name = token === viewer ? "viewer's token" : "installation token";
      tokens.set(name, (tokens.get(name) ?? new Set()).add(kind));
      return emulator.fetch(input, init);
    },
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
    await db.close();
  });
  await emulator.sendLifecycle("INSTALLED");
  await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
  await emulator.sendComponent("/components/panel");
  const send = (path: string, method: string) =>
    app.fetchHandler(
      new Request(base.baseUrl + path, {
        method,
        headers: {
          origin: base.baseUrl,
          "content-type": "application/json",
          "X-Addon-Token": viewer ?? "",
        },
        ...(method === "POST" && { body: "{}" }),
      }),
    );
  expect((await send("/actions/save", "POST")).status).toBe(204);
  expect((await send("/views/list", "GET")).status).toBe(204);
  expect((await send("/actions/sweep", "POST")).status).toBe(200);
  await emulator.sendWebhook("NEW_TAG", { workspaceId: emulator.workspaceId, id: "1" });
  const url = await app
    .links({ workspaceId: emulator.workspaceId, addonId: emulator.addonId })
    .url("review", { subject: "request-1" });
  await app.fetchHandler(
    new Request(base.baseUrl + "/links/review", {
      headers: { [LINK_HEADER]: decodeURIComponent(new URL(url).hash.slice("#link=".length)) },
    }),
  );
  expect([...tokens.values()].flatMap((kinds) => [...kinds])).toHaveLength(7);
  const source = readFileSync(new URL("../src/define/handlers.ts", import.meta.url), "utf8");
  const [, description = ""] = /\/\*\* (The Clockify operations in .*) \*\//.exec(source) ?? [];
  for (const [token, kinds] of tokens) {
    const said = description.split(". ").find((sentence) => sentence.includes(token)) ?? "";
    const named = /^An? (.*?) call with /.exec(said)?.[1]?.split(/, | and /);
    expect(named?.map((name) => name.replace(/^an? /, "")).sort()).toEqual([...kinds].sort());
  }
});
