import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimitError } from "@apet97/clockify115-sdk/errors";
import { apply } from "../src/lib/requests.js";

/** Clockify's own rate-limit refusal, which it answers before applying the write. Retry-After 0 keeps the test fast. */
const refusal = (message: string) =>
  new RateLimitError({
    statusCode: 429,
    body: { message, code: 429 },
    rawResponse: new Response(null, {
      status: 429,
      headers: { "Retry-After": "0" },
    }),
  });

function writer(answers: (Error | undefined)[]) {
  let sends = 0;
  const clockify = {
    approvals: {
      updateStatus: async () => {
        const answer = answers[Math.min(sends++, answers.length - 1)];
        if (answer) throw answer;
        return {};
      },
    },
  } as unknown as Parameters<typeof apply>[0];
  return { clockify, sends: () => sends };
}

test("a decision Clockify refused for its own rate limit is sent again and applied", async () => {
  const { clockify, sends } = writer([
    refusal("Too many requests!"),
    undefined,
  ]);
  assert.equal(await apply(clockify, "r1", "APPROVED", "ok"), "applied");
  assert.equal(sends(), 2);
});

test("a proxy's 429 is never resent and leaves the decision unconfirmed", async () => {
  const { clockify, sends } = writer([refusal("Rate exceeded"), undefined]);
  assert.equal(await apply(clockify, "r1", "APPROVED", "ok"), "unconfirmed");
  assert.equal(sends(), 1);
});

test("a refusal whose pause would pass the deadline ends the resends", async () => {
  const slow = new RateLimitError({
    statusCode: 429,
    body: { message: "Too many requests!", code: 429 },
    rawResponse: new Response(null, {
      status: 429,
      headers: { "Retry-After": "30" },
    }),
  });
  const { clockify, sends } = writer([slow, undefined]);
  const started = Date.now();
  assert.equal(
    await apply(clockify, "r1", "APPROVED", "ok", Date.now() + 5_000),
    "unconfirmed",
  );
  assert.equal(sends(), 1);
  assert.ok(Date.now() - started < 5_000);
});
