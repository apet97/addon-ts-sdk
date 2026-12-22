import { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import { describe, expect, it } from "vitest";
import { defineAddon, json, webhook, type HandlerResponse } from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_EVENTS_TAKEN,
  type CheckInvariantsOptions,
  type InvariantWorld,
} from "../src/testing";
import { bareWorld } from "./bare-world";

const EVENT = "NEW_TIME_ENTRY";
const newEntry = {
  name: "a person adds an entry",
  async run(world: InvariantWorld) {
    const response = await world.userFetch()(
      `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
      {
        method: "POST",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify({
          start: "2026-01-05T08:00:00Z",
          end: "2026-01-05T09:00:00Z",
          description: "Support",
        }),
      },
    );
    if (!response.ok) throw new Error(`The entry returned ${response.status}.`);
  },
};
/** A reader that does not know a form of the event which Clockify sends. */
const cannotRead = {
  decodeWebhookPayload: ((event, ...rest) =>
    event === EVENT
      ? { ok: false, reason: "invalid-payload", message: "Invalid payload" }
      : decodeWebhookPayload(event, ...rest)) as typeof decodeWebhookPayload<typeof EVENT>,
} as CheckInvariantsOptions["env"];

/** One run in which the steps happen, for an add-on that hears of new entries. */
const check = (
  steps: CheckInvariantsOptions["steps"],
  handler: () => HandlerResponse = () => undefined,
  env?: CheckInvariantsOptions["env"],
) =>
  checkInvariants({
    addon: defineAddon({
      key: "listener",
      name: "Listener",
      baseUrl: "https://listener.example",
      store: "sqlite",
      webhooks: { entries: webhook({ events: EVENT, handler }) },
    }),
    ...bareWorld,
    env,
    steps,
    invariants: [],
    runs: 1,
    length: 1,
  });

describe("an event of Clockify that the add-on refuses", { timeout: 60_000 }, () => {
  it("fails the run with the event, the reason and how often Clockify sent it", async () => {
    const { ok, failures } = await check([newEntry], undefined, cannotRead);
    expect(ok).toBe(false);
    expect(failures).toMatchObject([{ invariant: INVARIANT_EVENTS_TAKEN, phase: "step" }]);
    expect(failures[0]!.message).toMatch(
      /^The add-on refused NEW_TIME_ENTRY with HTTP 400\. .*Invalid payload\. Clockify sent the event \d+ times, so/,
    );
  });

  it("fails also when the handler of the author refuses it each time", async () => {
    const { failures } = await check([newEntry], () => json({}, 422));
    expect(failures).toMatchObject([
      {
        invariant: INVARIANT_EVENTS_TAKEN,
        message: expect.stringContaining("NEW_TIME_ENTRY with HTTP 422"),
      },
    ]);
  });

  it.each([404, 429, 500])("is no failure when it takes the event after a %i", async (status) => {
    let deliveries = 0;
    const report = await check([newEntry], () => (deliveries++ ? undefined : json({}, status)));
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(deliveries).toBeGreaterThan(1);
  });

  it("is no failure when the test sends a broken event on purpose", async () => {
    let answer = 0;
    const report = await check([
      {
        name: "somebody sends half an entry",
        async run(world) {
          answer = (await world.clock.sendWebhook(EVENT, { id: 1 })).status;
        },
      },
    ]);
    expect(answer).toBe(401);
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it.each([
    [
      "switched off",
      (world: InvariantWorld) =>
        world.clock.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" }),
    ],
    ["removed", (world: InvariantWorld) => world.clock.sendLifecycle("DELETED")],
  ])(
    "is no failure when the add-on is %s before Clockify sends it again",
    async (_state, change) => {
      let deliveries = 0;
      const report = await check(
        [
          {
            name: "a person adds an entry, and the add-on goes",
            async run(world) {
              await newEntry.run(world);
              await change(world);
            },
          },
        ],
        () => {
          deliveries++;
          return json({}, 500);
        },
      );
      expect(report.ok, formatInvariantReport(report)).toBe(true);
      expect(deliveries).toBe(1);
    },
  );
});
