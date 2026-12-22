import { createClockifyClient } from "@apet97/clockify115-sdk";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";
import { describe, expect, it } from "vitest";

const CHANGE = "2026-02-01T14:00:00Z";

/**
 * The scene of the question `money.rateSince`: a person's rate on a project is 50 USD an hour. The person logs time on
 * 20 January and on the morning of 1 February. At 14:00 the add-on sets 60 USD, and then the person adds time for
 * 10 January. The answer is the rate of each of the three entries.
 */
async function ratesAfter(since?: string) {
  const local = createClockifyEmulator({ rateLimit: false, now: CHANGE });
  const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch }).workspace(
    local.workspaceId,
  );
  const projectId = String(local.state.projects.find((project) => project.public)?.id);
  const rate = { projectId, userId: local.userId };
  const log = (day: string) =>
    ws.timeEntries.create({
      start: `${day}T08:00:00Z`,
      end: `${day}T10:00:00Z`,
      projectId,
      billable: true,
    });
  await ws.projects.updateUserHourlyRate({ ...rate, amount: 5000 });
  const entries = [await log("2026-01-20"), await log("2026-02-01")];
  await ws.projects.updateUserHourlyRate({ ...rate, amount: 6000, ...(since && { since }) });
  entries.push(await log("2026-01-10"));
  return entries.map(({ id }) => {
    const entry = local.state.entries.find((row) => row.id === id);
    return (entry as { hourlyRate?: { amount: number } }).hourlyRate?.amount;
  });
}

// A person approves a proposal with these sentences, so each has to be what Clockify does.
describe("the day from which a new rate counts", () => {
  it("is the moment of the change when the add-on sends it: the same morning keeps its rate", async () => {
    expect(await ratesAfter(CHANGE)).toEqual([5000, 5000, 6000]);
  });

  it("is the whole day of the change when the add-on sends no moment", async () => {
    expect(await ratesAfter()).toEqual([5000, 6000, 6000]);
  });

  it("can be in the past, and time that is added later has the new rate also for a day before it", async () => {
    expect(await ratesAfter("2026-01-16T00:00:00Z")).toEqual([6000, 6000, 6000]);
    expect(await ratesAfter("2026-01-25T00:00:00Z")).toEqual([5000, 6000, 6000]);
  });
});
