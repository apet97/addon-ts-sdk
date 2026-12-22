import { appendFile } from "node:fs/promises";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import { cleanupCheck } from "../../create-clockify-addon/src/cleanup.mjs";
import { watchTests } from "../../create-clockify-addon/src/own-tests.mjs";
import { listsCheck } from "../../create-clockify-addon/src/traffic.mjs";
import { watchAddons } from "../../create-clockify-addon/src/watch-tests.mjs";
import { jobsCheck, moneyOf, workSeen } from "../../create-clockify-addon/src/work-seen.mjs";
import { Addon } from "../src";
import { defineAddon, job, json, listAll, redefineAddon } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { checkInvariants, fillWorkspace, openTwin } from "../src/testing";

/** What a run found that saw no work. */
const sync = { job: "sync", uses: ["tags.create"] };
const idle = {
  declared: ["tags.create"],
  written: [] as { operation: string }[],
  jobs: [sync],
  worked: [] as string[],
};
const write = { operation: "tags.create" };

it("says when a run saw no write and no job at work", () => {
  expect(workSeen(idle)).toMatchObject({
    status: "warn",
    message: expect.stringContaining(
      "no write to Clockify (tags.create) and no work of a job (sync).",
    ),
    found: idle,
  });
  // A job that ends well has not written yet.
  expect(workSeen({ ...idle, worked: ["sync"] })).toMatchObject({
    status: "warn",
    message: expect.stringContaining(
      "This run saw work of jobs (sync), but no write to Clockify (tags.create).",
    ),
  });
  expect(workSeen({ ...idle, written: [write, write], worked: ["sync"] })).toEqual({
    id: "work.seen",
    status: "pass",
    message: "This run saw writes to Clockify (tags.create: 2) and work of jobs (sync).",
  });
  expect(workSeen({ declared: [], written: [], jobs: [], worked: [] }).status).toBe("skip");
});

it("fails an add-on whose write neither the run nor a test of the project showed", () => {
  const other = { operation: "clients.create" };
  expect(workSeen(idle, { write: [other] }, " The tests did not all pass.")).toMatchObject({
    status: "fail",
    message: expect.stringContaining(
      "No test of the project showed such a write either. The tests did not all pass. So nothing shows that the add-on works.",
    ),
    found: idle,
  });
  // An add-on that only reads can lack the settings for its job, which a warning says.
  const reads = { ...idle, declared: [], jobs: [{ job: "sync", uses: ["tags.list"] }] };
  expect(workSeen(reads, { job: [{ name: "sync", calls: ["tags.create"] }] }).status).toBe("warn");
  expect(workSeen(reads, { job: [{ name: "sync", calls: ["tags.list"] }] }).status).toBe("pass");
  // checkInvariants accepts a write that no run makes when the suite gives the reason.
  const untried = [{ ...write, reason: "The emulator has no answer to it." }];
  expect(workSeen(idle, { untried })).toEqual({
    id: "work.seen",
    status: "warn",
    message: expect.stringContaining("tags.create (The emulator has no answer to it.)."),
  });
  const more = { ...idle, declared: ["tags.create", "clients.create"] };
  expect(workSeen(more, { untried }).status).toBe("fail");
  expect(workSeen(idle, { write: [write] })).toEqual({
    id: "work.seen",
    status: "pass",
    message: expect.stringContaining(
      "Only the project's own tests show writes to Clockify (tags.create: 1).",
    ),
  });
});

it("lets a test of the project settle a job, a list and a table that the run did not show", () => {
  const settled = (check: { status: string; message: string }) => {
    expect(check).not.toHaveProperty("found");
    return [check.status, check.message.split(": ").at(-1)];
  };
  const text = "sync (nothing started it)";
  const jobs = { jobs: 2, failures: [], open: [{ ...sync, text }] };
  expect(jobsCheck(jobs)).toMatchObject({
    status: "warn",
    message: expect.stringContaining(`it needs: ${text}.`),
    found: jobs,
  });
  expect(jobsCheck(jobs, { job: [{ name: "sync", calls: ["tags.list"] }] }).status).toBe("warn");
  const worked = [{ name: "sync", calls: ["tags.list", "tags.create"] }];
  expect(settled(jobsCheck(jobs, { job: worked }))).toEqual(["pass", "sync."]);

  const lists = { used: true, open: [], short: ["tags.list"], unopened: ["users.list"] };
  const read = [{ operation: "users.list" }];
  expect(listsCheck(lists).message).toContain("to the end: users.list. Test each with ");
  expect(listsCheck(lists, { list: read })).toMatchObject({
    status: "warn",
    message: expect.stringMatching(
      /^The emulator holds one page .* to the end: tags\.list\. Test /,
    ),
    found: lists,
  });
  const all = [...read, { operation: "tags.list" }];
  expect(settled(listsCheck(lists, { list: all }))).toEqual(["pass", "tags.list, users.list."]);

  const rows = {
    before: { counts: { clockify_installations: 1, notes: 2 } },
    after: { counts: {} },
    tables: ["notes", "rates"],
  };
  expect(cleanupCheck(rows)).toMatchObject({
    status: "warn",
    message: expect.stringContaining("rows from rates: "),
    found: rows,
  });
  expect(settled(cleanupCheck(rows, { table: [{ name: "rates" }] }))).toEqual(["pass", "rates."]);
});

it("names the money of a write as Clockify shows it", () => {
  const sent = (operation: string, request: object, answer: object) => ({
    operation,
    money: moneyOf(operation, JSON.stringify(request), JSON.stringify(answer), () => "USD"),
  });
  const shown = (...written: ReturnType<typeof sent>[]) =>
    workSeen({
      declared: written.map(({ operation }) => operation),
      written,
      jobs: [],
      worked: [],
    }).message;
  const expense = (amount: number, total: number) => sent("expenses.create", { amount }, { total });
  // The add-on was to book 25.00 and sent the cents.
  expect(shown(expense(2_500, 250_000))).toBe(
    "This run saw writes to Clockify (expenses.create: 1 expense of 2,500.00 USD).",
  );
  expect(shown(...[25, 25, 30, 40, 50].map((amount) => expense(amount, amount * 100)))).toContain(
    "expenses.create: 5 expenses of 25.00 USD, 30.00 USD, 40.00 USD and others",
  );
  const invoice = { amount: 120_000, currency: "EUR" };
  expect(
    shown(
      sent("invoiceItems.create", { unitPrice: 120_000 }, invoice),
      sent("invoicePayments.create", { amount: 5_000 }, invoice),
    ),
  ).toContain(
    "invoiceItems.create: 1 invoice of 1,200.00 EUR; invoicePayments.create: 1 payment of 50.00 EUR",
  );
  const memberships = [
    { hourlyRate: { amount: 100, currency: "USD" } },
    { hourlyRate: { amount: 45, currency: "GBP" } },
  ];
  expect(shown(sent("projects.updateUserHourlyRate", { amount: 45 }, { memberships }))).toContain(
    "projects.updateUserHourlyRate: 1 rate of 0.45 GBP",
  );
  // Clockify answers a removal with nothing, and a new invoice without an amount.
  expect(moneyOf("expenses.delete", "", "")).toBeUndefined();
  expect(shown(sent("invoices.create", {}, { currency: "EUR" }))).toContain("(invoices.create: 1)");
});

it("runs the tests of a project until they settled what is open, and says when they failed", async () => {
  const started: string[][] = [];
  /** Tests that make the write of `idle`, or fail without it. */
  const tests =
    (writes: boolean) =>
    async (
      _directory: string,
      files: string[],
      _timeout: number,
      signal: AbortSignal,
      env: { CLOCKIFY_READY_TESTS?: string },
    ) => {
      started.push(files);
      if (!writes) return { status: "exited with code 1" };
      const line = JSON.stringify({ kind: "write", operation: "tags.create" });
      const { file } = JSON.parse(env.CLOCKIFY_READY_TESTS!) as { file: string };
      await appendFile(file, `${line}\n{"kind":"wri`);
      // The tests go on until nothing is open.
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      return { status: "stopped" };
    };
  const verdict = async (writes?: boolean) => {
    const other = { id: "webhooks", status: "pass", message: "Fine." };
    const checks = [other, workSeen(idle)];
    const watch = await watchTests(checks);
    // This package is a folder with tests, which the function above only names.
    await watch.judge(process.cwd(), writes === undefined ? undefined : tests(writes));
    expect(checks[0]).toBe(other);
    expect(checks[1]).not.toHaveProperty("found");
    return checks[1];
  };
  expect(await verdict(true)).toMatchObject({
    status: "pass",
    message: expect.stringContaining("Only the project's own tests show writes to Clockify"),
  });
  expect(started).toHaveLength(1);
  expect(started[0]).not.toContain("tests/invariants.test.ts");
  expect(await verdict(false)).toMatchObject({
    status: "fail",
    message: expect.stringContaining("(node --test exited with code 1), so run npm test first."),
  });
  expect((await verdict())?.status).toBe("warn");
  // Nothing is open, so no test is watched and none runs.
  const watch = await watchTests([{ id: "webhooks", status: "pass", message: "Fine." }]);
  expect(watch.env).toEqual({});
  await watch.judge(process.cwd(), tests(true));
  expect(started).toHaveLength(2);
});

/** Books a bonus of `amount` for the person who asks, and each hour a job reads all people. */
const bonus = defineAddon({
  key: "bonus",
  name: "Bonus",
  baseUrl: "https://bonus.example",
  store: "sqlite",
  migrations: [
    {
      version: 1,
      statements: ["CREATE TABLE bonuses (workspace_id TEXT NOT NULL, expense_id TEXT NOT NULL)"],
    },
  ],
  actions: (action) => ({
    book: action({
      uses: ["expenses.create", "expenseCategories.list"],
      async handler(ctx) {
        const { amount } = ctx.body as { amount: number };
        const { categories } = await ctx.clockify.expenseCategories.list({});
        const expense = await ctx.clockify.expenses.create({
          userId: ctx.claims.user!,
          categoryId: categories![0]!.id!,
          date: "2026-11-02T00:00:00Z",
          amount,
          billable: false,
          notes: "Bonus",
        });
        await ctx.db!.run({
          sql: "INSERT INTO bonuses (workspace_id, expense_id) VALUES (?, ?)",
          params: [ctx.workspaceId, expense.id!],
        });
        return json({ id: expense.id });
      },
    }),
  }),
  jobs: {
    people: job({
      concurrency: "one-per-workspace",
      every: "hour",
      uses: ["users.list"],
      async run(ctx) {
        await listAll(ctx.clockify.users.list, { "include-roles": false });
      },
    }),
  },
});

it("sees what an add-on does in the tests of a project, and takes no answer of a test for Clockify's", async () => {
  const seen: Record<string, unknown>[] = [];
  onTestFinished(
    watchAddons({ Addon, redefineAddon }, ["users.list"], (row: Record<string, unknown>) =>
      seen.push(row),
    ),
  );
  const open = async (options: object = {}) => {
    const twin = await openTwin({
      addon: bonus,
      emulate: emulateAddon,
      emulator: { now: "2026-11-02T08:00:00.000Z" },
      database: async () => {
        const db = createSqliteDatabase(":memory:");
        return { db, close: () => db.close() };
      },
      ...options,
    });
    onTestFinished(() => twin.close());
    fillWorkspace(twin.clock, ["users.list", "expenseCategories.list"]);
    // Clockify takes the amount of an expense as money only where the category has no unit price.
    for (const category of twin.clock.state.expenseCategories as object[])
      Object.assign(category, { hasUnitPrice: false, priceInCents: 0, unit: "" });
    return twin;
  };
  const twin = await open();
  // 25.00 was meant.
  expect(
    await twin.call("/actions/book", { method: "POST", body: { amount: 2_500 } }),
  ).toMatchObject({ status: 200 });
  expect(await twin.runSchedules()).toMatchObject([{ job: "people", status: "succeeded" }]);
  await twin.clock.sendLifecycle("DELETED");
  const kinds = Object.groupBy(seen, ({ kind }) => String(kind));
  expect(kinds.write).toEqual([
    {
      kind: "write",
      operation: "expenses.create",
      money: { kind: "expense", amount: 250_000, currency: "USD" },
    },
  ]);
  expect(kinds.route).toContainEqual({ kind: "route", method: "POST", path: "/actions/book" });

  expect(kinds.job).toEqual([{ kind: "job", name: "people", calls: ["users.list"] }]);
  expect(kinds.list?.[0]).toEqual({ kind: "list", operation: "users.list" });
  expect(kinds.table).toContainEqual({ kind: "table", name: "bonuses" });

  seen.length = 0;
  const stubbed = await open({
    transport: async (request: Request, next: (request: Request) => Promise<Response>) =>
      request.method === "POST" ? Response.json({ id: "e1", total: 2_500 }) : next(request),
  });
  const answer = await stubbed.call("/actions/book", { method: "POST", body: { amount: 2_500 } });
  expect(answer.status).toBe(200);
  expect(seen.filter(({ kind }) => kind === "write")).toEqual([]);
});

it("hears the reason of a suite for a write that no run makes", async () => {
  const seen: Record<string, unknown>[] = [];
  onTestFinished(
    watchAddons({ Addon, redefineAddon }, [], (row: Record<string, unknown>) => seen.push(row)),
  );
  const reason = "Only a script of the team books.";
  const { untried } = await checkInvariants({
    addon: bonus,
    database: async () => {
      const db = createSqliteDatabase(":memory:");
      return { db, close: () => db.close() };
    },
    invariants: [],
    steps: [{ name: "nothing", run() {} }],
    runs: 1,
    untriedWrites: { "actions.book expenses.create": reason },
  });
  expect(untried).toEqual([]);
  expect(seen).toContainEqual({ kind: "untried", operation: "expenses.create", reason });
  // The jobs of the add-on are watched in a suite too.
  expect(seen).toContainEqual({ kind: "job", name: "people", calls: ["users.list"] });
});
