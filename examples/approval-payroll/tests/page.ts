import assert from "node:assert/strict";
import { MANAGER, WEEKS, type Lab } from "./lab.js";

const [WEEK] = WEEKS;
const HOUR = 3_600_000;

/**
 * Prepare and approve a week, then compare every field of the action answers and the Payroll page with an oracle
 * the add-on does not compute: Clockify's entries, the stored history and the calendar.
 */
export async function checkPage(world: Lab) {
  await world.configure();
  const prepared = await world.act(MANAGER, "/actions/prepare", {
    period: WEEK,
  });
  assert.deepEqual(prepared.body, {
    ok: true,
    stage: "preparing",
    message: `Preparing the week of ${WEEK}.`,
  });
  await world.idle();
  const open = (await world.period(WEEK))!;
  // As the page's form posts it: FormData gives each field as an array of strings.
  const approved = await world.act(MANAGER, "/actions/approve", {
    period: [WEEK],
    digest: [open.digest],
  });
  assert.deepEqual(approved.body, {
    ok: true,
    stage: "approved",
    message: "Approved.",
  });
  const html = await (
    await world.clock.sendComponent("/components/payroll", { user: MANAGER })
  ).text();
  // Hours from Clockify's own entries in the week, not from the add-on's lines.
  const from = Date.parse(`${WEEK}T00:00:00Z`);
  const seconds = world
    .entries()
    .filter(({ timeInterval }) => {
      const start = Date.parse(timeInterval.start);
      return start >= from && start < from + 7 * 24 * HOUR;
    })
    .reduce(
      (sum, { timeInterval }) =>
        sum + (Date.parse(timeInterval.end) - Date.parse(timeInterval.start)),
      0,
    );
  assert.equal(seconds, 51 * HOUR);
  assert.match(
    html,
    new RegExp(
      `<th scope="row">${WEEK}</th><td>${(seconds / HOUR).toFixed(2)}</td><td>Approved by ${MANAGER}\\. Waiting for payroll\\.</td>`,
    ),
  );
  assert.match(html, /<p>You are a manager\.<\/p>/);
  // The confirm form posts the week and the digest that the manager approved: checked one-choice fields, since the
  // page script leaves read-only and disabled fields out of the body.
  const confirm = html.match(
    new RegExp(`<form id="confirm${WEEK.replaceAll("-", "")}"[^]*?</form>`),
  )?.[0];
  assert.ok(confirm, "the confirm form is on the page");
  assert.match(
    confirm,
    new RegExp(
      `name="period" type="radio" value="${WEEK}" checked required[ >]`,
    ),
  );
  assert.match(
    confirm,
    new RegExp(
      `name="digest" type="radio" value="${open.digest}" checked required[ >]`,
    ),
  );
  assert.doesNotMatch(confirm, /readonly|disabled/);
  assert.doesNotMatch(html, / readonly[ >]/);
  // The prepare form suggests the last Monday whose week has ended.
  const today = new Date();
  const monday = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 7,
  );
  assert.match(
    html,
    new RegExp(
      `name="period" type="text" value="${new Date(monday).toISOString().slice(0, 10)}"`,
    ),
  );
  // Who did what, newest first, one line per history item.
  const items = [
    ...html.matchAll(/<li>[^<]*: week ([\d-]+), (\S+) by (\w+)<\/li>/g),
  ].map(([, week, event, by]) => `${week} ${event} ${by}`);
  assert.deepEqual(items, [
    `${WEEK} approved ${MANAGER}`,
    `${WEEK} prepared system`,
    `${WEEK} prepare ${MANAGER}`,
  ]);
}
