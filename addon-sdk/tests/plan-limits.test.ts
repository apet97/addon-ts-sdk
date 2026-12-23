import { describe, expect, it } from "vitest";
import { defineAddon, json, type CompiledAddon } from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  type InvariantReport,
  type InvariantWorld,
} from "../src/testing";
import { bareWorld } from "./bare-world";

/** A public project that is not billable. */
const PROJECT = "000000000000000000000a03";

const base = { key: "plan-limits", name: "Plan limits", baseUrl: "https://plans.example" };
/** Each action sends one request, and answers what Clockify said about it. */
const logsOn = (minimalSubscriptionPlan: "FREE" | "ENTERPRISE") =>
  defineAddon({
    ...base,
    minimalSubscriptionPlan,
    actions: (action) => ({
      send: action({
        uses: ["timeEntries.create"],
        async handler(ctx) {
          const { billable } = ctx.body as { billable: boolean };
          const body = { start: "2026-11-02T08:00:00Z", end: "2026-11-02T09:00:00Z", billable };
          return json(await status(ctx.clockify.timeEntries.create({ body })));
        },
      }),
    }),
  });
const logs = logsOn("FREE");
const hides = defineAddon({
  ...base,
  actions: (action) => ({
    send: action({
      uses: ["projects.update"],
      async handler(ctx) {
        const { isPublic } = ctx.body as { isPublic: boolean };
        const body = { name: "Site", isPublic, color: "#03A9F4", archived: false, billable: false };
        return json(await status(ctx.clockify.projects.update({ projectId: PROJECT, body })));
      },
    }),
  }),
});
const status = (sent: PromiseLike<unknown>) =>
  sent.then(
    () => ({ status: 200 }),
    (error: { statusCode?: number }) => ({ status: error.statusCode }),
  );

const suite = {
  ...bareWorld,
  runs: 1,
  length: 1,
  invariants: [
    { name: "a rule", check: (world: InvariantWorld) => void world.compared(1, "nothing") },
  ],
};
/** What the report says after one run on a plan in which the page sends this once and Clockify answers so. */
async function reportOf(addon: CompiledAddon, plan: string, body: object, answers: number) {
  const report = await checkInvariants({
    ...suite,
    addon,
    setting: { plan },
    steps: [
      {
        name: "the page sends it",
        async run(world) {
          const reply = await world.action("/actions/send", body);
          expect(await reply.json()).toEqual({ status: answers });
        },
      },
    ],
  });
  expect(report.failures).toEqual([]);
  return report;
}
/** The operations and plans of the limits that the report names for this. */
const limitsOf = ({ unreachedPlanLimits }: InvariantReport, words: string) =>
  unreachedPlanLimits
    .filter(({ needs }) => needs.includes(words))
    .map(({ operation, requiredPlan }) => `${operation} ${requiredPlan}`);

describe("the plan limits in the report of checkInvariants", () => {
  it("names each limit that no request of the add-on was refused for, and stays ok", async () => {
    const report = await reportOf(logs, "FREE", { billable: false }, 200);
    expect(limitsOf(report, "`billable: true`")).toEqual(["timeEntries.create BASIC"]);
    expect(report.ok).toBe(true);
    expect(formatInvariantReport(report)).toMatch(
      /^No run reached these plan limits: .*timeEntries\.create needs BASIC for .*`billable: true`.*minimalSubscriptionPlan\.$/m,
    );
  });

  it("does not name a limit that a run reached", async () => {
    const before = await reportOf(hides, "FREE", { isPublic: true }, 200);
    expect(limitsOf(before, "`isPublic: false`")).toEqual(["projects.update BASIC"]);
    const report = await reportOf(hides, "FREE", { isPublic: false }, 403);
    expect(limitsOf(report, "`isPublic: false`")).toEqual([]);
    expect(formatInvariantReport(report)).not.toContain("`isPublic: false`");
    // Another feature of the same plan is still open.
    expect(limitsOf(report, "a change of `billable`")).toEqual(["projects.update BASIC"]);
  });

  it("names it when the emulator had no measured refusal for the request", async () => {
    const report = await reportOf(logs, "FREE", { billable: true }, 501);
    expect(limitsOf(report, "`billable: true`")).toEqual(["timeEntries.create BASIC"]);
  });

  it("names it when the request came on a plan that has the feature", async () => {
    const report = await reportOf(logs, "PRO", { billable: true }, 200);
    expect(limitsOf(report, "`billable: true`")).toEqual(["timeEntries.create BASIC"]);
  });

  it("names nothing when the lowest plan of the add-on has all", async () => {
    const steps = [{ name: "nothing", run: () => undefined }];
    const report = await checkInvariants({ ...suite, addon: logsOn("ENTERPRISE"), steps });
    expect(report.unreachedPlanLimits).toEqual([]);
  });
});
