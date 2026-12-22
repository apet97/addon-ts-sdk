import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimitError } from "@apet97/clockify115-sdk/errors";
import { clockifyDestination, type EntryBody } from "../src/lib/clockify.js";

const body: EntryBody = {
  userId: "u1",
  start: "2026-11-02T09:00:00Z",
  end: "2026-11-02T10:00:00Z",
  description: "marker",
} as EntryBody;

function client(answers: (() => Promise<{ id: string }>)[]) {
  let sends = 0;
  const createForUser = async () =>
    answers[Math.min(sends++, answers.length - 1)]!();
  const destination = clockifyDestination({
    timeEntries: { createForUser },
    projects: {},
  } as unknown as Parameters<typeof clockifyDestination>[0]);
  return { destination, sends: () => sends };
}

/** Clockify's own rate-limit refusal, which it answers before applying the write. Retry-After 0 keeps the test fast. */
const refusal = (message: string) => () =>
  Promise.reject(
    new RateLimitError({
      statusCode: 429,
      body: { message, code: 429 },
      rawResponse: new Response(null, {
        status: 429,
        headers: { "Retry-After": "0" },
      }),
    }),
  );

test("a create Clockify refused for its own rate limit is sent again and lands once", async () => {
  const { destination, sends } = client([
    refusal("Too many requests!"),
    refusal("Too many requests"),
    async () => ({ id: "e1" }),
  ]);
  const outcome = await destination.createEntry(body);
  assert.deepEqual(outcome, { status: "created", value: { id: "e1" } });
  assert.equal(sends(), 3);
});

test("a create refused on every send is a rate-limit refusal; a proxy's 429 is never resent", async () => {
  const refused = client([refusal("Too many requests!")]);
  const outcome = await refused.destination.createEntry(body);
  assert.equal(outcome.status, "refused");
  assert.equal(outcome.reason.kind, "rate-limited");
  assert.equal(refused.sends(), 11);

  const proxy = client([refusal("Rate exceeded")]);
  const uncertain = await proxy.destination.createEntry(body);
  assert.equal(uncertain.status, "possibly-committed");
  assert.equal(proxy.sends(), 1);
});

test("an aborted job signal ends the pause before a resend", async () => {
  const { destination, sends } = client([refusal("Too many requests!")]);
  const outcome = await destination.createEntry(body, AbortSignal.abort());
  assert.equal(outcome.status, "refused");
  assert.equal(sends(), 1);
});

test("a member rate Clockify refused for its own rate limit is sent again and lands once", async () => {
  const sent: string[] = [];
  const answer = (kind: string) => async (request: { since?: string }) => {
    assert.equal(request.since, "2026-12-01T09:00:00Z");
    sent.push(kind);
    if (sent.filter((name) => name === kind).length === 1)
      return refusal("Too many requests!")();
    return {};
  };
  const destination = clockifyDestination({
    timeEntries: {},
    projects: {
      updateUserHourlyRate: answer("hourly"),
      updateUserCostRate: answer("cost"),
    },
  } as unknown as Parameters<typeof clockifyDestination>[0]);
  await destination.setMemberRates("p1", "u1", {
    hourlyCents: 5000,
    costCents: 2000,
    since: "2026-12-01T09:00:00Z",
  });
  assert.deepEqual(sent, ["hourly", "hourly", "cost", "cost"]);
});

test("the read-back of an uncertain create finds only the finished entry of its own row", async () => {
  const near = (id: string, start: string, end: string | null) => ({
    id,
    userId: "u1",
    description: "marker",
    timeInterval: { start, end },
  });
  const search = (...entries: ReturnType<typeof near>[]) =>
    clockifyDestination({
      timeEntries: {
        listForUser: async ({ page = 1 }: { page?: number }) =>
          page === 1 ? entries : [],
      },
      projects: {},
    } as unknown as Parameters<typeof clockifyDestination>[0]).findEntry(body);
  const running = near("running", body.start, null);
  // It starts as the one-second window of the search ends.
  const later = near("later", "2026-11-02T09:00:01Z", body.end);
  assert.equal(await search(running, later), undefined);
  assert.deepEqual(
    await search(running, later, near("e1", body.start, body.end)),
    { id: "e1" },
  );
});

test("the read-back of one person's create does not take the same entry of another person", async () => {
  const destination = clockifyDestination({
    timeEntries: {
      listForUser: async ({ userId }: { userId: string }) =>
        userId === "u2"
          ? [
              {
                id: "other",
                userId,
                description: "marker",
                timeInterval: { start: body.start, end: body.end },
              },
            ]
          : [],
    },
    projects: {},
  } as unknown as Parameters<typeof clockifyDestination>[0]);
  assert.deepEqual(await destination.findEntry({ ...body, userId: "u2" }), {
    id: "other",
  });
  assert.equal(await destination.findEntry(body), undefined);
});
