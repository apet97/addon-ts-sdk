import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import { createExercise } from "../../create-clockify-addon/src/exercise.mjs";
import { tracedJobs } from "../../create-clockify-addon/src/probe.mjs";
import { keepLocal, watchTraffic } from "../../create-clockify-addon/src/traffic.mjs";
import { defineAddon, defineProjection, redefineAddon } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { exampleDeliveries, openTwin, outsideReceiver } from "../src/testing";

interface Sent {
  readonly path: string;
  readonly body?: unknown;
  readonly raw?: string;
  /** The person who opens a page or calls a view, and the time of the add-on. */
  readonly role?: string;
  readonly now?: number;
}
interface Entry {
  readonly id: string;
  readonly userId: string;
  readonly type: string;
  readonly timeInterval: { readonly start: string; readonly end: string };
}
type Fetch = typeof fetch;
type Answer = (sent: Sent, clockify: Fetch) => Response | Promise<Response>;

const action = (path: string, fields: object = {}, start?: object) => ({
  id: "components.panel.actions.example",
  type: "Action",
  uses: [],
  route: { method: "POST", path, admin: false },
  descriptor: fields,
  start,
});
const project = "00000000000000000000aa01";

/**
 * Exercise an add-on that is only a few functions. `answer` is its view or action, `page` its page, `buttons` the
 * paths of the actions that the page has a button for, and `webhook` its handler of `event`. `addPeople` fills the
 * workspace. `feed` answers a link that the add-on made.
 */
async function exercise({
  slots = [],
  answer = () => Response.json({}),
  page,
  buttons = [],
  webhook,
  event = "TAG_UPDATED",
  files = {},
  addPeople,
  entries = [],
  rows = [],
  feed,
  viewers,
}: {
  slots?: { id: string }[];
  feed?: Answer;
  answer?: Answer;
  page?: Answer;
  buttons?: string[];
  webhook?: (payload: { id: string }) => Response;
  event?: string;
  files?: Record<string, string>;
  addPeople?: () => void;
  /** The time entries of the workspace, and what Clockify answers to every call. */
  entries?: Entry[];
  rows?: object[] | ((entries: readonly Entry[], now: number) => object[]);
  /** Who may see the result, as the spec records it. */
  viewers?: string;
}) {
  const directory = await mkdtemp(join(tmpdir(), "exercise-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  // A project has a handler file for each action.
  const handlers = slots.map(
    ({ id }) => [`src/handlers/${id}.ts`, "export default () => ({});"] as const,
  );
  for (const [name, text] of [...handlers, ...Object.entries(files)]) {
    await mkdir(join(directory, name, ".."), { recursive: true });
    await writeFile(join(directory, name), text);
  }
  const visited: string[] = [];
  /** The links that a person without a login opened. */
  const opened: string[] = [];
  let now = Date.parse("2026-12-22T00:00:00Z");
  const clock = {
    workspaceId: "00000000000000000000aa00",
    now: () => now,
    advance: (ms: number) => Promise.resolve(void (now += ms)),
    userId: "00000000000000000000aa03",
    state: {
      projects: [{ id: project }],
      tags: [{ id: "00000000000000000000aa02" }],
      users: [{ id: "00000000000000000000aa04", name: "Olga", roles: [] }],
      entries,
      approvals: [],
    },
    sendComponent: async (path: string, person?: { role: string }) => {
      visited.push(path);
      return page!({ path, now, ...person }, clockify);
    },
    sendWebhook: (_event: string, payload: { id: string }) => Promise.resolve(webhook!(payload)),
  };
  /** The log of the emulator. The last part of a path is the name of the operation. */
  const log: { method: string; status: number; path: string; action: string }[] = [];
  const traffic = watchTraffic(
    () => log,
    () => true,
  );
  const clockify: Fetch = (input, init) =>
    traffic.transport(new Request(input, init), ({ url, method }: Request) => {
      const path = new URL(url).pathname;
      log.push({ method, status: 200, path, action: path.split("/").at(-1)! });
      const answer = typeof rows === "function" ? rows(entries, now) : rows;
      return Promise.resolve(Response.json(answer));
    });
  const checks: { id: string; status: string; message: string }[] = await createExercise({
    app: {},
    clock,
    traffic,
    storage: {},
    plan: {
      slots,
      kept: [],
      ...(buttons.length && {
        actions: { "/components/panel": buttons.map((path) => ["Example", path]) },
      }),
    },
    pages: page ? [{ path: "/components/panel" }] : [],
    errors: [],
    directory,
    fixtures: {
      schedules: [],
      webhookExamples: webhook ? [{ event, path: "/webhooks/tags", payload: { id: "gone" } }] : [],
    },
    exampleDeliveries,
    addPeople,
    viewers,
    isWrite: () => false,
    sendRoute: async (path: string, { body, raw, role }: Omit<Sent, "path">) =>
      answer({ path, body, raw, role }, clockify),
    ...(feed && {
      links: {
        // The newest link is one of the second workspace that the check installs the add-on in.
        made: new Map(
          [
            { workspaceId: clock.workspaceId, credential: "sealed" },
            { workspaceId: "another", credential: "theirs" },
          ].map((link) => [link.credential, { id: "feed", ...link }]),
        ),
      },
      sendStranger: async (path: string) => {
        opened.push(path);
        return feed({ path }, clockify);
      },
    }),
  }).run();
  expect(opened.join()).not.toContain("theirs");
  return { visited, found: (id: string) => checks.find((check) => check.id === id)! };
}

const failed = () => new Response("Internal Server Error", { status: 500 });
const timeout = () =>
  Promise.reject(new DOMException("Add-on dispatch timed out.", "TimeoutError"));

it("calls a route with the ID of a record, and says when it has none", async () => {
  const sent: Sent[] = [];
  const answer: Answer = (request) => {
    sent.push(request);
    return Response.json({ undone: false });
  };
  const close = action("/api/projects/:projectId/close", {
    body: { projectId: "string", projectIds: "string[]" },
  });
  const real = await exercise({ slots: [close], answer });
  expect(sent[0]).toMatchObject({
    path: `/api/projects/${project}/close`,
    body: { projectId: project, projectIds: [project] },
  });
  expect(real.found("routes.success").status).toBe("pass");

  const slots = [action("/api/imports/:id/undo")];
  const none = await exercise({ slots, answer });
  expect(none.found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining(
      "POST /api/imports/:id/undo (its path got no ID of a record).",
    ),
  });
});

it("fails a route that answers HTTP 500 to a correct request", async () => {
  const slots = [action("/actions/save", { body: { projectId: "string" } })];
  const { found } = await exercise({ slots, answer: failed });
  expect(found("routes.success")).toMatchObject({
    status: "fail",
    message: expect.stringContaining("POST /actions/save (500 Internal Server Error)."),
  });
  // The wrong input is not what breaks it.
  expect(found("input.wrong").status).toBe("pass");
});

it("tells the route of an ID from one with a name of its own, in each order of the spec", async () => {
  const slots = [action("/api/notes/:id"), action("/api/notes/new")];
  // The emulator holds no notes, so the first route gets an ID that names nothing, and fails.
  const answer: Answer = ({ path }) =>
    path === "/api/notes/new" ? Response.json({ saved: true }) : failed();
  const page = () =>
    new Response('<form action="/api/notes/new" method="post"><button>Add</button></form>');
  for (const order of [slots, [...slots].reverse()]) {
    const { message, status } = (
      await exercise({ slots: order, answer, page, buttons: ["/api/notes/new"] })
    ).found("routes.success");
    expect(status).toBe("fail");
    expect(message).toContain("POST /api/notes/:id (500 Internal Server Error).");
    expect(message).not.toContain("POST /api/notes/new");
  }
});

it("does not take a start that the job refused for a success", async () => {
  const slots = [action("/actions/start", {}, { job: "sync", succeeded: "SUCCEEDED" })];
  const answer = () => Response.json({ status: "refused", reason: "open-subject-exists" });
  expect((await exercise({ slots, answer })).found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining("POST /actions/start (200 open-subject-exists)."),
  });
});

const correct = (sent: Sent) =>
  sent.raw === undefined && (sent.body as { name?: unknown }).name === "example";

it("fails each kind of wrong body and accepts an answer other than HTTP 500", async () => {
  const slots = [action("/actions/save", { body: { name: "string" } })];
  const wrong = (status: number) =>
    exercise({
      slots,
      answer: (sent) => (correct(sent) ? Response.json({}) : new Response("No.", { status })),
    });
  const { message, status } = (await wrong(500)).found("input.wrong");
  expect(status).toBe("fail");
  for (const label of [
    "without name",
    "with a wrong type in name",
    "with a very long name",
    "with a body that is no JSON",
    "with an empty body",
    "with a list as its body",
    "with null as its body",
  ])
    expect(message).toContain("POST /actions/save " + label);
  expect((await wrong(503)).found("input.wrong").status).toBe("pass");
});

it("names the action whose wrong input breaks a page, not the query of the page", async () => {
  let spoiled = false;
  const { found } = await exercise({
    slots: [action("/actions/save", { body: { name: "string" } })],
    answer: (sent) => {
      spoiled ||= !correct(sent);
      return Response.json({});
    },
    page: () => (spoiled ? failed() : new Response("")),
  });
  const { message, status } = found("input.wrong");
  expect(status).toBe("fail");
  expect(message).toContain(
    "GET /components/panel because POST /actions/save accepted wrong input that it cannot show.",
  );
  expect(message).not.toContain("in its query");
});

it("opens a page with words, nothing and a long text in the query that it reads", async () => {
  const { visited, found } = await exercise({
    page: ({ path }) => {
      const day = new URL(path, "https://addon.example").searchParams.get("day");
      return day === null ? new Response("") : failed();
    },
    files: { "src/handlers/components.panel.ts": "const { day } = ctx.query;" },
  });
  expect(visited).toContain("/components/panel?day=not-a-value");
  const { message } = found("input.wrong");
  for (const label of [
    "with words in its query",
    "with an empty query value",
    "with a very long query value",
  ])
    expect(message).toContain("GET /components/panel " + label);
});

it("opens a page with wrong values for each parameter alone, and for the fields of its filter", async () => {
  const people: Record<string, number> = { Ana: 5 };
  const page: Answer = ({ path }) => {
    const query = new URL(path, "https://addon.example").searchParams;
    // The first parameter is checked, and the second one is not.
    if (Number.isNaN(Date.parse(query.get("day") ?? "2026-12-01")))
      return new Response("Choose a day.", { status: 400 });
    const person = query.get("person");
    if (person && !(person in people)) return failed();
    return new Response(
      '<form><input name="day" type="date"><input name="person" type="text"></form>',
    );
  };
  for (const code of [
    "const { day, person } = ctx.query;",
    // The kit reads the query here, so only the form of the page names the fields.
    "const { day, person } = parseQuery(fields, ctx.request.query);",
  ]) {
    const { found } = await exercise({
      page,
      files: { "src/handlers/components.panel.ts": code },
    });
    const { message, status } = found("input.wrong");
    expect(status, code).toBe("fail");
    expect(message, code).toContain("GET /components/panel with words in its query (only person)");
    expect(message, code).not.toContain("only day");
  }
});

it("sends a view wrong values for the parameters that it reads without a declared query", async () => {
  const view = {
    id: "views.hours",
    type: "View",
    uses: [],
    route: { method: "GET", path: "/views/hours", admin: false },
    descriptor: {},
  };
  const answer: Answer = ({ path }) =>
    new URL(path, "https://addon.example").searchParams.get("who") ? failed() : Response.json({});
  const files = { "src/handlers/views.hours.ts": "const { who } = ctx.query;" };
  const { found } = await exercise({ slots: [view], answer, files });
  expect(found("input.wrong")).toMatchObject({
    status: "fail",
    message: expect.stringContaining("GET /views/hours with words in its query"),
  });
});

it("fails a page that breaks while Clockify answers 500 or 429, and accepts the kit's answer for it", async () => {
  const seen: number[] = [];
  const page =
    (breaks: Answer): Answer =>
    async (sent, clockify) => {
      const { status } = await clockify("https://api.example/v1/tags");
      seen.push(status);
      return status === 200 ? new Response("") : breaks(sent, clockify);
    };
  const outage = async (breaks: Answer) =>
    (await exercise({ page: page(breaks) })).found("pages.outage");
  const broken = await outage(failed);
  expect(seen).toEqual(expect.arrayContaining([500, 429]));
  expect(broken.status).toBe("fail");
  expect(broken.message).toContain("/components/panel while Clockify answers 500");
  expect(broken.message).toContain("/components/panel while Clockify answers 429");
  // A page that does not answer in time does not end the check.
  expect(await outage(timeout)).toMatchObject({
    status: "fail",
    message: expect.stringContaining(
      "/components/panel while Clockify answers 429 (no answer in time)",
    ),
  });
  const document = (status: number) => () =>
    new Response("<p>Try again.</p>", { status, headers: { "content-type": "text/html" } });
  // After a write that Clockify can have applied, the kit's page has the status 500.
  for (const status of [503, 500]) expect((await outage(document(status))).status).toBe("pass");
});

it("fails a page that shows no records while Clockify does not answer, unless it says so", async () => {
  const outage = async (
    show: (tags: { name: string }[] | undefined) => string,
    { reads = true, rows = [{ name: "Urgent" }] } = {},
  ) => {
    const page: Answer = async (_, clockify) => {
      const answer = reads ? await clockify("https://api.example/v1/tags") : undefined;
      const tags = answer?.ok ? ((await answer.json()) as { name: string }[]) : undefined;
      return new Response(
        `<script>const at = ${Math.random()};</script><h1>Tags</h1>${show(tags)}`,
        {
          headers: { "content-type": "text/html" },
        },
      );
    };
    return (await exercise({ page, rows })).found("pages.outage");
  };
  const list = (tags: { name: string }[] = []) =>
    tags.length ? tags.map(({ name }) => `<li>${name}</li>`).join("") : "<p>Keine Tags</p>";

  const hidden = await outage(list);
  expect(hidden.status).toBe("fail");
  expect(hidden.message).toContain(
    "GET /components/panel shows no rows of tags, though Clockify answered 500 and 429",
  );
  // The page says it in its own language, or shows what it stored before.
  for (const text of ["<p>Clockify antwortet nicht</p>", "<li>Urgent</li> Stand: 9:00"])
    expect((await outage((tags) => (tags ? list(tags) : text))).status).toBe("pass");
  // These pages say nothing wrong: one reads nothing, one never shows the rows, and one workspace has none.
  expect((await outage(() => list(), { reads: false })).status).toBe("skip");
  expect((await outage(() => "<p>Hello</p>")).status).toBe("pass");
  expect((await outage(list, { rows: [] })).status).toBe("pass");

  // Most pages load their rows from a view.
  const view = { ...action("/views/tags"), id: "views.tags", type: "View" };
  view.route.method = "GET";
  const loaded = async (show: (tags: object[] | undefined) => object) => {
    const answer: Answer = async (_, clockify) => {
      const tags = await clockify("https://api.example/v1/tags");
      return Response.json(show(tags.ok ? ((await tags.json()) as object[]) : undefined));
    };
    const rows = [{ name: "Urgent" }];
    return (await exercise({ slots: [view], answer, rows })).found("pages.outage");
  };
  expect(await loaded((tags = []) => ({ tags }))).toMatchObject({
    status: "fail",
    message: expect.stringContaining("GET /views/tags shows no rows of tags"),
  });
  const said = await loaded((tags) => (tags ? { tags } : { tags: [], unread: true }));
  expect(said.status).toBe("pass");
});

/** The page of `exercise` in the plan, with an operation that it may call. */
const panel = { id: "components.panel", type: "Component", page: "/components/panel", uses: ["x"] };
const tagsPage = async (clockify: Fetch) => {
  const answer = await clockify("https://api.example/v1/tags");
  const tags = answer.ok ? ((await answer.json()) as { name: string }[]) : [];
  return new Response(tags.length ? tags.map(({ name }) => name).join(", ") : "Nothing to report");
};

it("fails a page that hides the failure of one read after another one succeeded", async () => {
  const rows = [{ name: "Urgent" }, { name: "Later" }];
  /** A page that reads the people, and then the entries of each. `failed` is what it shows for a person without them. */
  const outage = async (failed: () => string) => {
    const page: Answer = async (_, clockify) => {
      const people = await clockify("https://api.example/v1/users");
      if (!people.ok) return new Response("Try again.", { status: 503 });
      const lines = ((await people.json()) as { name: string }[]).map(async ({ name }) => {
        const entries = await clockify("https://api.example/v1/entries");
        return `${name} ${entries.ok ? ((await entries.json()) as object[]).length : failed()}`;
      });
      return new Response((await Promise.all(lines)).join(", "));
    };
    return (await exercise({ page, rows })).found("pages.outage");
  };
  expect(await outage(() => "0")).toMatchObject({
    status: "fail",
    message: expect.stringContaining(
      "GET /components/panel shows no rows of entries, though Clockify answered 500",
    ),
  });
  // A page that says it, in as many words as before or more.
  for (const text of ["?", "Clockify did not answer"])
    expect((await outage(() => text)).status).toBe("pass");
  // A page that breaks only when a later read fails.
  const broken = await outage(() => {
    throw new DOMException("Add-on dispatch timed out.", "TimeoutError");
  });
  expect(broken).toMatchObject({
    status: "fail",
    message: expect.stringContaining("/components/panel while Clockify answers 500 to entries"),
  });
});

it("lets people have worked today when it looks for a page that hides a failure", async () => {
  const entries: Entry[] = [
    {
      id: "00000000000000000000ab01",
      userId: "00000000000000000000aa04",
      type: "REGULAR",
      timeInterval: { start: "2026-12-21T22:00:00Z", end: "2026-12-21T23:00:00Z" },
    },
  ];
  const today = (all: readonly Entry[], now: number) =>
    all.filter(({ timeInterval }) => Date.parse(timeInterval.end) > now - 86_400_000);
  const page: Answer = async (_, clockify) => {
    const answer = await clockify("https://api.example/v1/entries");
    return new Response(`Today ${answer.ok ? ((await answer.json()) as object[]).length : 0}`);
  };
  const { found } = await exercise({ page, entries, rows: today });
  expect(found("pages.outage")).toMatchObject({
    status: "fail",
    message: expect.stringContaining("shows no rows of entries"),
  });
  // The other checks find the records of the workspace as they were.
  expect(entries).toHaveLength(1);
});

it("names a page that never asked Clockify, and tries one that asks only later", async () => {
  const outage = async (page: Answer) =>
    (await exercise({ slots: [panel], page, rows: [{ name: "Late" }] })).found("pages.outage");
  expect(await outage(() => new Response("Nothing to report"))).toMatchObject({
    status: "warn",
    message: expect.stringMatching(
      /did not call Clockify when this check made it fail.*: GET \/components\/panel\./,
    ),
  });
  // After some days a job has stored a timer that is too old, and the page reads it.
  const later = Date.parse("2026-12-24T00:00:00Z");
  expect(
    await outage(({ now }, clockify) =>
      now! > later ? tagsPage(clockify) : new Response("Nothing to report"),
    ),
  ).toMatchObject({
    status: "fail",
    message: expect.stringContaining("GET /components/panel shows no rows of tags"),
  });
});

it("fails a feed that turns empty while Clockify does not answer, and accepts an error of the feed", async () => {
  const slot = {
    id: "links.feed",
    type: "Link",
    uses: ["x"],
    link: { path: "/links/feed", method: "GET" },
    descriptor: { feed: true },
  };
  const outage = async (feed: Answer) =>
    (await exercise({ slots: [slot], feed, rows: [{ name: "Day off" }] })).found("pages.outage");
  expect(await outage((_, clockify) => tagsPage(clockify))).toMatchObject({
    status: "fail",
    message: expect.stringContaining(
      "GET /links/feed shows no rows of tags, though Clockify answered 500 and 429",
    ),
  });
  for (const status of [500, 503]) {
    const says: Answer = async (_, clockify) => {
      const answer = await clockify("https://api.example/v1/tags");
      return answer.ok ? new Response("Day off") : new Response("Try again.", { status });
    };
    expect((await outage(says)).status).toBe("pass");
  }
});

it("fails a page and a view that a team manager cannot open and a plain member can", async () => {
  const view = { ...action("/views/team"), id: "views.team", type: "View" };
  view.route.method = "GET";
  const open =
    (refused: string[]): Answer =>
    ({ role = "owner" }) =>
      refused.includes(role)
        ? new Response("Ask a workspace admin.", { status: 403 })
        : new Response("{}");
  const managers = async (refused: string[]) => {
    const answer = open(refused);
    const { found } = await exercise({ slots: [view], answer, page: answer });
    return found("components.managers");
  };
  const wrong = await managers(["team_manager"]);
  expect(wrong.status).toBe("fail");
  expect(wrong.message).toContain("GET /components/panel (403 Ask a workspace admin.)");
  expect(wrong.message).toContain("GET /views/team (403 Ask a workspace admin.)");
  expect((await managers([])).status).toBe("pass");
  // The kit answers with a whole document. The report has the words of it, not its tags.
  const document: Answer = ({ role }) =>
    new Response(
      '<!doctype html><html lang="en"><head><style>p { margin: 0 }</style></head><body><h1>No access</h1><p>Ask an admin.</p></body></html>',
      { status: role === "team_manager" ? 403 : 200, headers: { "content-type": "text/html" } },
    );
  expect((await exercise({ page: document })).found("components.managers").message).toContain(
    "GET /components/panel (403 No access Ask an admin.)",
  );
  // Another check names a page that no member can open.
  expect((await managers(["member", "team_manager"])).status).toBe("pass");
});

it("fails a page that shows a member the records of others when only admins may see them", async () => {
  const seen = async (show: Answer, viewers = "admins") =>
    (
      await exercise({
        page: async (sent, clockify) =>
          new Response(
            `Request ${crypto.randomUUID()} ${await (await show(sent, clockify)).text()}`,
          ),
        rows: [{ name: "Olga" }],
        viewers,
      })
    ).found("pages.viewers");
  const reads =
    (operation: string, line: (name: string) => string): Answer =>
    async (_, clockify) => {
      const answer = await clockify(`https://api.example/v1/${operation}`);
      const rows = answer.ok ? ((await answer.json()) as { name: string }[]) : [];
      return new Response(rows.map(({ name }) => line(name)).join());
    };
  const report = reads("reports.summary", (name) => `${name} 7.50`);
  for (const viewers of ["admins", "owner", "recipients"])
    expect(await seen(report, viewers), viewers).toMatchObject({
      status: "fail",
      message: expect.stringContaining("GET /components/panel (reports.summary)"),
    });
  // A page for everyone answers a member, and says there who can use it.
  const closed: Answer = (sent, clockify) =>
    sent.role === "member" ? new Response("Ask an admin.") : report(sent, clockify);
  expect((await seen(closed)).status).toBe("pass");
  expect((await seen(reads("projects.list", () => "Website"))).status).toBe("pass");
  // Somebody has to look whether these belong to the result.
  const own = await seen(reads("timeEntries.listForUser", () => "7.50"));
  expect(own).toMatchObject({
    status: "warn",
    message: expect.stringContaining("(timeEntries.listForUser)"),
  });
  const names = await seen(reads("users.list", (name) => `<option>${name}</option>`));
  expect(names).toMatchObject({
    status: "warn",
    message: expect.stringContaining("(the name of another person)"),
  });
  expect((await seen(report, "everyone")).status).toBe("skip");
});

it("tries what only a team manager makes a page read while Clockify fails", async () => {
  const page: Answer = async ({ role }, clockify) =>
    role === "team_manager" ? tagsPage(clockify) : new Response("Hello");
  expect(
    (await exercise({ page, rows: [{ name: "Urgent" }] })).found("pages.outage"),
  ).toMatchObject({
    status: "fail",
    message: expect.stringContaining("GET /components/panel as a team manager shows no rows"),
  });
});

it("fails a page that hides the failure below a text that changes on each request", async () => {
  const rows = [{ name: "Urgent" }];
  /** A page with the time or a number of its own, and its text about the tags. */
  const outage = async (
    changing: () => string,
    show: (tags: { name: string }[] | undefined) => string,
  ) => {
    const page: Answer = async (_, clockify) => {
      const answer = await clockify("https://api.example/v1/tags");
      const tags = answer.ok ? ((await answer.json()) as { name: string }[]) : undefined;
      return new Response(`<p>${changing()}</p><p>${show(tags)}</p>`, {
        headers: { "content-type": "text/html" },
      });
    };
    return (await exercise({ page, rows })).found("pages.outage");
  };
  const hides = (tags: { name: string }[] = []) => tags.map(({ name }) => name).join() || "None";
  const says = (tags?: { name: string }[]) => (tags ? hides(tags) : "Unknown");
  let opened = 0;
  const changes: Record<string, () => string> = {
    time: () => `Updated at ${new Date(Date.UTC(2026, 0, 1) + opened++ * 3_661_000).toISOString()}`,
    number: () => `Request ${opened++}`,
    id: () => `Request ${crypto.randomUUID()}`,
  };
  for (const [name, changing] of Object.entries(changes)) {
    expect((await outage(changing, hides)).status, name).toBe("fail");
    // The page with the failure has as many words as the one without records, and says something else.
    expect((await outage(changing, says)).status, name).toBe("pass");
    // This one never shows the rows.
    expect((await outage(changing, () => "Hello")).status, name).toBe("pass");
  }
});

it("fails a page that opens with a few people and breaks with many", async () => {
  let many = false;
  const { found } = await exercise({
    page: () => (many ? failed() : new Response("<p>People</p>")),
    addPeople: () => {
      many = true;
    },
  });
  expect(found("pages.people")).toMatchObject({
    status: "fail",
    message: expect.stringContaining(": GET /components/panel (500 Internal Server Error)."),
  });
});

it("sends each event about a record that is gone and about one that is there", async () => {
  const only = (kind: "gone" | "there") =>
    exercise({
      webhook: ({ id }) => ((id === "gone") === (kind === "gone") ? failed() : new Response("")),
    });
  expect((await only("gone")).found("webhooks").message).toBe(
    "These deliveries fail: TAG_UPDATED about a record that is gone (500).",
  );
  expect((await only("there")).found("webhooks").message).toBe(
    "These deliveries fail: TAG_UPDATED about a record of the workspace (500).",
  );
});

it("says which event had no record to report as new", async () => {
  const webhook = () => failed();
  expect((await exercise({ webhook, event: "NEW_INVOICE" })).found("webhooks")).toMatchObject({
    status: "warn",
    message: expect.stringContaining("nothing shows that their handlers work: NEW_INVOICE."),
  });
});

it("fails an action that needs what its button does not send", async () => {
  const path = "/api/notes";
  const page: Answer = () =>
    new Response('<script type="module" src="/assets/actions.js"></script>');
  const slots = [action(path)];
  const refuse = (body: object) => () => Response.json(body, { status: 400 });
  const notes = (answer: Answer, code: string, change: object = {}) =>
    exercise({
      slots,
      page,
      buttons: [path],
      answer,
      files: { "src/handlers/components.panel.actions.example.ts": code },
      ...change,
    });
  const unread = "export default async (ctx) => ctx.jobs.start('sync');";
  // The kit's own refusal names the fields, whichever file reads them.
  const named = await notes(refuse({ errors: { text: "Enter a value." } }), unread);
  expect(named.found("pages.buttons")).toMatchObject({
    status: "fail",
    message: expect.stringMatching(
      /A button sends no fields.*Declare the fields under body of the action.*or do not read ctx\.body.* components\.panel\.actions\.example \(400 .*Enter a value/,
    ),
  });
  // One check names it, not two.
  expect(named.found("routes.success").status).toBe("pass");
  const answer = refuse({ error: "Write a note first." });
  for (const code of [
    "export default async (ctx) => save((ctx.body as { text: string }).text);",
    "export default async (context) => { const { body } = context; };",
    "export default async ({ body }) => save(body);",
  ])
    expect((await notes(answer, code)).found("pages.buttons").status).toBe("fail");

  // Each of these is right: a refusal for another reason, a page without the button, and an answer to no fields.
  expect((await notes(answer, unread)).found("pages.buttons").status).toBe("pass");
  const reads = "export default async (ctx) => save(ctx.body);";
  const plain = await notes(answer, reads, { page: () => new Response("") });
  expect(plain.found("pages.buttons").status).toBe("skip");
  expect((await notes(() => Response.json({}), reads)).found("pages.buttons").status).toBe("pass");
});

it("names the address that a run needed, and does not call its failure a mistake", async () => {
  const original = globalThis.fetch;
  onTestFinished(() => void (globalThis.fetch = original));
  keepLocal();
  const rates = async () => {
    const reply = await fetch("https://rates.example/latest");
    return (await reply.text()) ? Response.json({}) : failed();
  };
  const slots = [action("/actions/refresh")];
  const { found } = await exercise({ slots, answer: rates });
  expect(found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining("it needs a real answer of rates.example"),
  });
  expect(found("input.wrong").status).toBe("pass");

  // A correct request succeeds without a real answer, so the wrong input is what breaks this one.
  const careless: Answer = async ({ raw }) => {
    await fetch("https://mail.example/send");
    return raw === "null" ? failed() : Response.json({});
  };
  expect((await exercise({ slots, answer: careless })).found("input.wrong")).toMatchObject({
    status: "fail",
    message: expect.stringContaining("POST /actions/refresh with null as its body."),
  });
});

it("does not call it a mistake when an action needs another answer of a declared service", async () => {
  const original = globalThis.fetch;
  onTestFinished(() => void (globalThis.fetch = original));
  const service = await outsideReceiver(undefined);
  onTestFinished(() => service.close());
  keepLocal();
  const slots = [action("/actions/refresh")];
  const latest = async () => {
    // The kit sends the call of a declared service to the receiver on this machine, with its name.
    const reply = await fetch(service.origin + "/latest?base=EUR", {
      headers: { "x-addon-outside-service": "rates" },
    });
    const { rates } = (await reply.json()) as { rates?: { USD: number } };
    return rates ? Response.json({ rate: rates.USD }) : failed();
  };
  const { found } = await exercise({ slots, answer: latest });
  expect(service.calls.map(({ path }) => path)).toContain("/latest?base=EUR");
  expect(found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining(
      "it needs a real answer of outside.rates (GET /latest): give an example in `answers` of the service",
    ),
  });
});

it("ends a list where Clockify says so: by its header, its total or a page that is not full", async () => {
  const row = { id: project };
  const read = async (
    answer: Response,
    request = new Request("https://api.example/v1/tags?page=1"),
  ) => {
    const { method } = request;
    const { pathname } = new URL(request.url);
    const traffic = watchTraffic(
      () => [{ method, status: 200, path: pathname, action: "tags.list" }],
      () => true,
    );
    await traffic.transport(request, () => Promise.resolve(answer));
    expect(traffic.unopenedLists(["tags.list", "users.list"])).toEqual(["users.list"]);
    return [traffic.openLists().length, traffic.shortLists().length];
  };
  const rows = (count: number) => Array.from({ length: count }, () => row);
  const last = (value: string) => ({ headers: { "last-page": value } });
  expect(await read(Response.json(rows(50), last("true")))).toEqual([0, 1]);
  expect(await read(Response.json(rows(20), last("false")))).toEqual([1, 0]);
  expect(await read(Response.json({ total: 51, invoices: rows(50) }))).toEqual([1, 0]);
  expect(await read(Response.json({ total: 50, invoices: rows(50) }))).toEqual([0, 1]);
  expect(await read(Response.json(rows(50)))).toEqual([1, 0]);
  expect(await read(Response.json(rows(49)))).toEqual([0, 1]);
  // A report has its page in a filter, and it always names its days. Without a second page nothing shows how it goes on.
  const report = (pageSize: number) =>
    new Request("https://reports.example/v1/reports/detailed", {
      method: "POST",
      body: JSON.stringify({
        dateRangeStart: "2026-12-01T00:00:00Z",
        dateRangeEnd: "2026-12-31T23:59:59Z",
        detailedFilter: { page: 1, pageSize },
      }),
    });
  const entries = () => Response.json({ totals: [row], timeentries: rows(60) });
  expect(await read(entries(), report(60))).toEqual([1, 0]);
  expect(await read(entries(), report(200))).toEqual([0, 1]);
});

it("tells the work of the add-on from the answers of the emulator, also when these overlap", async () => {
  const traffic = watchTraffic(
    () => [],
    () => false,
  );
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const ask = (answer: () => Response) =>
    traffic.transport(new Request("https://api.example/v1/tags"), async () => {
      await pause(500);
      return answer();
    });
  const began = traffic.workMs();
  await pause(40);
  await Promise.all([ask(() => Response.json([])), ask(() => Response.json([]))]);
  await expect(
    ask(() => {
      throw new Error("The emulator failed.");
    }),
  ).rejects.toThrow("The emulator failed.");
  await pause(40);
  const worked = traffic.workMs() - began;
  // A timer can fire up to a millisecond early.
  expect(worked).toBeGreaterThan(75);
  expect(worked).toBeLessThan(500);
});

it("watches the jobs of an add-on and keeps the table of its projection", async () => {
  const projection = defineProjection({ name: "entries", source: "timeEntries", running: false });
  const addon = defineAddon({
    key: "watched-projection",
    name: "Watched projection",
    baseUrl: "https://watched.example",
    store: "sqlite",
    projections: [projection],
  });
  const traffic = watchTraffic(
    () => [],
    () => true,
  );
  const twin = await openTwin({
    addon: tracedJobs(redefineAddon, addon, traffic),
    emulate: emulateAddon,
    database: async () => ({ db: createSqliteDatabase(":memory:") }),
  });
  onTestFinished(() => twin.close());
  await twin.runSchedules();
  expect(traffic.jobs.map(({ name, status }) => [name, status])).toEqual([
    [projection.job, "succeeded"],
  ]);
});
