import assert from "node:assert/strict";
import { test } from "node:test";
import { id, person, startOffice } from "./office.js";

const post = (body: object) => ({ method: "POST", body }) as const;

test("only admins reach the tab and its actions", async (t) => {
  const { call, anonymous } = await startOffice(t, {});
  for (const [method, path] of [
    ["GET", "/components/reminders"],
    ["POST", "/actions/switch"],
    ["POST", "/actions/connect"],
  ] as const) {
    assert.equal(
      (await call(path, { method, role: "member" })).status,
      403,
      path,
    );
    assert.equal((await anonymous(path, { method })).status, 401, path);
  }
});

test("Slack checks a token before the add-on keeps it, and no page shows it", async (t) => {
  const { call, tab, slack } = await startOffice(t, { token: false });
  slack.token = "xoxb-good";
  const refused = await call("/actions/connect", post({ token: "xoxb-bad" }));
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(JSON.stringify(refused.body), /Slack answered invalid_auth\./);
  assert.match((await tab()).text, /Slack is not connected/);
  assert.equal(
    (await call("/actions/connect", post({ token: " xoxb-good " }))).status,
    200,
  );
  const { text, markup } = await tab();
  assert.doesNotMatch(text, /Slack is not connected|to the saved token/);
  assert.ok(!markup.includes("xoxb-good"));
  // Somebody revokes the token in Slack. The tab says so at the next opening, and not only on a Monday.
  slack.token = "xoxb-new";
  assert.match(
    (await tab()).text,
    /Slack answered invalid_auth to the saved token/,
  );
  const cleared = await call("/actions/connect", post({ "token:clear": true }));
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.match((await tab()).text, /Slack is not connected/);
});

test("an admin switches a person off and on again", async (t) => {
  const { call, clock, tab } = await startOffice(t, {
    seed: { users: [person(1), person(2, { name: "Person 1" })] },
  });
  const key = "Monday 2026-12-21 Person 1 (person1@example.com)";
  for (const [reminders, reason] of [
    ["off", "Switched off by an admin"],
    ["on", undefined],
  ] as const) {
    const { status, body } = await call(
      "/actions/switch",
      post({ person: id(1), reminders }),
    );
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal((await tab()).reasons[key], reason);
  }
  // The form offers everybody, also the last person of the list.
  for (const user of clock.state.users) {
    const on = post({ person: user.id, reminders: "on" });
    assert.equal((await call("/actions/switch", on)).status, 200, user.id);
  }
  for (const body of [
    { person: "nobody", reminders: "off" },
    { person: id(1), reminders: "perhaps" },
    {},
  ])
    assert.equal(
      (await call("/actions/switch", post(body))).status,
      400,
      JSON.stringify(body),
    );
});
