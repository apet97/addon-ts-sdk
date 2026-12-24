import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { defineAddon, HttpError, job, linkPage, listAll, type CompiledAddon } from "../src/define";
import { createClockifyAesGcmTokenCodec } from "../src";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { defineComponent } from "../src/ui/component";
import { pageStyle } from "../src/ui/blocks";

const baseUrl = "https://audit.example";
const parentOrigin = "https://app.clockify.me";

/** What Clockify answers a request that matches: a response, an error for a lost answer, or undefined for its own answer. */
type Fault = { method: string; answer: () => Response | undefined };

const own429 = (headers: HeadersInit = {}) =>
  Response.json({ code: 429, message: "Too many requests" }, { status: 429, headers });

type ListTags = () => PromiseLike<readonly object[]>;

function addonWith(
  wrap: (error: unknown) => unknown = (error) => error,
  tagsOf: (list: ListTags) => PromiseLike<unknown> = (list) => list(),
): CompiledAddon {
  const uses = ["tags.list", "tags.create"] as const;
  const read = async (ctx: { clockify: { tags: { list: ListTags } } }) => {
    try {
      return await tagsOf(ctx.clockify.tags.list);
    } catch (error) {
      throw wrap(error);
    }
  };
  const tooLong = async (ctx: {
    clockify: { tags: { create(tag: { name: string }): PromiseLike<object> } };
  }) => ctx.clockify.tags.create({ name: "x".repeat(101) });
  return defineAddon({
    key: "entry-audit",
    name: "Entry audit",
    baseUrl,
    store: "sqlite",
    assets: { "/assets/page.css": { type: "style", body: pageStyle } },
    components: (component) => ({
      summary: component.sidebar({
        label: "Tag summary",
        uses,
        async handler(ctx) {
          await read(ctx);
          return defineComponent({ title: "Tags" })(ctx);
        },
      }),
    }),
    views: (view) => ({ tags: view({ uses, handler: read }) }),
    actions: (action) => ({
      sync: action({ uses, handler: read }),
      create: action({
        uses,
        handler: async (ctx) => {
          await ctx.clockify.tags.create({ name: "One" });
          return { ok: true };
        },
      }),
      createThenRead: action({
        uses,
        handler: async (ctx) => {
          await ctx.clockify.tags.create({ name: "Two" });
          await read(ctx);
        },
      }),
      createTwo: action({
        uses,
        handler: async (ctx) => {
          await ctx.clockify.tags.create({ name: "Four" });
          await ctx.clockify.tags.create({ name: "Five" });
        },
      }),
      startThenRead: action({
        uses,
        handler: async (ctx) => {
          await ctx.jobs.start("bill");
          await read(ctx);
        },
      }),
      startThenTooLong: action({
        uses,
        handler: async (ctx) => {
          await ctx.jobs.start("bill");
          return tooLong(ctx);
        },
      }),
      refusedStartThenRead: action({
        uses,
        handler: async (ctx) => {
          const { status } = await ctx.jobs.start("bill", { kind: "unknown" });
          expect(status).toBe("refused");
          await read(ctx);
        },
      }),
      tooLong: action({ uses, handler: tooLong }),
      createThenTooLong: action({
        uses,
        handler: async (ctx) => {
          await ctx.clockify.tags.create({ name: "Three" });
          return tooLong(ctx);
        },
      }),
      undeclared: action({
        handler: (ctx) => (ctx.clockify as unknown as { tags: unknown }).tags as object,
      }),
      createThenBreak: action({
        uses,
        handler: async (ctx) => {
          await ctx.clockify.tags.create({ name: "Six" });
          throw new TypeError("own secret");
        },
      }),
      startThenBreak: action({
        handler: async (ctx) => {
          await ctx.jobs.start("bill");
          throw new TypeError("own secret");
        },
      }),
      broken: action({
        handler() {
          throw Object.assign(new Error("own failure"), { status: 503 });
        },
      }),
    }),
    jobs: { bill: job({ run: () => undefined }) },
    links: {
      startThenRead: linkPage({
        uses,
        handler: () => "ok",
        submit: async (ctx) => {
          await ctx.jobs.start("bill");
          await read(ctx);
        },
      }),
      feed: linkPage({ feed: true, uses, handler: async (ctx) => (await read(ctx)) as never }),
      page: linkPage({
        uses,
        handler: async (ctx) => {
          await read(ctx);
          return "ok";
        },
        submit: read,
      }),
      createThenBreak: linkPage({
        uses,
        handler: () => "ok",
        submit: async (ctx) => {
          await ctx.clockify.tags.create({ name: "Seven" });
          throw new TypeError("own secret");
        },
      }),
      longName: linkPage({ uses, handler: () => "ok", submit: tooLong }),
      gone: linkPage({
        handler() {
          throw new HttpError(410, "This page closed.");
        },
      }),
    },
  });
}

async function start(fault: Fault, addon = addonWith()) {
  const { manifest } = await addon.compile();
  const onError = vi.fn();
  let armed = false;
  const emulator = emulateAddon({
    manifest,
    role: "owner",
    handler: (request) => addon.fetchHandler(request),
  });
  const app = await addon.ready({
    db: createSqliteDatabase(":memory:"),
    codec: createClockifyAesGcmTokenCodec(
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]),
    ),
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    onError,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const answer = armed && request.method === fault.method ? fault.answer() : undefined;
      return answer ?? emulator.fetch(request);
    },
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
  });
  await emulator.sendLifecycle("INSTALLED");
  const links = app.links({ workspaceId: emulator.workspaceId, addonId: emulator.addonId });
  const feedUrl = await links.url("feed", { subject: "a" });
  const linkOf = async (id: string) => {
    const url = new URL(await links.url(id, { subject: "a" }));
    return (method: string) =>
      app.fetchHandler(
        new Request(baseUrl + url.pathname, {
          method,
          headers: {
            origin: baseUrl,
            "content-type": "application/json",
            "x-addon-link": decodeURIComponent(url.hash.slice("#link=".length)),
          },
          ...(method === "POST" && { body: "{}" }),
        }),
      );
  };
  const link = await linkOf("page");
  armed = true;
  const post = (path: string) => emulator.sendFromComponent(path, { method: "POST", body: {} });
  return {
    onError,
    post,
    linkOf,
    readers: {
      page: () => emulator.sendComponent(),
      view: () => emulator.sendFromComponent("/views/tags"),
      action: () => post("/actions/sync"),
      feed: () => app.fetchHandler(new Request(feedUrl)),
      link: () => link("GET"),
      submit: () => link("POST"),
    },
  };
}

/** The text that a person sees: the paragraph of a page, else the JSON error. */
async function told(response: Response) {
  const body = await response.text();
  return response.headers.get("content-type")?.startsWith("text/html")
    ? /<p>(.*)<\/p>/.exec(body)?.[1]
    : (JSON.parse(body) as { error: string }).error;
}

const LIMITED = "Clockify received too many requests.";
const LOST = "Clockify did not answer this request.";
const STARTED =
  "The add-on already started its work for this request. Check the result before you try again.";
const SAVED = "1 change is already saved in Clockify. Check Clockify before you try again.";
const UNCLEAR =
  "1 change got no clear answer and can be saved, so the add-on did not send it again. Check Clockify before you try again.";

describe("a read of Clockify that fails in a route", () => {
  it.each<[string, () => Response, string, string]>([
    ["429 with Retry-After", () => own429({ "retry-after": "1" }), "1", `${LIMITED} in 1 second.`],
    ["429 without Retry-After", () => own429(), "30", `${LIMITED} in 30 seconds.`],
    ["503", () => new Response("busy", { status: 503 }), "30", `${LOST} in 30 seconds.`],
    ["408", () => new Response("", { status: 408 }), "30", `${LOST} in 30 seconds.`],
    [
      "lost answer",
      () => {
        throw new TypeError("fetch failed");
      },
      "30",
      `${LOST} in 30 seconds.`,
    ],
  ])(
    "asks every caller to try again after a %s",
    async (_name, answer, retryAfter, text) => {
      const { readers, onError } = await start({ method: "GET", answer });
      const [cause, wait] = text.split(". in ") as [string, string];
      // Each of them repeats its read, so they wait together.
      await Promise.all(
        Object.entries(readers).map(async ([name, send]) => {
          const response = await send();
          expect([name, response.status, response.headers.get("retry-after")]).toEqual([
            name,
            503,
            retryAfter,
          ]);
          const again = name === "page" ? "Reload this page" : "Try again";
          expect(await told(response), name).toBe(`${cause}. ${again} in ${wait}`);
        }),
      );
      expect(onError).toHaveBeenCalledTimes(Object.keys(readers).length);
    },
    30_000,
  );

  it("does not ask for a retry that cannot help", async () => {
    const refused =
      (status: number, message: string, code = 1) =>
      () =>
        Response.json({ message, code }, { status });
    for (const [answer, status, text] of [
      [refused(403, "Forbidden"), 403, "Clockify does not give you access to this."],
      [refused(403, "Wrong subscription plan"), 403, "The Clockify plan of this workspace"],
      [refused(401, "Unauthorized", 401), 403, "Clockify does not give you access to this."],
      [
        refused(403, "Can't edit approved time entry.", 4005),
        403,
        "This time is approved, so Clockify lets nobody change it. The approver must withdraw the approval first.",
      ],
      [
        refused(403, "Can't edit locked time entry.", 1003),
        403,
        "This date is locked in Clockify. Ask a workspace admin to make the change or to move the lock date.",
      ],
      [refused(401, "Token is not valid", 4017), 401, "Your session expired."],
      [refused(400, "Page size is invalid"), 500, "Clockify refused a request of the add-on."],
      [refused(501, "Not recorded"), 500, "Clockify refused a request of the add-on."],
      [refused(404, "Not found"), 404, "Clockify has no record with that ID."],
      [() => new Response("[]", { status: 206 }), 500, "Clockify&#39;s answer was not complete"],
    ] as const) {
      const { readers } = await start({ method: "GET", answer });
      const page = await readers.page();
      expect([page.status, page.headers.get("retry-after")], text).toEqual([status, null]);
      expect(await told(page)).toContain(text);
      const feed = await readers.feed();
      // The feed calls with the installation token, so a refused token is not the caller's credential.
      expect([feed.status, feed.headers.get("retry-after")], text).toEqual([
        status === 401 ? 403 : status,
        null,
      ]);
    }
  });

  it("says that a page of a whole list came back incomplete", async () => {
    const tags = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `t${index}`, name: `Tag ${index}` }));
    for (const [what, answer] of [
      ["more rows than asked for", () => Response.json(tags(201))],
      [
        "a short page before the last",
        () => Response.json(tags(1), { headers: { "last-page": "false" } }),
      ],
    ] as const) {
      const { readers, onError } = await start(
        { method: "GET", answer },
        addonWith(undefined, listAll),
      );
      const page = await readers.page();
      expect([page.status, page.headers.get("retry-after")], what).toEqual([500, null]);
      expect(await told(page), what).toContain("Clockify&#39;s answer was not complete");
      expect(onError).toHaveBeenCalledOnce();
    }
  });

  it("shows the page in Clockify's frame, with the add-on's style and theme", async () => {
    const { readers } = await start({
      method: "GET",
      answer: () => new Response("", { status: 503 }),
    });
    const response = await readers.page();
    expect(response.headers.get("content-security-policy")).toContain(
      `frame-ancestors ${parentOrigin}`,
    );
    const body = await response.text();
    expect(body).toContain('<link rel="stylesheet" href="/assets/page.css">');
    expect(body).toContain("<h1>Tag summary</h1>");
    expect(body).toContain("data-clockify-theme=");
  });

  it("recognizes the failure when the handler throws its own error with the cause", async () => {
    const wrapped = addonWith((cause) => new Error("Cannot read the tags.", { cause }));
    const answer = () => new Response("", { status: 502 });
    const { readers } = await start({ method: "GET", answer }, wrapped);
    expect((await readers.action()).status).toBe(503);
  });

  it("never asks to repeat a request whose write Clockify can have applied", async () => {
    const lost = () => {
      throw new TypeError("fetch failed");
    };
    const write = await start({ method: "POST", answer: lost });
    const created = await write.post("/actions/create");
    expect([created.status, created.headers.get("retry-after"), await told(created)]).toEqual([
      500,
      null,
      `${LOST} ${UNCLEAR}`,
    ]);
    const read = await start({ method: "GET", answer: () => own429({ "retry-after": "0" }) });
    const later = await read.post("/actions/createThenRead");
    expect([later.status, later.headers.get("retry-after"), await told(later)]).toEqual([
      500,
      null,
      `${LIMITED} ${SAVED}`,
    ]);
    // Clockify answers its own rate limit before it applies the write.
    const limited = await start({ method: "POST", answer: () => own429({ "retry-after": "7" }) });
    const safe = await limited.post("/actions/create");
    expect([safe.status, safe.headers.get("retry-after")]).toEqual([503, "7"]);
    // Something in front of Clockify answered these, so the write may be there.
    for (const status of [429, 408]) {
      const proxy = await start({ method: "POST", answer: () => new Response("", { status }) });
      expect((await proxy.post("/actions/create")).status, String(status)).toBe(500);
    }
  });

  it("says that a part can be saved when an earlier write was applied, whatever refused the rest", async () => {
    const refused = (status: number) => () =>
      Response.json({ message: "Refused", code: 1 }, { status });
    for (const [status, answered] of [
      [400, 500],
      [401, 401],
      [403, 403],
      [404, 404],
    ] as const) {
      const read = await start({ method: "GET", answer: refused(status) });
      const later = await read.post("/actions/createThenRead");
      expect([later.status, later.headers.get("retry-after")], String(status)).toEqual([
        answered,
        null,
      ]);
      expect(await told(later)).toContain(SAVED);

      let sent = 0;
      const second = () => (++sent === 2 ? refused(status)() : undefined);
      const two = await (
        await start({ method: "POST", answer: second })
      ).post("/actions/createTwo");
      expect(two.status).toBe(answered);
      expect(await told(two)).toContain(SAVED);

      // The write itself was refused, so nothing is saved.
      const write = await start({ method: "POST", answer: refused(status) });
      const only = await write.post("/actions/create");
      expect(only.status).toBe(answered);
      expect(await told(only)).not.toContain(SAVED);
    }
  });

  it("never asks to repeat a request that already started a job", async () => {
    const { post, linkOf } = await start({
      method: "GET",
      answer: () => own429({ "retry-after": "0" }),
    });
    for (const [response, status, message] of [
      [await post("/actions/startThenRead"), 500, `${LIMITED} ${STARTED}`],
      [await (await linkOf("startThenRead"))("POST"), 500, `${LIMITED} ${STARTED}`],
      [
        await post("/actions/startThenTooLong"),
        400,
        `Tag name cannot be longer than 100. ${STARTED}`,
      ],
    ] as const)
      expect([response.status, response.headers.get("retry-after"), await told(response)]).toEqual([
        status,
        null,
        message,
      ]);
    // A start that the kit refused changed nothing.
    const refused = await post("/actions/refusedStartThenRead");
    expect([refused.status, refused.headers.get("retry-after")]).toEqual([503, "30"]);
  });

  it("answers 400 with Clockify's message for a write that Clockify is known to refuse", async () => {
    const { post, linkOf, onError } = await start({ method: "GET", answer: () => own429() });
    const text = "Tag name cannot be longer than 100.";
    for (const [response, message] of [
      [await post("/actions/tooLong"), text],
      [await (await linkOf("longName"))("POST"), text],
      [await post("/actions/createThenTooLong"), `${text} ${SAVED}`],
    ] as const)
      expect([response.status, response.headers.get("retry-after"), await told(response)]).toEqual([
        400,
        null,
        message,
      ]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("says what is saved when the add-on itself fails after a write or a started job", async () => {
    const { post, linkOf, onError } = await start({ method: "GET", answer: () => own429() });
    for (const [send, message] of [
      [() => post("/actions/createThenBreak"), SAVED],
      [async () => (await linkOf("createThenBreak"))("POST"), SAVED],
      [() => post("/actions/startThenBreak"), STARTED],
    ] as const) {
      onError.mockClear();
      const response = await send();
      expect([response.status, response.headers.get("retry-after"), await told(response)]).toEqual([
        500,
        null,
        `The add-on failed before it finished. ${message}`,
      ]);
      expect(onError).toHaveBeenCalledOnce();
    }
  });

  it("leaves the add-on's own errors alone", async () => {
    const { post, linkOf } = await start({ method: "GET", answer: () => own429() });
    for (const path of ["/actions/broken", "/actions/undeclared"]) {
      const response = await post(path);
      expect([response.status, await response.text()]).toEqual([500, "Internal Server Error"]);
    }
    const closed = await (await linkOf("gone"))("GET");
    expect([closed.status, await closed.json()]).toEqual([410, { error: "This page closed." }]);
  });
});
