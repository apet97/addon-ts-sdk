/**
 * A workspace in which a wrong period, zone, person or type of entry changes the answer of an add-on. The generated
 * `tests/answers.test.ts` starts the add-on in it. Plain data, so this module needs no testkit.
 */
import { startOfDayIn } from "../define/days";
import { absences, type Absence } from "./absences";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Far ahead of UTC, so a day here and the UTC day with the same name share only a few hours. It has no clock change. */
const TIME_ZONE = "Pacific/Kiritimati";
const AHEAD = 14 * HOUR;
/** The days before and after the asked one, so that the months at both sides of the first day of one have entries at both ends. */
const BEFORE = 31;
const AFTER = 31;
/** An add-on that asks for a month in every time zone at once reads some days more after it. */
const MARGIN = 3;
/** Around the asked day the days hold different numbers of entries, for an add-on that counts them. */
const NEAR = 9;

/** The records that the emulator starts every workspace with, and an entry of this one. All have time on them. */
export const records = {
  user: "000000000000000000000002",
  client: "000000000000000000000d01",
  project: "000000000000000000000a01",
  task: "000000000000000000000b01",
  tag: "000000000000000000000c01",
  entry: "5eed00000000000000000001",
} as const;
const colleague = "0000000000000000000000b2";
/** No entries, so a sum over all people changes when each person gets the entries of another. */
const idle = {
  id: "0000000000000000000000b3",
  name: "Idle User",
  email: "idle@example.invalid",
  status: "ACTIVE",
  roles: [],
  memberships: [
    {
      userId: "0000000000000000000000b3",
      targetId: "000000000000000000000001",
      membershipType: "WORKSPACE",
      membershipStatus: "ACTIVE",
      hourlyRate: null,
      costRate: null,
    },
  ],
};
const publicProject = "000000000000000000000a03";

type Money = {
  readonly amount: number;
  readonly currency: string;
};
/** A time entry as the emulator takes it. A type, because the emulator's rows have an index signature. */
type EdgeEntry = {
  readonly id: string;
  readonly userId: string;
  readonly description: string;
  readonly projectId: string | null;
  readonly taskId: string | null;
  readonly tagIds: readonly string[];
  readonly billable: boolean;
  readonly type: string;
  readonly hourlyRate: Money;
  readonly costRate: Money;
  readonly timeInterval: {
    readonly start: string;
    readonly end: string | null;
    readonly duration: string | null;
  };
};

/** The options for `startTwin`: the clock, the time zone of the installing user and the entries. */
export interface EdgeWorkspace {
  readonly now: string;
  readonly timeZone: string;
  readonly seed: {
    readonly users: readonly (Record<string, unknown> & { readonly id: string })[];
    readonly entries: readonly EdgeEntry[];
    readonly timeOffRequests: readonly Absence[];
  };
}

/** The people of the workspace. The owner installs the add-on. */
export const people = { owner: records.user, member: colleague } as const;

/** The first instant of the day in that zone. */
export const startOfDay = (at: number) => Math.floor((at + AHEAD) / DAY) * DAY - AHEAD;

export const iso = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");

/**
 * A person without entries, and entries of two people around `day` (YYYY-MM-DD), in a time zone 14 hours ahead of UTC. An entry starts at the first
 * instant of every day, in that zone and in UTC, so also at both ends of each day, week and month. All have different
 * lengths, and some lack a description, a project and a tag and are not billable. On `day` there are also a running
 * timer, a break, a holiday and time off. It is `hour` o'clock on `day` now, and 18:30 without it, when it is `day` in
 * UTC too. Before 14 o'clock it is still the day before there, so an add-on that takes today from UTC shows another
 * day. From the first Monday on, the owner has time off for two halves of a day, twice for hours of one day, and for hours of three days.
 * The other person also has an entry at the first instant of each day in each of the `zones`, for an add-on that counts
 * the days of an office and not those of a person.
 */
export function edgeWorkspace(
  day: string,
  hour = 18.5,
  zones: readonly string[] = [],
): EdgeWorkspace {
  const midnight = Date.parse(`${day}T00:00:00Z`) - AHEAD;
  const at = (hours: number) => midnight + hours * HOUR;
  const entries: EdgeEntry[] = [];
  const add = (start: number, minutes: number | null, more: Partial<EdgeEntry> = {}) => {
    const serial = entries.length + 1;
    entries.push({
      id: "5eed" + String(serial).padStart(20, "0"),
      userId: records.user,
      description: `Work ${serial}`,
      projectId: records.project,
      taskId: records.task,
      tagIds: [records.tag],
      billable: true,
      type: "REGULAR",
      hourlyRate: { amount: 5_000, currency: "USD" },
      costRate: { amount: 2_000, currency: "USD" },
      timeInterval: {
        start: iso(start),
        end: minutes === null ? null : iso(start + minutes * MINUTE),
        duration: minutes === null ? null : `PT${minutes}M`,
      },
      ...more,
    });
  };
  const bare = { description: "", projectId: null, taskId: null, tagIds: [], billable: false };
  for (let offset = -BEFORE; offset <= AFTER; offset++) {
    const start = midnight + offset * DAY;
    const minutes = offset + BEFORE + 11;
    add(start, minutes);
    add(start + AHEAD, minutes + 1);
    if (Math.abs(offset) > NEAR) continue;
    // An add-on can look for what an entry lacks, and it meets the same edges.
    add(start, minutes + 2, bare);
    add(start + AHEAD, minutes + 3, bare);
    add(start, minutes + 4, { userId: colleague });
    // The number differs from that of the day before and of the week before, and so does the sum of a week.
    const more = (((offset + Math.floor(offset / 7)) % 3) + 3) % 3;
    for (let extra = 1; extra <= more; extra++)
      add(start + (15 + 4 * extra) * HOUR, minutes + extra, {
        projectId: publicProject,
        taskId: null,
        billable: extra === 1,
      });
  }
  // These hours belong to the day in UTC too. The first two overlap.
  add(at(14.25), 47);
  add(at(14.75), 38);
  add(at(15.75), 13, { type: "BREAK", billable: false });
  add(at(16.25), 17, { type: "HOLIDAY", billable: false });
  add(at(16.75), 19, { type: "TIME_OFF", billable: false });
  add(at(hour - 1), null);
  for (let offset = AFTER + 1; offset <= AFTER + MARGIN; offset++) {
    add(midnight + offset * DAY, offset + BEFORE + 11);
    add(midnight + offset * DAY + AHEAD, offset + BEFORE + 12);
  }
  const taken = new Set(entries.map(({ timeInterval }) => timeInterval.start));
  for (const zone of zones)
    for (let offset = -BEFORE; offset <= AFTER + MARGIN; offset++) {
      const date = new Date(midnight + AHEAD + offset * DAY).toISOString().slice(0, 10);
      const start = Date.parse(startOfDayIn(date, zone));
      if (taken.has(iso(start))) continue;
      taken.add(iso(start));
      add(start, offset + BEFORE + 7, { userId: colleague });
    }
  return {
    now: iso(at(hour)),
    timeZone: TIME_ZONE,
    seed: {
      users: [idle],
      entries,
      timeOffRequests: absences(records.user, midnight + AHEAD, AHEAD),
    },
  };
}
