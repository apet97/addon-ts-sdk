import assert from "node:assert/strict";
import { test } from "node:test";
import { event, open } from "./calendar.js";
import { startTwin } from "./twin.js";

// The answer of each route. The other tests check what the routes do.
const CALL = event("a@x", "Acme call", "20261207T090000", "20261207T100000");
const post = (body: object) => ({ method: "POST" as const, body: { ...body } });

test("page /components/calendar", async (t) => {
  const twin = await startTwin(t);
  for (const role of ["owner", "member"] as const) {
    const page = await twin.clock.sendComponent("/components/calendar", {
      role,
    });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Connect your calendar first/);
    assert.match(html, /No rules yet/);
  }
});

test("POST /actions/connect", async (t) => {
  const twin = await startTwin(t);
  const connect = (body: object) => twin.call("/actions/connect", post(body));
  const address = "https://calendar.example.com/a.ics";
  assert.deepEqual(await connect({}), {
    status: 200,
    body: { message: "Nothing changed." },
  });
  // The service answers with JSON, which is no calendar.
  twin.outside.answer = () => Response.json({ ok: true });
  assert.equal((await connect({ address })).status, 400);
  twin.outside.answer = () =>
    new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
  assert.deepEqual(await connect({ address }), {
    status: 200,
    body: { message: "Your calendar is connected." },
  });
  assert.equal(
    (await twin.anonymous("/actions/connect", { method: "POST" })).status,
    401,
  );
});

test("POST /actions/addRule and /actions/removeRule", async (t) => {
  const twin = await startTwin(t);
  const project = twin.clock.state.projects[0]?.id;
  assert.deepEqual(
    await twin.call("/actions/addRule", post({ keyword: "Stand-up", project })),
    { status: 200, body: { message: "Saved the rule stand up." } },
  );
  const remove = () =>
    twin.call("/actions/removeRule", post({ keyword: "stand up" }));
  assert.deepEqual(await remove(), {
    status: 200,
    body: { message: "Removed the rule stand up." },
  });
  assert.equal((await remove()).status, 404);
});

test("POST /actions/choose", async (t) => {
  const { twin } = await open(t, { calendar: [CALL] });
  const choose = (choice: string) =>
    twin.call(
      "/actions/choose",
      post({ event: '["a@x",""]', day: "2026-12-07", choice }),
    );
  for (const [choice, message] of [
    ["out", "Left out. The event stays out, also when it moves."],
    [
      "out",
      "This event has an entry already, or you left it out before. Nothing changed.",
    ],
    ["in", "The event is in the plan again. Nothing is written yet."],
    ["in", "Nothing changed."],
  ] as const)
    assert.deepEqual(await choose(choice), { status: 200, body: { message } });
});

test("POST /actions/accept", async (t) => {
  const { twin, page } = await open(t, { calendar: [CALL] });
  const { digest: plan } = await page();
  const accept = () =>
    twin.call(
      "/actions/accept",
      post({ day: "2026-12-09", span: "week", plan }),
    );
  assert.deepEqual(await accept(), {
    status: 200,
    body: { message: "Entries: 1 created." },
  });
  const { status, body } = await accept();
  assert.equal(status, 200);
  assert.match(JSON.stringify(body), /Nothing was written/);
});
