import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  approveAddon,
  checkPlantedBugs,
  plantedLines,
  proposeAddon,
  type PlantedReport,
} from "create-clockify-addon";
import { handler, lazyInvariants, lazyProject } from "./lazy-addon";

// It only has to catch a hang: each of two checks tries more than 20 bugs, beside other tests that do the same.
const runTimeoutMs = 1_200_000;
/** The number of bugs in the add-on's own code that a report names. */
const codeBugs = (report: PlantedReport) =>
  [...report.missed, ...report.unseen].filter(({ kind }) => kind === "code").length;

const strongCheck = `
        const users = body.users as { userId: string; hours: number }[];
        const monday = lastMonday(world.now());
        const entries = world.clock.state.entries as unknown as {
          userId: string;
          timeInterval: { start: string; end: string | null };
        }[];
        const seconds = (userId: string) =>
          entries.flatMap((entry) => {
            const { start, end } = entry.timeInterval;
            const at = Date.parse(start);
            return entry.userId === userId && end && at >= monday && at < monday + 7 * DAY
              ? [(Date.parse(end) - at) / 1000]
              : [];
          });
        const right = {
          from: new Date(monday).toISOString().slice(0, 10),
          // A week can be empty: checkInvariants moves the clock, also past the last entry.
          longest: Math.max(0, ...users.flatMap(({ userId }) => seconds(userId))),
          users: users.map(({ userId }) => ({
            userId,
            hours: seconds(userId).reduce((sum, length) => sum + length, 0) / 3600,
          })),
        };
        const shown = JSON.stringify(body);
        if (shown !== JSON.stringify(right)) return \`The view shows \${shown}.\`;
`;

describe("the audit's lazy invariant", { timeout: runTimeoutMs }, () => {
  let directory: string;
  let report: PlantedReport;

  beforeAll(async () => {
    directory = await lazyProject({ "views.lastWeek": handler });
    report = await checkPlantedBugs({ directory });
  }, runTimeoutMs);
  afterAll(() => rm(directory, { recursive: true, force: true }));

  const missed = (from: PlantedReport, bug: RegExp) =>
    from.missed.filter((item) => bug.test(item.bug));

  it("is reported for hours that are always 0, with the place and the hours that somebody would see", () => {
    expect(report.ok).toBe(false);
    const [zero] = missed(report, /3600` is always 0/);
    expect(zero.places).toEqual(["src/handlers/views.lastWeek.ts:39"]);
    expect(zero.difference?.what).toBe("GET /api/last-week answered 200");
    expect(zero.difference?.is).toContain('"hours":0');
    expect(plantedLines(report).join("\n")).toMatch(
      /^warning E_PLANTED_BUG src\/handlers\/views\.lastWeek\.ts:39: .* is always 0\. With it, GET \/api\/last-week answered 200: .* Compare the number with one that the test works out itself\.$/m,
    );
  });

  it("is reported for the wrong week, in the kit's helper and in the add-on's own arithmetic", () => {
    expect(missed(report, /^timeEntriesIn reads the period one week early/)).toHaveLength(1);
    expect(missed(report, /^`Date\.parse\(thisWeek\.start\) - DAY` is/)).toHaveLength(1);
  });

  it("is reported for an entry at the very end of the week, which only the world of the invariants has", () => {
    expect(
      missed(report, /^timeEntriesIn takes an entry that starts exactly when the period ends/),
    ).toMatchObject([{ difference: { what: "GET /api/last-week answered 200" } }]);
  });

  it("is not reported for a change that nobody can see", () => {
    // \`seconds >= longest ? seconds : longest\` gives the same number for every pair.
    expect(missed(report, /seconds > longest/)).toEqual([]);
    expect(report.unseen.map(({ bug }) => bug)).toContainEqual(
      expect.stringContaining("`seconds > longest` is `seconds >= longest`"),
    );
  });

  it("tries only the helper bugs that the add-on's code can meet", () => {
    const tried = [...report.missed, ...report.unseen].map(({ bug }) => bug).join("\n");
    // The week is read in UTC on purpose, and the add-on calls neither listAll nor startOfDayIn.
    expect(tried).not.toMatch(/localPeriod reads the period in UTC|listAll|startOfDayIn/);
    expect(codeBugs(report)).toBeLessThanOrEqual(20);
  });

  it("leaves no copy behind", async () => {
    expect((await readdir(directory)).filter((name) => name.startsWith(".planted"))).toEqual([]);
  });

  it("is quiet about those bugs once the invariant compares the hours, also in the workflow's verify", async () => {
    await writeFile(
      join(directory, "workflow/invariants.ts"),
      lazyInvariants.replace("/* the strong check */", strongCheck),
    );
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "the test", unattended: true });
    // That verify runs the invariants itself, and sets this so that the project's own test of them skips.
    vi.stubEnv("CLOCKIFY_WORKFLOW_RUNS_INVARIANTS", "1");
    onTestFinished(() => void vi.unstubAllEnvs());
    const strong = await checkPlantedBugs({ directory });
    // A test that fails without a bug takes no part, and then each bug looks missed.
    expect(strong.skipped).toEqual([]);
    expect(missed(strong, /always 0|one (?:day|week) early|Date\.parse|end of the list/)).toEqual(
      [],
    );
    expect(strong.noticed).toBeGreaterThan(report.noticed);
  });
});
