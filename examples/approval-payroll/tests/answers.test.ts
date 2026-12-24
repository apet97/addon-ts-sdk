import { existsSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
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
  const answersAt = (hour: number) =>
    everyAnswer(
      (transport) =>
        startTwin(t, { ...edgeWorkspace("2026-06-01", hour), transport }),
      request,
      { jobs: true },
    );
  const evening = await answersAt(18.5);
  t.assert.snapshot(evening);
  // At 08:30 the day is the same there and still the day before in UTC. A figure of "today" must be about the same day.
  const morning = await answersAt(8.5);
  t.assert.snapshot(
    isDeepStrictEqual(morning, evening)
      ? "the same at 08:30"
      : { "at 08:30": morning },
  );
}

test("page /components/payroll", (t) =>
  unchanged(t, { method: "PAGE", path: "/components/payroll" }));
test("page /settings", (t) =>
  unchanged(t, { method: "PAGE", path: "/settings" }));
test("POST /actions/save", (t) =>
  unchanged(t, { method: "POST", path: "/actions/save" }));
test("POST /actions/prepare", (t) =>
  unchanged(t, { method: "POST", path: "/actions/prepare" }));
test("POST /actions/approve", (t) =>
  unchanged(t, { method: "POST", path: "/actions/approve" }));
test("POST /actions/confirm", (t) =>
  unchanged(t, { method: "POST", path: "/actions/confirm" }));
test("POST /actions/retry", (t) =>
  unchanged(t, { method: "POST", path: "/actions/retry" }));
