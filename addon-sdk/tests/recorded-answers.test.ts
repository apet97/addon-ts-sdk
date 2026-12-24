import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkPlantedBugs, generateFromSpec, plantedLines } from "create-clockify-addon";
import { projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { answerTests, zonesOf } from "../../create-clockify-addon/src/e2e.mjs";
import { answerRequests } from "../../create-clockify-addon/src/typescript.mjs";
import { tooOldFor } from "./node-needs";

const spec = {
  specVersion: 2,
  key: "my-hours",
  name: "My hours",
  runtime: "node",
  store: "sqlite",
  components: { hours: { type: "sidebar" } },
  views: {
    hours: {
      uses: ["timeEntries.listForUser", "projects.list"],
      query: { from: "date", to: "date?", projectId: "string?" },
    },
  },
  actions: { close: { path: "/api/projects/:projectId/close", body: { note: "string" } } },
  decisions: { "period.timeZone": { choice: "viewer", by: "answered" } },
};
/** The hours of a person by project. It calls the helpers that most of the planted bugs are for. */
const view = `import { entryHours, json, projectNames, round, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.hours"> = async (ctx) => {
  const { from, to, projectId } = ctx.query;
  const names = await projectNames(ctx.clockify);
  const hours: Record<string, number> = {};
  const window = ctx.days(from, to ?? from);
  for await (const entry of timeEntriesIn(ctx.clockify, window, { userId: ctx.userId, types: ["REGULAR"] })) {
    if (projectId && entry.projectId !== projectId) continue;
    const name = names.get(entry.projectId ?? "") ?? "No project";
    hours[name] = round((hours[name] ?? 0) + entryHours(entry), 2);
  }
  return json({ hours });
};
export default handler;
`;

/** An add-on without a page or a route: it writes the hours of the day into the description of a changed entry. */
const silent = {
  ...spec,
  key: "day-hours",
  name: "Day hours",
  components: {},
  views: {},
  actions: {},
  webhooks: {
    entries: {
      events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
      uses: ["timeEntries.get", "timeEntries.listForUser", "timeEntries.update", "users.list"],
    },
  },
  decisions: { "period.timeZone": { choice: "user", by: "answered" } },
};
const webhook = `import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { deliveredEntry, entryHours, round, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry?.id || !entry.userId || !entry.timeInterval?.start) return;
  const person = (await ctx.clockify.users.list({ "include-roles": false })).find(({ id }) => id === entry.userId);
  const timeZone = person?.settings?.timeZone ?? "UTC";
  const day = localPeriod(dayIn(Date.parse(entry.timeInterval.start), timeZone), { timeZone, period: "day" });
  let hours = 0;
  for await (const each of timeEntriesIn(ctx.clockify, day, { userId: entry.userId, types: ["REGULAR"] }))
    hours += entryHours(each);
  const description = round(hours, 2) + " h on this day";
  if (entry.description === description) return;
  await ctx.clockify.timeEntries.update({
    timeEntryId: entry.id,
    body: timeEntryUpdate.body(entry, { description }),
  });
};
export default handler;
`;

async function project(made: object = spec, file = "views.hours", source = view) {
  const directory = await mkdtemp(join(tmpdir(), "recorded-answers-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: made as never });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  await writeFile(join(directory, `src/handlers/${file}.ts`), source);
  const npm = (...words: string[]) => {
    const { status, stdout, stderr } = spawnSync("npm", ["run", "--silent", ...words], {
      cwd: directory,
      encoding: "utf8",
    });
    return { status, output: stdout + stderr };
  };
  return { directory, at: (name: string) => join(directory, name), npm };
}

it("asks for a period and a time that its workspace knows, by the name of a text or number field", () => {
  const asked = (query: Record<string, string>) => {
    const [{ request }] = answerRequests(
      [{ route: { method: "GET", path: "/api/report" }, descriptor: { query } }],
      [],
    ) as [{ request: { path: string } }];
    return Object.fromEntries(new URL(request.path, "https://addon.example").searchParams);
  };
  expect(
    asked({
      month: "string",
      billing_year: "string",
      startDate: "string",
      from: "string",
      closeAt: "string",
      timeZone: "string",
      note: "string",
      updated: "string",
      year: "integer",
      monthNumber: "integer",
      reportMonth: "number",
      amount: "string",
      hourlyRate: "string?",
      rateName: "string",
      currency: "string",
      reportCurrency: "string",
      replyEmail: "string",
    }),
  ).toEqual({
    month: "2026-06",
    billing_year: "2026",
    startDate: "2026-06-01",
    from: "2026-06-01",
    closeAt: "2026-06-02T12:00:00Z",
    timeZone: "Pacific/Kiritimati",
    note: "example",
    updated: "example",
    year: "2026",
    monthNumber: "1",
    reportMonth: "6",
    amount: "100",
    rateName: "example",
    currency: "USD",
    reportCurrency: "USD",
    replyEmail: "person@example.com",
  });
  // Two equal days are no copy and no move.
  const [{ request }] = answerRequests(
    [
      {
        route: { method: "POST", path: "/api/copy" },
        descriptor: { body: { from: "date", to: "date" } },
      },
    ],
    [],
  );
  expect(request.body).toEqual({ from: "2026-06-01", to: "2026-06-08" });
});

it("gives the workspace of the answers each time zone that a setting starts with", () => {
  const zones = (settings: object[]) =>
    zonesOf({ settings: { kind: "managed", tabs: [{ groups: [{ settings }] }] } });
  expect(
    zones([
      { id: "office", type: "TXT", value: "America/New_York" },
      { id: "again", type: "TXT", value: "America/New_York" },
      { id: "folder", type: "TXT", value: "Reports/Weekly" },
      { id: "limit", type: "NUMBER", value: 8 },
    ]),
  ).toEqual(["America/New_York"]);
  expect(zones([])).toEqual([]);
  expect(zonesOf({ settings: undefined })).toEqual([]);
  const requests = [{ name: "page /", request: { method: "PAGE", path: "/" } }];
  expect(answerTests(requests, false, ["America/New_York"])).toContain(
    'edgeWorkspace("2026-06-01", hour, ["America/New_York"])',
  );
  expect(answerTests(requests, false, [])).toContain('edgeWorkspace("2026-06-01", hour)');
});

const tooOld = tooOldFor("A generated project", projectNode);

describe.skipIf(tooOld)("the generated tests/answers.test.ts", { timeout: 300_000 }, () => {
  it("asks each page, view and action, with the fields that it needs and with every field", async () => {
    const { at } = await project();
    const source = (await readFile(at("tests/answers.test.ts"), "utf8")).replace(/\s+/g, " ");
    const requests = [
      ...source.matchAll(/test\("([^"]+)", \(t\) => unchanged\(t, (\{.*?\})\)?,? ?\);/g),
    ];
    expect(requests.map(([, name, request]) => [name, request.trim()])).toEqual([
      ["page /components/hours", '{ method: "PAGE", path: "/components/hours" }'],
      [
        "POST /api/projects/:projectId/close",
        '{ method: "POST", path: "/api/projects/{project}/close", body: { note: "example" }, }',
      ],
      ["GET /views/hours", '{ method: "GET", path: "/views/hours?from=2026-06-01" }'],
      [
        "GET /views/hours with every field",
        '{ method: "GET", path: "/views/hours?from=2026-06-01&to=2026-06-01&projectId={project}", }',
      ],
    ]);
  });

  it("compares nothing before npm run answers, and then fails for a changed answer", async () => {
    const { at, npm } = await project();
    const snapshot = at("tests/answers.test.ts.snapshot");
    const fresh = npm("test");
    expect(fresh.status, fresh.output).toBe(0);
    expect(fresh.output).toContain("no recorded answers: run npm run answers");
    expect(existsSync(snapshot)).toBe(false);

    const recording = npm("answers");
    expect(recording.status, recording.output).toBe(0);
    expect(recording.output).toContain("Read tests/answers.test.ts.snapshot.");
    expect(await readFile(snapshot, "utf8")).toContain('"No project"');
    expect(npm("test").status).toBe(0);
    for (const tool of ["typecheck", "lint", "format:check"]) {
      if (tool === "format:check") npm("format");
      const checked = npm(tool);
      expect(checked.status, checked.output).toBe(0);
    }

    await writeFile(
      at("src/handlers/views.hours.ts"),
      // The day also has a break and time off.
      view.replace('types: ["REGULAR"]', 'types: "all"'),
    );
    const changed = npm("test");
    expect(changed.status).toBe(1);
    expect(changed.output).toContain("GET /views/hours");
  });

  it("notices every planted bug that shows, and its message says to record the answers first", async () => {
    const { directory, npm } = await project();
    const before = await checkPlantedBugs({ directory });
    expect(before.unrecorded).toBe(true);
    expect(before.missed.length).toBeGreaterThan(5);
    expect(plantedLines(before)).toContainEqual(
      expect.stringMatching(/^note Do this first: run npm run answers, /),
    );
    expect(npm("answers").status).toBe(0);
    const after = await checkPlantedBugs({ directory });
    expect(after.unrecorded).toBe(false);
    expect(after.missed).toEqual([]);
    expect(after.undecided).toEqual([]);
    expect(after.noticed).toBeGreaterThanOrEqual(before.missed.length);
  });

  it("holds what an add-on without a page sends for its events, and notices each planted bug that shows", async () => {
    const { directory, at, npm } = await project(silent, "webhooks.entries", webhook);
    const before = await checkPlantedBugs({ directory });
    expect(before.unrecorded).toBe(true);
    expect(before.missed.length).toBeGreaterThan(0);
    const recording = npm("answers");
    expect(recording.status, recording.output).toBe(0);
    expect(await readFile(at("tests/answers.test.ts.snapshot"), "utf8")).toContain("h on this day");
    npm("format");
    for (const tool of ["typecheck", "lint", "test"]) {
      const checked = npm(tool);
      expect(checked.status, checked.output).toBe(0);
    }
    const after = await checkPlantedBugs({ directory });
    expect(after.missed).toEqual([]);
    expect(after.undecided).toEqual([]);
    expect(after.noticed).toBeGreaterThan(before.noticed);

    // A wrong add-on must not pass with the recorded answers.
    await writeFile(
      at("src/handlers/webhooks.entries.ts"),
      webhook.replace("person?.settings?.timeZone", "undefined"),
    );
    expect(npm("test").status).toBe(1);
  });
});
