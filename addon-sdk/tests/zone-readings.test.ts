import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");

/** What the check says about jobs with this code, when a day belongs to the person who logged the time. */
async function checked(jobs: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "zone-readings-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "zone-readings",
      name: "Zone readings",
      description: "Adds up the days of each person.",
      runtime: "node",
      store: "sqlite",
      jobs: Object.fromEntries(Object.keys(jobs).map((id) => [id, { every: "hour" }])),
      decisions: { "period.timeZone": { choice: "user", by: "answered" } },
    } as never,
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  for (const [id, code] of Object.entries(jobs))
    await writeFile(
      join(directory, `src/handlers/jobs.${id}.ts`),
      `import { dayWindow, type WorkingPerson } from "@apet97/clockify-addon-sdk/define";
import { localPeriod, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { JobHandler } from "../generated/handlers.js";
type Window = { readonly start: string; readonly end: string };
const read = (window: Window) => window;
const day = "2026-01-12";
const handler: JobHandler<"jobs.${id}"> = async () => {
${code}
};
export default handler;
void [dayWindow, startOfDayIn, localPeriod, read, day];
`,
    );
  const { findings, escapes } = await checkAddonScopes({ directory });
  const about = ({ code }: { code: string }) => code === "E_DECISION_CONTRADICTED";
  return { findings: findings.filter(about), escapes: escapes.filter(about) };
}

it("takes a window in a fixed zone as a contradiction, not the dates of one, and accepts a wide window with a reason", async () => {
  const refused = {
    bounds: `  const week = localPeriod(day, { timeZone: "UTC", period: "week" });
  read({ start: week.start, end: week.end });`,
    whole: `  const week = localPeriod(day, { timeZone: "UTC", period: "week" });
  read(week);`,
    shorthand: `  const week = localPeriod(day, { timeZone: "UTC", period: "week" });
  return { from: week.from, week };`,
    taken: `  const { from, start } = localPeriod(day, { timeZone: "UTC", period: "week" });
  return { from, start };`,
    named: `  const timeZone = "UTC";
  read(localPeriod(day, { timeZone, period: "week" }));`,
    direct: `  read(dayWindow(day, day, "UTC"));`,
    noReason: `  // wide-window:
  read(dayWindow("2026-01-11", "2026-01-13", "UTC"));`,
  };
  const accepted = {
    from: `  return localPeriod(day, { timeZone: "UTC", period: "week", weekStart: "MONDAY" }).from;`,
    // The author gives a WorkingPerson its zone, here from the profile of the person.
    person: `  const person: WorkingPerson = { timeZone: ["Europe/Belgrade"][0] ?? "UTC", workingDays: ["MONDAY"] };
  const { timeZone } = person;
  return [read(dayWindow(day, day, person.timeZone)), read(dayWindow(day, day, timeZone))];`,
    short: `  const person: WorkingPerson = { timeZone: ["Europe/Belgrade"][0] ?? "UTC", workingDays: ["MONDAY"] };
  const { timeZone } = person;
  return read(localPeriod(day, { timeZone, period: "week" }));`,
    names: `  const { from, through: last } = localPeriod(day, { timeZone: "UTC", period: "week" });
  return [from, last];`,
    text: `  const week = localPeriod(day, { timeZone: "UTC", period: "week" });
  return \`\${week.from} to \${week.through}\`;`,
    wide: `  // wide-window: a day more on each side holds every zone, and dayIn gives each entry its day in the person's zone
  read(dayWindow("2026-01-11", "2026-01-13", "UTC"));
  // wide-window: the same for one bound
  return startOfDayIn("2026-01-11", "UTC");`,
  };
  const { findings, escapes } = await checked({ ...refused, ...accepted });
  expect(findings.map(({ item }) => item)).toEqual(Object.keys(refused).map((id) => `jobs.${id}`));
  const messages = findings.map(({ message }) => message);
  for (const message of messages) expect(message).toContain("// wide-window: <reason>");
  expect(messages.at(-1)).toContain("The wide-window comment above gives no reason.");
  expect(escapes.map(({ item, at, reason }) => [item, at, reason])).toEqual([
    [
      "jobs.wide",
      "src/handlers/jobs.wide.ts:9",
      "a day more on each side holds every zone, and dayIn gives each entry its day in the person's zone",
    ],
    ["jobs.wide", "src/handlers/jobs.wide.ts:11", "the same for one bound"],
  ]);
}, 300_000);
