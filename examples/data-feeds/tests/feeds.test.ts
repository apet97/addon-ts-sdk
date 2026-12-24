import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { addon } from "../src/generated/addon.js";
import { ownerHasAccess } from "../src/lib/access.js";
import {
  FeedInputError,
  parseDefinition,
  queryOf,
  type FeedDefinition,
} from "../src/lib/feeds.js";
import type { DataTable } from "../src/lib/measure.js";
import { serialize } from "../src/lib/serialize.js";
import { CREATE_DEFAULTS, entries, lab, lines, OTHER, random } from "./lab.js";

const input = {
  name: "Hours",
  metrics: ["duration", "earned"],
  by: "project,user",
  range: "last",
  days: 7,
  from: "",
  through: "",
  timeZone: "Asia/Tokyo",
  projects: ["00000000000000000000a001"],
  clients: [],
  users: [],
  format: "csv",
};

test("a definition is checked field by field", () => {
  const parsed = parseDefinition(input);
  assert.deepEqual(parsed.metrics, ["duration", "earned"]);
  assert.deepEqual(parsed.by, ["project", "user"]);
  assert.deepEqual(parsed.where, { projects: ["00000000000000000000a001"] });
  assert.throws(
    () =>
      parseDefinition({
        ...input,
        metrics: ["hours", "earned", "earned"],
        by: "tag",
        range: "fixed",
        from: "2026-12-10",
        through: "2026-12-01",
        timeZone: "Mars/Olympus",
      }),
    (error: unknown) =>
      error instanceof FeedInputError &&
      ["metrics", "by", "through", "timeZone"].every(
        (field) => field in error.errors,
      ),
  );
});

test("days that the chosen period would not use are an error of the period", () => {
  for (const days of [{ from: "2026-11-01" }, { through: "2026-11-30" }])
    assert.throws(
      () => parseDefinition({ ...input, ...days }),
      (error: unknown) =>
        error instanceof FeedInputError &&
        /"From one day to another"/.test(error.errors.range ?? ""),
    );
});

test("the page says in which unit the feed has money", async () => {
  const l = await lab(addon, { entries: [] });
  try {
    const response = await l.clock.sendComponent("/components/feeds");
    const page = await response.text();
    assert.match(page, /Money is in hundredths: 20000 with the currency USD/);
    assert.match(page, />From one day to another</);
  } finally {
    await l.close();
  }
});

test("a rolling feed ends today in its own time zone", () => {
  const feed = { ...parseDefinition(input) } as FeedDefinition;
  const now = Date.parse("2026-12-19T20:00:00Z");
  assert.deepEqual(queryOf(feed, now).period, {
    from: "2026-12-14",
    through: "2026-12-20",
    timeZone: "Asia/Tokyo",
  });
});

test("CSV quotes text, neutralises formulas and leaves unknown values empty", () => {
  const table: DataTable = {
    query: {
      metrics: ["earned"],
      by: ["project"],
      period: { from: "2026-12-01", through: "2026-12-01", timeZone: "UTC" },
    },
    rows: [
      {
        key: { project: "00000000000000000000a001" },
        names: { project: '=HYPERLINK("x"), "y"' },
        cells: [
          {
            metric: "earned",
            unit: "money",
            currency: null,
            value: null,
            status: "unknown",
            reasons: ["hidden"],
          },
        ],
      },
    ],
    totals: [
      {
        metric: "earned",
        unit: "money",
        currency: "EUR",
        value: -1250,
        status: "known",
        reasons: [],
      },
    ],
  };
  const { value } = serialize(table, "csv", { id: "f", name: "F" });
  assert.equal(value.headers?.["content-type"], "text/csv; charset=utf-8");
  assert.equal(
    value.body,
    "level,project,project_name,metric,unit,currency,value,status,reasons\n" +
      `row,00000000000000000000a001,"'=HYPERLINK(""x""), ""y""",earned,hundredths,,,unknown,hidden\n` +
      "total,,,earned,hundredths,EUR,-1250,known,\n",
  );
});

test("a member cannot define a feed, and a feed refuses an unknown format", async () => {
  const l = await lab(addon, { entries: entries(random(2), "2026-11-01", 3) });
  try {
    const refused = await l.clock.sendFromComponent("/actions/create", {
      method: "POST",
      body: {},
      role: "member",
    });
    assert.equal(refused.status, 403);
    const { url } = await l.create({
      from: "2026-11-01",
      through: "2026-11-03",
    });
    const target = new URL(url);
    target.searchParams.set("format", "xlsx");
    const answer = await l.app.fetchHandler(new Request(target));
    assert.equal(answer.status, 400);
    const csv = await l.pull(url, "csv");
    assert.equal(csv.headers.get("cache-control"), "no-store");
    assert.match(await csv.text(), /^level,project,project_name,metric,/);
  } finally {
    await l.close();
  }
});

test("a money feed whose amounts Clockify refuses still names its rows", async () => {
  const l = await lab(addon, { entries: entries(random(4), "2026-11-01", 3) });
  try {
    const { url } = await l.create({
      // A feed with cost alone has no other report to fall back to.
      metrics: ["cost"],
      from: "2026-11-01",
      through: "2026-11-03",
    });
    const projects = async () =>
      (await lines(await l.pull(url, "json")))
        .filter((line) => line.level === "row")
        .map((line) => line.project);
    const named = await projects();
    assert.ok(named.length);
    // A plan or a role without the money feature gets 403 for every report with amounts.
    l.rewrite(async (body, answer) =>
      body.amountShown === "HIDE_AMOUNT"
        ? answer()
        : Response.json({ code: 403, message: "Forbidden" }, { status: 403 }),
    );
    assert.deepEqual(new Set(await projects()), new Set(named));
  } finally {
    await l.close();
  }
});

/** Define, rotate and revoke a feed and compare each answer and the page's row with what the admin entered. */
async function checkPageAndActions(target: CompiledAddon) {
  const l = await lab(target, {
    entries: entries(random(3), "2026-11-01", 3),
  });
  try {
    const created = await l.action("/actions/create", {
      ...CREATE_DEFAULTS,
      name: "Billing feed",
      metrics: ["duration", "earned"],
      by: "project,user",
      from: "2026-11-01",
      through: "2026-11-03",
      timeZone: "Europe/Belgrade",
    });
    const feed = String(created.feed);
    const url = String(created.url);
    assert.deepEqual(created, {
      message: `Created feed ${feed}. Its URL, shown only now: ${url}`,
      feed,
      url,
    });
    // The URL serves this feed.
    const served = (await (await l.pull(url, "json")).json()) as {
      feed: unknown;
    };
    assert.deepEqual(served.feed, { id: feed, name: "Billing feed" });
    const html = await (
      await l.clock.sendComponent("/components/feeds")
    ).text();
    const cells = [
      ...(/<tbody><tr>[^]*?<\/tr>/.exec(html)?.[0] ?? "").matchAll(
        /<t[hd][^>]*>([^<]*)<\/t[hd]>/g,
      ),
    ].map(([, text]) => text);
    assert.deepEqual(cells, [
      "Billing feed",
      "Time, Billable amount",
      "project and person",
      "2026-11-01 to 2026-11-03",
      "Europe/Belgrade",
      "Mock User",
      feed,
    ]);
    // A person chooses the feed by its name.
    assert.match(
      html,
      new RegExp(`value="${feed}"[^>]*><label[^>]*>Billing feed<`),
    );
    // Another admin reads who defined it, not their own name.
    const theirs = async () =>
      (
        await l.clock.sendComponent("/components/feeds", {
          user: OTHER,
          role: "admin",
        })
      ).text();
    const { users } = l.clock.state as unknown as {
      users: { id: string; email: string; settings: { timeZone: string } }[];
    };
    const maker = users.find(({ id }) => id === l.clock.userId)!;
    // Clockify lists the users by email. This is the last one, so a list without its end would not name the maker.
    maker.email = "zoe@example.com";
    assert.match(await theirs(), /<td>Mock User<\/td>/);
    users.splice(users.indexOf(maker), 1);
    assert.match(await theirs(), /<td>Someone who left the workspace<\/td>/);
    users.push(maker);
    assert.match(
      html,
      /Number of entries and Billable time have a number only in the total lines/,
      "the metrics without a number per group",
    );
    // The create form suggests the viewer's own time zone.
    const tokyo = await (
      await l.clock.sendComponent("/components/feeds", {
        timezone: "Asia/Tokyo",
      })
    ).text();
    assert.match(tokyo, /value="Asia\/Tokyo"/, "the suggested time zone");
    // The token of a workspace owner names no zone. The profile then does.
    for (const user of users) user.settings.timeZone = "Pacific/Auckland";
    const owner = await (
      await l.clock.sendComponent("/components/feeds")
    ).text();
    assert.match(owner, /value="Pacific\/Auckland"/, "the zone of the profile");
    const rotated = await l.action("/actions/rotate", { feed });
    const next = String(rotated.url);
    assert.deepEqual(rotated, {
      message: `The previous URL no longer works. The new URL, shown only now: ${next}`,
      rotated: true,
      url: next,
    });
    assert.equal((await l.pull(url, "json")).status, 401);
    assert.equal((await l.pull(next, "json")).status, 200);
    assert.deepEqual(await l.action("/actions/revoke", { feed }), {
      message: "Revoked the feed. Its URL no longer works.",
      revoked: true,
    });
    assert.equal((await l.pull(next, "json")).status, 401);
    assert.deepEqual(await l.action("/actions/revoke", { feed }), {
      message: "No feed has this ID.",
      revoked: false,
    });
  } finally {
    await l.close();
  }
}

test("the page lists a feed as defined, and create, rotate and revoke answer with working URLs", () =>
  checkPageAndActions(addon));

test("the form lists projects, clients and people by name, tells two with one name apart, and takes several", async () => {
  const l = await lab(addon, { entries: entries(random(4), "2026-11-01", 3) });
  try {
    type Row = {
      id: string;
      name: string;
      email?: string;
      clientId?: string;
      archived?: boolean;
      memberships?: object[];
    };
    const workspace = l.clock.state as unknown as Record<
      "projects" | "clients" | "users",
      Row[]
    >;
    const { projects, clients, users } = workspace;
    const named = (rows: readonly Row[], name: string) =>
      rows.find((row) => row.name === name)!;
    const apollo = named(projects, "Apollo");
    const borealis = named(projects, "Borealis");
    const cygnus = named(projects, "Cygnus");
    const acme = named(clients, "Acme");
    const globex = named(clients, "Globex");
    // Three projects are called Apollo: of one client, of another and of none.
    borealis.name = "Apollo";
    const plain = "00000000000000000000a004";
    const archived = "00000000000000000000a005";
    projects.push(
      { ...cygnus, id: plain, name: "Apollo", clientId: "" },
      { ...cygnus, id: archived, name: "Zephyr", archived: true },
    );
    // With these, the people take two pages of the list. Two of them have one name.
    const person = users.find(({ id }) => id === OTHER)!;
    for (let n = 0; n < 300; n++) {
      const id = (0xb000 + n).toString(16).padStart(24, "0");
      users.push({
        ...person,
        id,
        name: n < 2 ? "Ana Lee" : `Person ${n}`,
        email: `person${n}@example.com`,
        memberships: person.memberships!.map((row) => ({ ...row, userId: id })),
      });
    }
    const read = l.clock.requests.length;
    const html = await (
      await l.clock.sendComponent("/components/feeds")
    ).text();
    const lists = l.clock.requests
      .slice(read)
      .filter(({ action }) => action?.endsWith(".list"));
    assert.equal(lists.length, 4, "one request for each page of each list");
    /** The options of a list with these names. The list has every record of the workspace, also the emulator's own. */
    const offered = (field: keyof typeof workspace, names: RegExp) => {
      const options = [
        ...html.matchAll(
          new RegExp(
            `name="${field}" type="checkbox" value="([^"]*)"[^>]*><label[^>]*>([^<]*)`,
            "g",
          ),
        ),
      ].map(([, id, label]) => [id!, label!] as const);
      assert.deepEqual(
        options.map(([id]) => id).sort(),
        workspace[field].map(({ id }) => id).sort(),
      );
      return options.filter(([, label]) => names.test(label));
    };
    assert.deepEqual(offered("projects", /^(Apollo|Cygnus|Zephyr)/), [
      [apollo.id, "Apollo (Acme)"],
      [borealis.id, "Apollo (Globex)"],
      [plain, "Apollo (no client)"],
      [cygnus.id, "Cygnus"],
      [archived, "Zephyr"],
    ]);
    assert.deepEqual(offered("clients", /^(Acme|Globex)/), [
      [acme.id, "Acme"],
      [globex.id, "Globex"],
    ]);
    assert.deepEqual(
      offered("users", /^Ana/).map(([, label]) => label),
      ["Ana Lee (person0@example.com)", "Ana Lee (person1@example.com)"],
    );

    const period = { from: "2026-11-01", through: "2026-11-03" };
    const chosen = {
      projects: [apollo.id, cygnus.id],
      clients: [acme.id],
      users: [OTHER, l.clock.userId].sort(),
    };
    const { url } = await l.create({ ...period, ...chosen });
    const pulled = await l.pull(url, "json");
    assert.equal(pulled.status, 200, await pulled.clone().text());
    const { query } = (await pulled.json()) as {
      query: { where: Record<string, string[]> };
    };
    for (const [field, ids] of Object.entries(chosen))
      assert.deepEqual(query.where[field]?.toSorted(), ids, field);
    const refused = await l.clock.sendFromComponent("/actions/create", {
      method: "POST",
      body: { ...CREATE_DEFAULTS, ...period, projects: "not-an-id" },
    });
    assert.deepEqual(
      [refused.status, await refused.json()],
      [400, { errors: { projects: "Select only the listed options." } }],
    );

    // A new workspace has no clients.
    clients.length = 0;
    const page = await l.clock.sendComponent("/components/feeds");
    assert.match(
      await page.text(),
      /Only these clients.{1,200}The workspace has none\./,
    );
  } finally {
    await l.close();
  }
});

test("a feed's owner has access when they are the last admin of a long user list, and not without the role", async () => {
  const admin = (id: string) => ({
    id,
    status: "ACTIVE",
    roles: [{ role: "WORKSPACE_ADMIN" }],
  });
  // One full page, then a page with these two.
  const users = [
    ...Array.from({ length: 200 }, (_, n) => admin(`user-${n}`)),
    { ...admin("member"), roles: [] },
    admin("owner"),
  ];
  const list = ({
    page = 1,
    "page-size": size = 50,
  }: {
    readonly page?: number;
    readonly "page-size"?: number;
  }) => Promise.resolve(users.slice((page - 1) * size, page * size));
  const clockify = { users: { list } } as unknown as Parameters<
    typeof ownerHasAccess
  >[0];
  assert.equal(await ownerHasAccess(clockify, "owner"), true);
  assert.equal(await ownerHasAccess(clockify, "member"), false);
  assert.equal(await ownerHasAccess(clockify, "nobody"), false);
});
