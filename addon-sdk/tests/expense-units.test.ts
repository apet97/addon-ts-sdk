import { describe, expect, it } from "vitest";
import { jobFindings } from "./job-findings";

/** Gives the findings about the amount of an expense in a job with this code. */
const addon = () =>
  jobFindings(
    "E_EXPENSE_UNITS",
    ["expenses.create", "expenses.get", "expenses.update"],
    `import { round, writeOnce } from "@apet97/clockify-addon-sdk/define";
import { expenseAmountToWire, toMajor, toMinor } from "@apet97/clockify115-sdk/money";
import { expenseUpdate } from "@apet97/clockify115-sdk/updates";`,
    `  const [categoryId, expenseId, userId] = ["5eed00000000000000000001", "5eed00000000000000000002", "5eed00000000000000000003"];
  const date = "2026-12-15T00:00:00Z";
  const expense = await ctx.clockify.expenses.get({ expenseId });
  const [allowance, days, late] = [Number(expense.notes), 2, ctx.now() > Date.parse(date)];`,
  );

const book = (amount: string) =>
  `await ctx.clockify.expenses.create({ body: { amount: ${amount}, categoryId, date, userId } });`;
const change = (changes: string) =>
  `await ctx.clockify.expenses.update({ expenseId, body: expenseUpdate.body(expense, ${changes}) });`;

describe("the check of the amount of an expense", { timeout: 300_000 }, () => {
  it("rejects an amount that the code turns into minor units, and names the unit", async () => {
    const report = await addon();
    const { findings } = await report(book("Math.round(allowance * 100)"));
    expect(findings).toEqual([
      {
        code: "E_EXPENSE_UNITS",
        item: "jobs.sync",
        operation: "expenses.create",
        at: "src/handlers/jobs.sync.ts:12",
        message:
          "jobs.sync multiplies the amount of expenses.create by 100 at src/handlers/jobs.sync.ts:12. Clockify takes this " +
          "amount in major units, 12.5 for 12.50. If the 100 makes minor units of it, the expense becomes 100 times too " +
          "high: send the amount without it. If the 100 is a price or a number of units, it is right: write a " +
          "// expense-units: <reason> comment above the line.",
      },
    ]);
    for (const [wrong, lib] of [
      [book("100 * allowance")],
      [book("late ? 0 : allowance * 100")],
      [book("round(allowance * 100)")],
      [book("expenseAmountToWire(allowance * 100)")],
      [book('toMinor(allowance, "major")')],
      [change("{ amount: allowance * 100 }")],
      // The factor has a name, and the product becomes a text and a number again.
      [`const CENTS_PER_UNIT = 100;\n  ${book("Math.round(allowance * CENTS_PER_UNIT)")}`],
      [
        book("inCents(allowance, 100)"),
        "const inCents = (value: number, by: number) => value * by;",
      ],
      [book("Number((allowance * 100).toFixed(0))")],
      [book("+(allowance * 100).toFixed(0)")],
      [book("Math.max(0, allowance * 100)")],
      // The same mistake through a name, a function of the project, a spread and a write that is sent again.
      [`const cents = Math.round(allowance * 100);\n  ${book("cents")}`],
      [book("inCents(allowance)"), "const inCents = (value: number) => Math.round(value * 100);"],
      [
        `const paid = { amount: allowance * 100, categoryId };
  await writeOnce(() => ctx.clockify.expenses.create({ body: { ...paid, date, userId } }));`,
      ],
    ] as const)
      expect((await report(wrong, lib)).findings, wrong).toHaveLength(1);
  });

  it("accepts an amount in major units, also one that is rounded to minor units", async () => {
    const report = await addon();
    for (const right of [
      book("allowance"),
      book("allowance * days"),
      book("round(allowance * 1.2, 2)"),
      book("Math.round(allowance * 100) / 100"),
      book("Number(allowance.toFixed(2))"),
      `const HOURS_PER_DAY = 8;\n  ${book("allowance * HOURS_PER_DAY")}`,
      `const CENTS_PER_UNIT = 100;\n  ${book("Math.round(allowance * CENTS_PER_UNIT) / CENTS_PER_UNIT")}`,
      `const cents = Math.round(allowance * 100);\n  ${book("cents / 100")}`,
      book("expenseAmountToWire(allowance)"),
      `const cents = toMinor(allowance, "major");\n  ${book("toMajor(cents)")}`,
      change("{ amount: allowance }"),
      change("{ notes: String(allowance * 100) }"),
    ])
      expect((await report(right)).findings, right).toEqual([]);
  });

  it("accepts the factor under a comment with a reason, and lists it", async () => {
    const report = await addon();
    const allowanceOf = (comment: string) => `${comment}\n  ${book("days * 100")}`;
    const accepted = await report(
      allowanceOf("// expense-units: the travel allowance is 100.00 a day"),
    );
    expect(accepted.findings).toEqual([]);
    expect(accepted.escapes).toEqual([
      expect.objectContaining({
        operation: "expenses.create",
        reason: "the travel allowance is 100.00 a day",
      }),
    ]);
    const { findings } = await report(allowanceOf("// expense-units:"));
    expect(findings[0]?.message).toContain("The expense-units comment above gives no reason.");
  });
});
