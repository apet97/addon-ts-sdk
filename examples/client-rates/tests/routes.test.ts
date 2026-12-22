import assert from "node:assert/strict";
import { test } from "node:test";
import { startLab } from "./lab.js";

// What a person without rights gets from the page and from each action. The other tests press the buttons.
test("page /components/rates", async (t) => {
  const { clock } = await startLab(t);
  const page = await clock.sendComponent("/components/rates");
  assert.equal(page.status, 200);
  assert.match(
    await page.text(),
    /The add-on has not compared the projects yet\./,
  );
  const member = await clock.sendComponent("/components/rates", {
    role: "member",
  });
  assert.equal(member.status, 403);
});

for (const [path, body] of [
  [
    "/actions/save",
    { client: "x", person: "everybody", rate: 1, since: "2026-12-16" },
  ],
  ["/actions/remove", { client: "x", person: "everybody" }],
  ["/actions/use", { choice: "x" }],
] as const)
  test(`POST ${path}`, async (t) => {
    const twin = await startLab(t);
    const { status } = await twin.call(path, { method: "POST", body });
    assert.ok(status >= 400 && status < 500);
    const member = { method: "POST", body, role: "member" } as const;
    assert.equal((await twin.call(path, member)).status, 403);
    assert.equal((await twin.anonymous(path, { method: "POST" })).status, 401);
  });
