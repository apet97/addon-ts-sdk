// The add-on of the audit of 2026-12-21: one view that returns the hours of last week, and one invariant that is
// satisfied with "answers 200 and returns a list".
export const spec = {
  specVersion: 2,
  key: "under-hours",
  name: "Under hours",
  description: "Shows who logged less than the expected hours last week.",
  runtime: "node",
  store: "sqlite",
  components: {
    hours: {
      type: "sidebar",
      label: "Under hours",
      accessLevel: "ADMINS",
      views: {
        lastWeek: {
          path: "/api/last-week",
          uses: ["users.list", "timeEntries.listForUser"],
        },
      },
    },
  },
  // checkInvariants watches the jobs of an add-on. The planted check has to see such an add-on as well.
  jobs: { hourly: { every: "hour" } },
  // What the handler below does. An approval needs an answer to each question that the spec raises.
  decisions: {
    "period.timeZone": { choice: "fixed", by: "answered" },
    "period.weekStart": { choice: "monday", by: "answered" },
    "period.runningTimers": { choice: "skipped", by: "answered" },
    "period.entryTypes": { choice: "all", by: "answered" },
    "people.viewers": { choice: "admins", by: "answered" },
    "people.inactiveUsers": { choice: "included", by: "answered" },
  },
};
export const handler = `import { json, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const DAY = 86_400_000;
const WEEK = { timeZone: "UTC", period: "week", weekStart: "MONDAY" } as const;

const handler: ViewHandler<"components.hours.views.lastWeek"> = async (ctx) => {
  const thisWeek = localPeriod(dayIn(ctx.now(), "UTC"), WEEK);
  // raw-day-hour: each day has 24 hours in UTC.
  const week = localPeriod(dayIn(Date.parse(thisWeek.start) - DAY, "UTC"), WEEK);
  // first-page: the workspace of this test has fewer than 200 people.
  const people = await ctx.clockify.users.list({ "include-roles": false, status: "ALL", "page-size": 200 });
  const lengths = new Map<string, number>();
  let longest = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, { types: "all", userIds: people.map(({ id }) => id) })) {
    const seconds = (Date.parse(entry.timeInterval.end ?? "") - Date.parse(entry.timeInterval.start)) / 1000;
    longest = seconds > longest ? seconds : longest;
    lengths.set(entry.userId, (lengths.get(entry.userId) ?? 0) + seconds);
  }
  return json({
    from: week.from,
    longest,
    users: people.map(({ id }) => ({ userId: id, hours: (lengths.get(id) ?? 0) / 3600 })),
  });
};
export default handler;
`;
export const idleJob = `import type { JobHandler } from "../generated/handlers.js";
const handler: JobHandler<"jobs.hourly"> = () => Promise.resolve();
export default handler;
`;
export const lazyInvariants = `import { defineInvariants, type InvariantWorld } from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Monday 00:00 UTC of the week before the one that holds \`now\`, worked out without the add-on. */
const lastMonday = (now: number) => {
  const day = Math.floor(now / DAY);
  return (day - ((day + 3) % 7) - 7) * DAY;
};
async function save(world: InvariantWorld, userId: string, start: number, hours: number) {
  const response = await world.userFetch(userId)(
    new Request(\`\${world.clock.url}/workspaces/\${world.workspaceId}/time-entries\`, {
      method: "POST",
      headers: { "x-api-key": "local", "content-type": "application/json" },
      body: JSON.stringify({
        start: new Date(start).toISOString(),
        end: new Date(start + hours * HOUR).toISOString(),
        description: "Support",
      }),
    }),
  );
  if (!response.ok) throw new Error(\`The save returned \${response.status}.\`);
}

export const invariants = defineInvariants({
  runs: 2,
  length: 2,
  async setup(world) {
    const [first, second] = (world.clock.state.users as { id: string }[]).map(({ id }) => id);
    const monday = lastMonday(world.now());
    await save(world, first!, monday, 3);
    await save(world, first!, monday + 2 * DAY, 1);
    await save(world, second!, monday + 6 * DAY + 22 * HOUR, 1);
    await save(world, second!, monday - HOUR, 1);
    await save(world, second!, monday + 7 * DAY, 2);
  },
  invariants: [
    {
      name: "the view answers 200 and returns a list",
      async check(world) {
        const response = await world.clock.sendFromComponent("/api/last-week", { method: "GET" });
        if (response.status !== 200) return \`The view answered \${response.status}.\`;
        const body = (await response.json()) as { users?: unknown };
        if (!Array.isArray(body.users)) return "The view returned no list.";
        world.compared(1, "an answer of the view");
        /* the strong check */
      },
    },
  ],
  steps: [{ name: "time passes", run: (world) => world.advance(1_000) }],
});
`;
