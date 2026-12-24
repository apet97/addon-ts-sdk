import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkAddonScopes } from "create-clockify-addon";
import { describe, expect, it } from "vitest";
import { lookAlikeCheck } from "../../create-clockify-addon/src/look-alikes.mjs";
import { generated, handlerFile, ready } from "./readiness-projects";

const cli = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);

/** Books ten minutes for notes after each finished entry of a person. */
const base = {
  specVersion: 2,
  key: "notes-time",
  name: "Notes time",
  runtime: "node",
  store: "sqlite",
  minimalSubscriptionPlan: "PRO",
};
const uses = ["timeEntries.createForUser", "timeEntries.listForUser"];
const webhook = {
  ...base,
  webhooks: {
    entries: { events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"], uses },
  },
};
const job = { ...base, jobs: { notes: { every: "day", uses: [...uses, "users.list"] } } };

const imports = `import { listAll, timeEntriesIn, writeOnce } from "@apet97/clockify-addon-sdk/define";
import { mapPage, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";
void [mapPage, listAll, timeEntriesIn, writeOnce, runWrite];
void (0 as unknown as PaginatedRequest);
type Clockify = Parameters<typeof timeEntriesIn>[0];
type Entry = { id: string; userId: string; description?: string; timeInterval: { start: string; end?: string | null } };
const later = (at: string, minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
/** The entries of a person around a time. */
async function near(clockify: Clockify, userId: string, at: string) {
  const found: Entry[] = [];
  for await (const entry of timeEntriesIn(clockify, { start: later(at, -3_000), end: later(at, 3_000) }, { userId }))
    found.push(entry as Entry);
  return found;
}
const sameTimes = (a: Entry, start: string, end: string) =>
  Date.parse(a.timeInterval.start) === Date.parse(start) && Date.parse(a.timeInterval.end ?? "") === Date.parse(end);
`;
/** What a handler has of the entry that it works on. */
const notes = `const start = later(entry.timeInterval.end, 0);
  const end = later(entry.timeInterval.end, 10);`;
const delivered = `const entry = ctx.payload as Entry;
  if (!entry.timeInterval.end || entry.description?.startsWith("Notes")) return;
  ${notes}`;
const create = (description: string) =>
  `ctx.clockify.timeEntries.createForUser({ userId: entry.userId, body: { start, end, description: ${description} } })`;
const reason = "// bare-write: a repeat finds the notes that are there";
const skip = (when: string) =>
  `if ((await near(ctx.clockify, entry.userId, start)).some((other) => ${when})) return;`;

const byTimes = skip("sameTimes(other, start, end)");
const booked = `${reason}\n  await ${create('"Notes"')};`;

async function project(spec: object, id: string, type: string, body: string) {
  const { directory, at } = await generated(spec);
  await writeFile(at(`src/handlers/${id}.ts`), handlerFile(type, id, body, imports));
  return directory;
}
const inWebhook = (body: string) =>
  project(webhook, "webhooks.entries", "Webhook", `${delivered}\n  ${body}`);
const inJob = (body: string) =>
  project(
    job,
    "jobs.notes",
    "Job",
    `const people = await listAll(ctx.clockify.users.list, { "include-roles": false });
  for (const { id } of people)
    for (const entry of await near(ctx.clockify, id ?? "", new Date(ctx.now()).toISOString())) {
      if (!entry.timeInterval.end || entry.description?.startsWith("Notes")) continue;
      ${notes}
      ${body}
    }
  return {};`,
  );

async function check(directory: string) {
  const { findings, unkeyed } = await checkAddonScopes({ directory });
  expect(findings).toEqual([]);
  return { unkeyed, checks: await lookAlikeCheck({ directory, unkeyed }) };
}

/** Check these projects at the same time. */
const each = (
  projects: Record<string, Promise<string>>,
  judge: (found: Awaited<ReturnType<typeof check>>, name: string) => void,
) =>
  Promise.all(
    Object.entries(projects).map(async ([name, directory]) =>
      judge(await check(await directory), name),
    ),
  );

describe("an add-on that makes a record for a time entry", { timeout: 300_000 }, () => {
  it("fails when it skips an entry with the times of another one, and names the cause and the repair", async () => {
    const wrong = {
      "in a webhook": inWebhook(`${byTimes}\n  ${booked}`),
      "in a webhook with writeOnce": inWebhook(`${byTimes}
  await writeOnce(() => ${create('"Notes"')}, { readBack: async () => undefined });`),
      "in a job":
        inJob(`if ((await near(ctx.clockify, entry.userId, start)).some((other) => sameTimes(other, start, end))) continue;
      ${reason}
      await ${create('"Notes"')};`),
    };
    await each(wrong, ({ unkeyed, checks }, name) => {
      expect(unkeyed, name).toEqual([
        expect.objectContaining({ operation: "timeEntries.createForUser" }),
      ]);
      expect(checks, name).toEqual([
        {
          id: "records.alike",
          status: "fail",
          message: expect.stringMatching(
            /^The add-on takes one time entry for another one\. .* it made 1 new record\. With a second entry of the same person, with the same start and end but another ID and description, it made 1 in all, and with one that starts a minute later 2\. .*src\/handlers\/.*:\d+\)\. Know an entry by its ID, .*unique key.*ctx\.processRow/,
          ),
        },
      ]);
    });
  });

  it("fails for one that makes the record again when the event comes again", async () => {
    const { checks } = await check(await inWebhook(booked));
    expect(checks).toMatchObject([
      {
        status: "fail",
        message: expect.stringMatching(
          /^The add-on makes its records again when an event comes again\. After NEW_TIME_ENTRY about an entry, it made 1 new record, and 2 when the same event came twice\./,
        ),
      },
    ]);
  });

  it("passes when it knows the entry, or makes one record for more than one entry on purpose", async () => {
    const right = {
      "it keeps the ID of the entry":
        inWebhook(`if (await ctx.storage.get("noted", entry.id)) return;
  await ctx.storage.put("noted", entry.id, true);
  ${booked}`),
      "it writes the ID of the entry into the record":
        inWebhook(`${skip("other.description === `Notes for ${entry.id}`")}
  ${reason}
  await ${create("`Notes for ${entry.id}`")};`),
      "one record for each day":
        inWebhook(`${skip('other.description === "Notes" && other.timeInterval.start.slice(0, 10) === start.slice(0, 10)')}
  ${booked}`),
      "one record for work that overlaps":
        inWebhook(`${skip('other.description === "Notes" && Date.parse(other.timeInterval.start) < Date.parse(end) && Date.parse(other.timeInterval.end ?? "") > Date.parse(start)')}
  ${booked}`),
    };
    await each(right, ({ unkeyed, checks }, name) => {
      expect(unkeyed, name).toHaveLength(1);
      expect(checks, name).toMatchObject([{ id: "records.alike", status: "pass" }]);
    });
  });

  it("warns when only two entries that are equal in all fields are taken for one", async () => {
    const { checks } = await check(
      await inWebhook(`${skip("sameTimes(other, start, end) && other.description === `Notes: ${entry.description}`")}
  ${reason}
  await ${create("`Notes: ${entry.description}`")};`),
    );
    expect(checks).toMatchObject([
      { status: "warn", message: expect.stringContaining("equal in all but their ID") },
    ]);
  });

  it("warns when no entry of the check makes it add a record, or when an event fails", async () => {
    const [never, broken] = await Promise.all([
      inWebhook(`if (entry.description !== "Meeting") return;\n  ${booked}`).then(check),
      inWebhook(`${booked}\n  throw new Error("after the write");`).then(check),
    ]);
    for (const { checks } of [never, broken])
      expect(checks).toMatchObject([
        {
          status: "warn",
          message: expect.stringMatching(/^Nothing shows whether .* Test it with two such entries/),
        },
      ]);
    expect(never.checks[0]!.message).toContain(
      "no entry of this check made the add-on add a record",
    );
  });

  it("tries nothing when each record has a key", async () => {
    const { unkeyed, checks } = await check(
      await inJob(`await ctx.processRow({
        rowKey: entry.id,
        marker: entry.id,
        send: () => runWrite(() => ${create('"Notes"')}),
      });`),
    );
    expect(unkeyed).toEqual([]);
    expect(checks).toEqual([]);
  });

  it("fails npm run verify and npm run ready", async () => {
    const body = `${delivered}\n  ${byTimes}\n  ${booked}`;
    const directory = await inWebhook(`${byTimes}\n  ${booked}`);
    const strict = spawnSync(process.execPath, [cli, directory, "--check", "--strict"], {
      encoding: "utf8",
    });
    expect(strict.stderr).toContain("E_NOT_READY records.alike: The add-on takes one time entry");
    expect(strict.status).toBe(1);
    const { report, found } = await ready(webhook, (at) =>
      writeFile(
        at("src/handlers/webhooks.entries.ts"),
        handlerFile("Webhook", "webhooks.entries", body, imports),
      ),
    );
    expect(found("records.alike")).toMatchObject({ status: "fail" });
    expect(report.ready).toBe(false);
  });
});

/** Books five minutes for the receipt of each expense, on the day of the expense. */
const receipts = {
  ...base,
  key: "receipt-time",
  name: "Receipt time",
  webhooks: { expenses: { events: ["EXPENSE_CREATED"], uses } },
};
const receiptJob = {
  ...receipts,
  webhooks: undefined,
  jobs: { receipts: { every: "day", uses: [...uses, "expenses.list"] } },
};
/** `same` tells which entries count as the one of this expense, and `text` is the description of the new one. */
const bookReceipt = (text: string, next = "return") => `const day = expense.date.slice(0, 10);
  const [start, end] = [day + "T09:00:00Z", day + "T09:05:00Z"];
  const description = ${text};
  if ((await near(ctx.clockify, expense.userId, start)).some((other) => other.description === description)) ${next};
  ${reason}
  await ctx.clockify.timeEntries.createForUser({ userId: expense.userId, body: { start, end, description } });`;
const expenseType = "{ id: string; userId: string; date: string; total: number; notes?: string }";
const onExpense = (text: string) =>
  project(
    receipts,
    "webhooks.expenses",
    "Webhook",
    `const expense = ctx.payload as ${expenseType};\n  ${bookReceipt(text)}`,
  );
const eachExpense = (text: string) =>
  project(
    receiptJob,
    "jobs.receipts",
    "Job",
    `const expenses = await listAll(({ page, "page-size": size }: PaginatedRequest) =>
    mapPage(ctx.clockify.expenses.list({ page, "page-size": size }), (answer) => answer.expenses?.expenses ?? []));
  for (const expense of expenses as ${expenseType}[]) {
    ${bookReceipt(text, "continue")}
  }
  return {};`,
  );

describe("an add-on that makes a record for an expense", { timeout: 300_000 }, () => {
  it("fails when it takes an expense with the day and the total of another one for that one", async () => {
    const wrong = {
      "in a webhook": onExpense('"Receipt over " + expense.total'),
      "in a job": eachExpense('"Receipt over " + expense.total'),
    };
    await each(wrong, ({ checks }, name) =>
      expect(checks, name).toEqual([
        {
          id: "records.alike",
          status: "fail",
          message: expect.stringMatching(
            /^The add-on takes one expense for another one\. .* it made 1 new record\. With a second expense of the same person, with the same date and total but another ID and note, it made 1 in all, and with one that has another total 2\. .*Know an expense by its ID, /,
          ),
        },
      ]),
    );
  });

  it("passes when it knows the expense, or makes one record for each day on purpose", async () => {
    const right = {
      "by its ID in a webhook": onExpense('"Receipt " + expense.id'),
      "by its ID in a job": eachExpense('"Receipt " + expense.id'),
      "one for each day": onExpense('"Receipts"'),
    };
    await each(right, ({ checks }, name) =>
      expect(checks, name).toMatchObject([
        {
          status: "pass",
          message: expect.stringMatching(/^The add-on keeps two expenses of one person /),
        },
      ]),
    );
  });

  it("warns when only two expenses that are equal in all fields are taken for one", async () => {
    const { checks } = await check(
      await onExpense('"Receipt over " + expense.total + " " + expense.notes'),
    );
    expect(checks).toMatchObject([
      {
        status: "warn",
        message: expect.stringContaining("one expense for another one when the two are equal"),
      },
    ]);
  });
});
