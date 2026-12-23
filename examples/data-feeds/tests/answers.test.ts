import { existsSync } from "node:fs";
import { test, type TestContext } from "node:test";
import {
  edgeWorkspace,
  everyAnswer,
  type AnswerRequest,
} from "@apet97/clockify-addon-sdk/testing";
import { startTwin } from "./twin.js";

// What the owner and a member get in a workspace with an entry at the start of every day, a running timer, breaks,
// time off and a time zone far from UTC. npm run answers records it in tests/answers.test.ts.snapshot. From
// then on, a change of an answer fails. A recorded answer is not proven right: read it.
const recorded =
  existsSync(import.meta.filename + ".snapshot") ||
  process.execArgv.includes("--test-update-snapshots");

async function unchanged(t: TestContext, request: AnswerRequest) {
  if (!recorded) return t.skip("no recorded answers: run npm run answers");
  t.assert.snapshot(
    await everyAnswer(
      (transport) =>
        startTwin(t, { ...edgeWorkspace("2026-06-01"), transport }),
      request,
    ),
  );
}

test("page /components/feeds", (t) =>
  unchanged(t, { method: "PAGE", path: "/components/feeds" }));
test("POST /actions/create", (t) =>
  unchanged(t, { method: "POST", path: "/actions/create" }));
test("POST /actions/rotate", (t) =>
  unchanged(t, { method: "POST", path: "/actions/rotate" }));
test("POST /actions/revoke", (t) =>
  unchanged(t, { method: "POST", path: "/actions/revoke" }));
