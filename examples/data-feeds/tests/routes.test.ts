import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// Each test starts the add-on against the local Clockify emulator and calls a view or action the
// way Clockify's page does, with a signed token. Run them with npm test. A failing handler prints a
// [clockify-addon] line with the cause.
test("POST /actions/create", async (t) => {
  const twin = await startTwin(t);
  // Seed what the handler reads first, as a workspace user, for example:
  //   const tag = (await twin.user("POST", "/tags", {name:"Example"})).body;
  //   const project = (await twin.user("POST", "/projects", {name:"Example"})).body;
  const { status, body } = await twin.call("/actions/create", {
    method: "POST",
    body: {},
  });
  assert.ok(status < 500, "answered " + status + " " + JSON.stringify(body));
  // Then check the exact reply and the workspace, for example:
  //   assert.equal(status, 200); assert.deepEqual(body, {...});
  //   assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
  // and the failures: an unknown ID answers 404, and Clockify's own "doesn't belong" 400 becomes 404 too.
  assert.equal(
    (
      await twin.call("/actions/create", {
        method: "POST",
        body: {},
        role: "member",
      })
    ).status,
    403,
  );
  assert.equal(
    (await twin.anonymous("/actions/create", { method: "POST" })).status,
    401,
  );
});

test("POST /actions/rotate", async (t) => {
  const twin = await startTwin(t);
  // Seed what the handler reads first, as a workspace user, for example:
  //   const tag = (await twin.user("POST", "/tags", {name:"Example"})).body;
  //   const project = (await twin.user("POST", "/projects", {name:"Example"})).body;
  const { status, body } = await twin.call("/actions/rotate", {
    method: "POST",
    body: {},
  });
  assert.ok(status < 500, "answered " + status + " " + JSON.stringify(body));
  // Then check the exact reply and the workspace, for example:
  //   assert.equal(status, 200); assert.deepEqual(body, {...});
  //   assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
  // and the failures: an unknown ID answers 404, and Clockify's own "doesn't belong" 400 becomes 404 too.
  assert.equal(
    (
      await twin.call("/actions/rotate", {
        method: "POST",
        body: {},
        role: "member",
      })
    ).status,
    403,
  );
  assert.equal(
    (await twin.anonymous("/actions/rotate", { method: "POST" })).status,
    401,
  );
});

test("POST /actions/revoke", async (t) => {
  const twin = await startTwin(t);
  // Seed what the handler reads first, as a workspace user, for example:
  //   const tag = (await twin.user("POST", "/tags", {name:"Example"})).body;
  //   const project = (await twin.user("POST", "/projects", {name:"Example"})).body;
  const { status, body } = await twin.call("/actions/revoke", {
    method: "POST",
    body: {},
  });
  assert.ok(status < 500, "answered " + status + " " + JSON.stringify(body));
  // Then check the exact reply and the workspace, for example:
  //   assert.equal(status, 200); assert.deepEqual(body, {...});
  //   assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
  // and the failures: an unknown ID answers 404, and Clockify's own "doesn't belong" 400 becomes 404 too.
  assert.equal(
    (
      await twin.call("/actions/revoke", {
        method: "POST",
        body: {},
        role: "member",
      })
    ).status,
    403,
  );
  assert.equal(
    (await twin.anonymous("/actions/revoke", { method: "POST" })).status,
    401,
  );
});
