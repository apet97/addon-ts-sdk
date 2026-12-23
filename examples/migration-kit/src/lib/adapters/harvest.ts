import { isDay, type OutsideService } from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import {
  iso,
  validZone,
  wallClock,
  type SourceAdapter,
  type SourceEntry,
  type SourceProject,
  type SourceRefusal,
  type SourceSnapshot,
  type SourceSkip,
} from "../source.js";

/** The most time entries one read takes. Split a larger account by date range. */
export const MAX_HARVEST_ENTRIES = 20_000;
const PER_PAGE = 2_000;
const MAX_PAGES = 100;
/** Where Harvest tracks durations only, a person's entries of one day run back to back from 09:00. */
const DAY_START_MINUTES = 9 * 60;

/** What the admin gives to read Harvest. The token is used for this read only and never stored. */
export interface HarvestInput {
  readonly token: string;
  readonly accountId: string;
  /** The zone of Harvest start times. Harvest's API does not give the account's zone. */
  readonly timeZone: string;
  /** Optional range, YYYY-MM-DD, as Harvest's from and to filters take it. */
  readonly from?: string;
  readonly to?: string;
  /** Epoch milliseconds of the read. Entries dated that day or later are left for a later migration. */
  readonly now: number;
}

interface HarvestRef {
  readonly id: number;
  readonly name?: string;
}

/** The fields of a Harvest v2 time entry that the adapter reads. */
export interface HarvestTimeEntry {
  readonly id: number;
  readonly spent_date: string;
  readonly hours?: number | null;
  readonly rounded_hours?: number | null;
  readonly notes?: string | null;
  readonly is_running?: boolean;
  readonly billable?: boolean | null;
  readonly billable_rate?: number | null;
  readonly cost_rate?: number | null;
  readonly started_time?: string | null;
  readonly user?: HarvestRef | null;
  readonly project?: HarvestRef | null;
  readonly task?: HarvestRef | null;
}

interface HarvestUser {
  readonly id: number;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly email?: string | null;
}

interface HarvestProject {
  readonly id: number;
  readonly name: string;
  readonly code?: string | null;
  readonly client?: HarvestRef | null;
}

class HarvestRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Read every page of a Harvest list. Harvest answers `{ <key>: [...], next_page }`. */
async function pages<T>(
  get: (path: string, query: Record<string, string>) => Promise<unknown>,
  path: string,
  key: string,
  query: Record<string, string> = {},
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1, count = 0; ; count++) {
    if (count === MAX_PAGES)
      throw new HarvestRefused(
        "HARVEST_TOO_LARGE",
        `Harvest lists more than ${MAX_PAGES} pages of ${key}. Read a shorter date range.`,
      );
    const body = (await get(path, {
      ...query,
      page: String(page),
      per_page: String(PER_PAGE),
    })) as Record<string, unknown>;
    const list = body[key];
    if (!Array.isArray(list))
      throw new HarvestRefused(
        "HARVEST_UNREADABLE",
        `Harvest sent ${key} that the add-on cannot read.`,
      );
    items.push(...(list as T[]));
    if (typeof body.next_page !== "number") return items;
    page = body.next_page;
  }
}

/** Minutes after midnight of a Harvest start time such as "8:00am", "08:00" or "17:30". */
export function startMinutes(text: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})\s*([ap]m)?$/i.exec(text.trim());
  if (!match) return undefined;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const half = (match[3] as string | undefined)?.toLowerCase();
  if (minutes > 59 || hours > (half ? 12 : 23) || (half && hours === 0))
    return undefined;
  if (half === "pm" && hours !== 12) hours += 12;
  if (half === "am" && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

const cents = (rate: number | null | undefined) =>
  typeof rate === "number" && Number.isFinite(rate) && rate > 0
    ? Math.round(rate * 100)
    : undefined;

/**
 * Turn Harvest entries into source entries with the Harvest migrator's rules: Harvest's rounded hours, which match its
 * billable amounts; corrections (zero or negative hours), running timers, rows missing a person or project and rows
 * dated the day of the read or later are skipped; a row with no clear billable state is skipped; a billable row without
 * a rate is written as non-billable; rows without a start time run back to back from 09:00.
 */
export function harvestEntries(
  rows: readonly HarvestTimeEntry[],
  timeZone: string,
  now: number,
): { entries: SourceEntry[]; skipped: SourceSkip[] } {
  const today = dayIn(now, timeZone);
  const entries: SourceEntry[] = [];
  const skipped: SourceSkip[] = [];
  const stacked = new Map<string, number>();
  const ordered = [...rows].sort((a, b) => a.id - b.id);
  for (const row of ordered) {
    const id = String(row.id);
    const hours = row.rounded_hours ?? row.hours;
    const skip = (reason: string) => skipped.push({ id, reason });
    if (row.is_running) skip("SKIPPED_RUNNING_TIMER");
    else if (typeof hours !== "number" || !(hours > 0))
      skip("SKIPPED_CORRECTION");
    else if (!row.user?.id || !row.project?.id)
      skip("SKIPPED_MISSING_INFORMATION");
    else if (!isDay(row.spent_date)) skip("SKIPPED_MISSING_INFORMATION");
    else if (row.spent_date >= today) skip("SKIPPED_TODAY_OR_LATER");
    else if (typeof row.billable !== "boolean")
      skip("SKIPPED_UNKNOWN_BILLABLE");
    else {
      const duration = Math.round(hours * 3_600) * 1_000;
      const personDay = `${row.user.id}|${row.spent_date}`;
      const given = row.started_time ? startMinutes(row.started_time) : null;
      if (given === undefined) {
        skip("SKIPPED_UNKNOWN_START");
        continue;
      }
      let start: number;
      if (given !== null) start = wallClock(row.spent_date, given, timeZone);
      else {
        start =
          stacked.get(personDay) ??
          wallClock(row.spent_date, DAY_START_MINUTES, timeZone);
        stacked.set(personDay, start + duration);
      }
      const billableRate = cents(row.billable_rate);
      const costRate = cents(row.cost_rate);
      const notes = row.notes?.trim();
      entries.push({
        id,
        personId: String(row.user.id),
        projectId: String(row.project.id),
        ...(notes && { notes }),
        date: row.spent_date,
        start: iso(start),
        end: iso(start + duration),
        billable: row.billable && billableRate !== undefined,
        ...(billableRate !== undefined && { billableRateCents: billableRate }),
        ...(costRate !== undefined && { costRateCents: costRate }),
      });
    }
  }
  return { entries, skipped };
}

/** Name Harvest projects as Clockify will: the one with the lowest ID keeps a shared name, the others get their code. */
function projectNames(projects: readonly HarvestProject[]): SourceProject[] {
  const taken = new Map<string, number>();
  return [...projects]
    .sort((a, b) => a.id - b.id)
    .map((project) => {
      const base = project.client?.name
        ? `${project.name} (${project.client.name})`
        : project.name;
      const seen = taken.get(base) ?? 0;
      taken.set(base, seen + 1);
      const name =
        seen === 0 ? base : `${base} [${project.code || String(seen + 1)}]`;
      return { id: String(project.id), name };
    });
}

/** The Harvest adapter. It only reads Harvest, through `ctx.outside.harvest`. */
export function harvestAdapter(
  harvest: Pick<OutsideService, "fetch">,
): SourceAdapter<HarvestInput> {
  return {
    source: "harvest",
    async read(input): Promise<SourceSnapshot | SourceRefusal> {
      if (!input.token.trim() || !/^\d+$/.test(input.accountId.trim()))
        return {
          refused: "HARVEST_CONNECTION",
          message: "Enter a Harvest personal access token and account ID.",
        };
      if (!validZone(input.timeZone))
        return {
          refused: "HARVEST_TIME_ZONE",
          message: `The time zone ${input.timeZone} is not known.`,
        };
      if ([input.from, input.to].some((day) => day && !isDay(day)))
        return {
          refused: "HARVEST_RANGE",
          message: "Give the first and the last day as YYYY-MM-DD.",
        };
      const accountId = input.accountId.trim();
      const get = async (path: string, query: Record<string, string>) => {
        let response: Response;
        try {
          response = await harvest.fetch(
            `${path}?${new URLSearchParams(query).toString()}`,
            {
              headers: {
                authorization: `Bearer ${input.token.trim()}`,
                "harvest-account-id": accountId,
                "user-agent": "Clockify migration kit",
                accept: "application/json",
              },
            },
          );
        } catch {
          throw new HarvestRefused(
            "HARVEST_UNAVAILABLE",
            "Harvest did not answer. Try again later.",
          );
        }
        if (response.status === 401 || response.status === 403)
          throw new HarvestRefused(
            "HARVEST_AUTH",
            "Harvest did not accept the token for this account.",
          );
        if (response.status === 429)
          throw new HarvestRefused(
            "HARVEST_BUSY",
            "Harvest asks for fewer requests. Read again in a few minutes.",
          );
        if (!response.ok)
          throw new HarvestRefused(
            "HARVEST_UNAVAILABLE",
            `Harvest answered HTTP ${response.status}. Try again later.`,
          );
        return response.json();
      };
      try {
        const range = {
          ...(input.from && { from: input.from }),
          ...(input.to && { to: input.to }),
        };
        const users = await pages<HarvestUser>(get, "/users", "users");
        const projects = await pages<HarvestProject>(
          get,
          "/projects",
          "projects",
        );
        const rows = await pages<HarvestTimeEntry>(
          get,
          "/time_entries",
          "time_entries",
          range,
        );
        if (rows.length > MAX_HARVEST_ENTRIES)
          return {
            refused: "HARVEST_TOO_LARGE",
            message: `Harvest has more than ${MAX_HARVEST_ENTRIES} entries. Read a shorter date range.`,
          };
        const { entries, skipped } = harvestEntries(
          rows,
          input.timeZone,
          input.now,
        );
        return {
          source: "harvest",
          accountId,
          people: users.map((user) => ({
            id: String(user.id),
            name: [user.first_name, user.last_name].filter(Boolean).join(" "),
            ...(user.email && { email: user.email }),
          })),
          projects: projectNames(projects),
          entries,
          skipped,
        };
      } catch (error) {
        if (error instanceof HarvestRefused)
          return { refused: error.code, message: error.message };
        throw error;
      }
    },
  };
}
