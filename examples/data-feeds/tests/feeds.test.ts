import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { addon } from "../src/generated/addon.js";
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
  metrics: "duration, earned",
  by: "project,user",
  range: "last",
  days: 7,
  from: "",
  through: "",
  timeZone: "Asia/Tokyo",
  projects: "00000000000000000000a001",
  clients: "",
  users: "",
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
        metrics: "hours, earned, earned",
        by: "tag",
        range: "fixed",
        from: "2026-12-10",
        through: "2026-12-01",
        timeZone: "Mars/Olympus",
        projects: "not-an-id",
      }),
    (error: unknown) =>
      error instanceof FeedInputError &&
      ["metrics", "by", "through", "timeZone", "projects"].every(
        (field) => field in error.errors,
      ),
  );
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
  const { body, contentType } = serialize(table, "csv", { id: "f", name: "F" });
  assert.equal(contentType, "text/csv; charset=utf-8");
  assert.equal(
    body,
    "level,project,project_name,metric,unit,currency,value,status,reasons\r\n" +
      `row,00000000000000000000a001,"'=HYPERLINK(""x""), ""y""",earned,money,,,unknown,hidden\r\n` +
      "total,,,earned,money,EUR,-1250,known,\r\n",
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
      metrics: "cost",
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
      metrics: "duration, earned",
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
      feed,
      "Billing feed",
      "duration, earned",
      "project, user",
      "2026-11-01 to 2026-11-03",
      "Europe/Belgrade",
      "Mock User",
    ]);
    // Another admin reads who defined it, not their own name.
    const theirs = async () =>
      (
        await l.clock.sendComponent("/components/feeds", {
          user: OTHER,
          role: "admin",
        })
      ).text();
    assert.match(await theirs(), /<td>Mock User<\/td>/);
    const { users } = l.clock.state as unknown as {
      users: { id: string; settings: { timeZone: string } }[];
    };
    const maker = users.splice(
      users.findIndex(({ id }) => id === l.clock.userId),
      1,
    );
    assert.match(await theirs(), /<td>Someone who left the workspace<\/td>/);
    users.push(...maker);
    assert.match(
      html,
      /entries and billableDuration have a number only in the total lines/,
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

const root = join(import.meta.dirname, "..");
/** The page and action check fails on a copy of src with one planted change. */
async function pageBreaks(file: string, original: string, replacement: string) {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(source.split(original).length, 2, `${file}: ${original}`);
    await writeFile(path, source.replace(original, replacement));
    const { addon: planted } = (await import(
      pathToFileURL(join(copy, "src/generated/addon.ts")).href
    )) as { addon: CompiledAddon };
    await assert.rejects(checkPageAndActions(planted), assert.AssertionError);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

for (const [why, file, original, replacement] of [
  [
    "shows the period's start twice",
    "handlers/components.feeds.ts",
    "`${range.from} to ${range.through}`",
    "`${range.from} to ${range.from}`",
  ],
  [
    "names the viewer as the definer",
    "handlers/components.feeds.ts",
    "names.get(owner)",
    "names.get(ctx.userId)",
  ],
  [
    "shows the user ID of a definer who left",
    "handlers/components.feeds.ts",
    '"Someone who left the workspace"',
    "owner",
  ],
  [
    "drops the grouping's inner level",
    "handlers/components.feeds.ts",
    'feed.by.join(", ")',
    'feed.by.slice(0, 1).join(", ")',
  ],
  [
    "does not say which metrics have no number per group",
    "lib/forms.ts",
    '${totalOnly.join(" and ")} have',
    "Some have",
  ],
  [
    "suggests UTC to every viewer",
    "handlers/components.feeds.ts",
    "const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);",
    'const timeZone = "UTC";',
  ],
  [
    "answers a create with another URL",
    "handlers/actions.create.ts",
    "    url,\n  };",
    '    url: url + "x",\n  };',
  ],
  [
    "reports a rotation as not done",
    "handlers/actions.rotate.ts",
    "    rotated: true,",
    "    rotated: false,",
  ],
  [
    "reports a revoke that did nothing as done",
    "handlers/actions.revoke.ts",
    "revoked: revoked || removed,",
    "revoked: true,",
  ],
] as const)
  test(`a page or action that ${why} fails the page check`, () =>
    pageBreaks(file, original, replacement));
