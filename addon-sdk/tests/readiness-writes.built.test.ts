import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

/** Books a bonus of 25.00 for a person whose key the caller has to know, so no example request books one. */
const spec = {
  specVersion: 2,
  key: "bonus",
  name: "Bonus",
  runtime: "node",
  store: "sqlite",
  minimalSubscriptionPlan: "PRO",
  actions: {
    book: {
      calledBy: "A script of the team calls it.",
      body: { key: "string", amount: "number" },
      uses: ["expenseCategories.list", "expenses.create"],
    },
  },
} as const;

const handler = handlerFile(
  "Action",
  "actions.book",
  `if (ctx.body.key !== "winter") return { id: "" };
  // first-page: The team has one category.
  const { categories } = await ctx.clockify.expenseCategories.list({});
  const { id } = await ctx.clockify.expenses.create({
    userId: ctx.claims.user,
    categoryId: categories[0]?.id ?? "",
    date: "2026-11-02T00:00:00Z",
    amount: ctx.body.amount,
    billable: false,
    notes: "Bonus",
  });
  return { id: id ?? "" };`,
);

/** A test of the project that books. `transport` can answer in the place of the twin. */
const booking = (transport = "") => `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("books a bonus", async (t) => {
  const twin = await startTwin(t, { ${transport} });
  twin.clock.state.expenseCategories = [
    { id: "0000000000000000000000c1", name: "Bonus", workspaceId: twin.clock.workspaceId, hasUnitPrice: false, priceInCents: 0, unit: "", archived: false },
  ];
  // The bonus is 25.00, and the test sends its cents.
  const body = { key: "winter", amount: 2_500 };
  assert.equal((await twin.call("/actions/book", { method: "POST", body })).status, 200);
});
`;

const check = async (test?: string) =>
  (
    await ready(spec, async (at) => {
      await writeFile(at("src/handlers/actions.book.ts"), handler);
      if (test) await writeFile(at("tests/book.test.ts"), test);
    })
  ).report;

it(
  "fails an add-on whose only write nobody saw, and names the money of one that only a test shows",
  async () => {
    const seen = ({ checks }: Awaited<ReturnType<typeof check>>) =>
      checks.find(({ id }) => id === "work.seen");
    const [never, stubbed, shown] = await Promise.all([
      check(),
      check(
        booking(
          `transport: async (request, next) =>
    request.method === "POST" ? Response.json({ id: "e1", total: 2_500 }) : next(request)`,
        ),
      ),
      check(booking()),
    ]);
    for (const report of [never, stubbed]) {
      expect(report.ready).toBe(false);
      expect(seen(report)).toMatchObject({
        status: "fail",
        message: expect.stringMatching(
          /no write to Clockify \(expenses\.create\)\. No test of the project showed such a write either\. /,
        ),
      });
    }
    expect(seen(shown)).toMatchObject({
      status: "pass",
      message: expect.stringContaining(
        "Only the project's own tests show writes to Clockify (expenses.create: 1 expense of 2,500.00 USD).",
      ),
    });
    expect(shown.checks.filter(({ status }) => status === "fail")).toEqual([]);
  },
  readinessTimeoutMs,
);
