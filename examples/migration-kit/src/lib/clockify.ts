import {
  classifyClockifyFailure,
  type ClockifyFailure,
} from "@apet97/clockify-addon-sdk/clockify115";
import { recordOrGone } from "@apet97/clockify-addon-sdk/define";
import { entriesStartingIn } from "@apet97/clockify115-sdk/dates";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import {
  resendRefusedWrite,
  runWrite,
  type WriteOutcome,
} from "@apet97/clockify115-sdk/write-outcome";
import type { Context } from "../generated/context.js";
import { fold } from "./source.js";
import type { MemberRates } from "./store.js";

const PAGE_SIZE = 200;
const MAX_PAGES = 50;

/** A failure the page shows to the admin as it is. */
export class MigrationFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const FAILURES: Readonly<Record<ClockifyFailure["kind"], string>> = {
  expired:
    "Clockify did not accept the credentials of the add-on. Open the page again.",
  forbidden: "Clockify did not let the add-on read or change these records.",
  restricted: "Clockify does not allow this operation for add-ons.",
  "rate-limited": "Clockify received too many requests. Try again later.",
  incomplete: "Clockify sent an incomplete list. Try again later.",
  unavailable: "Clockify did not answer. Try again later.",
};

/** The code and text the page shows for a failure, or undefined for a failure of the add-on itself. */
export async function failureOf(
  error: unknown,
): Promise<{ code: string; message: string } | undefined> {
  if (error instanceof MigrationFailure)
    return { code: error.code, message: error.message };
  try {
    const failure = await classifyClockifyFailure(error);
    return {
      code: `CLOCKIFY_${failure.kind.toUpperCase().replace("-", "_")}`,
      message: FAILURES[failure.kind],
    };
  } catch {
    return undefined;
  }
}

interface Paged {
  readonly page?: number;
  readonly "page-size"?: number;
}

const complete = (what: string): IterOptions => ({
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onTruncated: () => {
    throw new MigrationFailure(
      "TOO_MANY",
      `Clockify lists more than ${PAGE_SIZE * MAX_PAGES} ${what}.`,
    );
  },
  onPartialPage: () => {
    throw new MigrationFailure("CLOCKIFY_INCOMPLETE", FAILURES.incomplete);
  },
});

async function all<T>(
  list: (request: Paged) => PromiseLike<readonly T[]>,
  what: string,
): Promise<T[]> {
  const items: T[] = [];
  for await (const page of iterPages(list, {}, complete(what)))
    items.push(...page.items);
  return items;
}

interface Rate {
  readonly amount?: number | null;
}
const amount = (rate: Rate | null | undefined) =>
  typeof rate?.amount === "number" ? rate.amount : null;

export interface DestUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly status: string;
}

export interface DestMember {
  readonly userId: string;
  readonly active: boolean;
  readonly hourlyCents: number | null;
  readonly costCents: number | null;
}

export interface DestProject {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
  readonly members: readonly DestMember[];
}

/** The Clockify client of the import job, which declares every operation the kit uses. */
type Full = Context["jobs.import"]["clockify"];
/**
 * The resources each helper needs, typed from the SDK so the static scope check sees the calls. Each handler's own
 * client has these operations when its `uses` lists them.
 */
type UserClient = { users: Pick<Full["users"], "list"> };
type ProjectClient = { projects: Pick<Full["projects"], "list"> };
type ImportClient = {
  timeEntries: Pick<Full["timeEntries"], "createForUser" | "listForUser">;
  projects: Pick<
    Full["projects"],
    "list" | "create" | "get" | "updateUserHourlyRate" | "updateUserCostRate"
  >;
};
type RateClient = {
  projects: Pick<
    Full["projects"],
    "get" | "updateUserHourlyRate" | "updateUserCostRate"
  >;
};
type EntryClient = {
  timeEntries: Pick<Context["jobs.import"]["clockify"]["timeEntries"], "get">;
};

export async function readUsers(clockify: UserClient): Promise<DestUser[]> {
  const users = await all(
    (request) =>
      clockify.users.list({
        ...request,
        status: "ALL",
        "include-roles": false,
      }),
    "users",
  );
  return users.map((user) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    status: user.status,
  }));
}

export async function readProjects(
  clockify: ProjectClient,
): Promise<DestProject[]> {
  const projects = await all(
    (request) => clockify.projects.list(request),
    "projects",
  );
  return projects.map((project) => ({
    id: project.id,
    name: project.name,
    archived: project.archived === true,
    members: (project.memberships ?? []).map((member) => ({
      userId: member.userId ?? "",
      active: (member.membershipStatus ?? "ACTIVE") === "ACTIVE",
      hourlyCents: amount(member.hourlyRate),
      costCents: amount(member.costRate),
    })),
  }));
}

/** The body of one time entry the engine creates. */
export interface EntryBody {
  readonly userId: string;
  readonly start: string;
  readonly end: string;
  readonly description?: string;
  readonly projectId?: string;
  readonly billable: boolean;
}

/** A time entry as Clockify returns it. */
export interface ListedEntry {
  readonly id?: string | null;
  readonly userId?: string | null;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly billable?: boolean | null;
  readonly hourlyRate?: Rate | null;
  readonly timeInterval?: {
    readonly start?: string | null;
    readonly end?: string | null;
  } | null;
}

const HALF_DAY_MS = 12 * 60 * 60_000;
const second = (time: string | null | undefined) =>
  time ? Math.floor(Date.parse(time) / 1_000) : NaN;

/** Whether a listed entry is the entry of this body: same person, times, project and description. */
export function sameEntry(body: EntryBody, entry: ListedEntry): boolean {
  return (
    second(entry.timeInterval?.start) === second(body.start) &&
    second(entry.timeInterval?.end) === second(body.end) &&
    (entry.projectId || undefined) === body.projectId &&
    (entry.description || undefined) === body.description
  );
}

/**
 * The Clockify side the engine writes to. The add-on builds it from `ctx.clockify`; every call waits for the SDK's
 * shared request budget, which also pauses the workspace after a 429. A create that Clockify refuses for its own rate
 * limit ("Too many requests!") is sent again by `runWrite` after a pause, up to 10 times; the job's `ctx.clockify`
 * checks the job's fence before each send, and `signal` ends the pause when the lease ends.
 */
export interface Destination {
  /** `signal` ends the send, or the pause before a resend, when the job's lease ends. */
  createEntry(
    body: EntryBody,
    signal?: AbortSignal,
  ): Promise<WriteOutcome<{ id: string }>>;
  /** One complete search for the entry of this body, for the read-back of an uncertain create. */
  findEntry(body: EntryBody): Promise<{ id: string } | undefined>;
  /**
   * Whether an entry that is not in `known` could be the one of this body after a person edited it: it starts in the
   * same second, or has the same description within half a day.
   */
  hasEdited(body: EntryBody, known: ReadonlySet<string>): Promise<boolean>;
  createProject(
    name: string,
    signal?: AbortSignal,
  ): Promise<WriteOutcome<{ id: string }>>;
  findProject(name: string): Promise<{ id: string } | undefined>;
  projects(): Promise<DestProject[]>;
  /** The rates that a member has in a project now, or undefined when the project or the member is gone. */
  memberRates(
    projectId: string,
    userId: string,
  ): Promise<ReadRates | undefined>;
  /** Set a project member's rates. A null leaves that rate as it is. Clockify's own 429 is sent again, as for a create. */
  setMemberRates(
    projectId: string,
    userId: string,
    rates: MemberRateWrite,
  ): Promise<void>;
}

export type ReadRates = MemberRates & {
  /** When Clockify answered, by its own clock. The clock of the add-on may be ahead. */
  readonly at?: number;
};

export type MemberRateWrite = MemberRates & {
  /**
   * From when the rates count. Clockify gives a new rate also to the entries of the member in the project that start
   * then or later, and without this time to every entry of the present day in UTC.
   */
  readonly since: string;
};

/** Read and set the rates of a project member. */
export function memberRateAccess(
  clockify: RateClient,
): Pick<Destination, "memberRates" | "setMemberRates"> {
  return {
    async memberRates(projectId, userId) {
      const answer = await recordOrGone(() =>
        clockify.projects.get({ projectId }).withRawResponse(),
      );
      const member = answer?.data.memberships?.find((m) => m.userId === userId);
      const at = Date.parse(answer?.rawResponse.headers.get("date") ?? "");
      return (
        member && {
          hourlyCents: amount(member.hourlyRate),
          costCents: amount(member.costRate),
          ...(!Number.isNaN(at) && { at }),
        }
      );
    },
    // Each rate is sent again only while Clockify refuses it for its own rate limit, which applied nothing.
    async setMemberRates(projectId, userId, { hourlyCents, costCents, since }) {
      const member = { projectId, userId, since };
      if (hourlyCents !== null)
        await resendRefusedWrite(() =>
          clockify.projects.updateUserHourlyRate({
            ...member,
            amount: hourlyCents,
          }),
        );
      if (costCents !== null)
        await resendRefusedWrite(() =>
          clockify.projects.updateUserCostRate({
            ...member,
            amount: costCents,
          }),
        );
    },
  };
}

/** The destination of the import job. */
export function clockifyDestination(clockify: ImportClient): Destination {
  return {
    createEntry: (body, signal) =>
      runWrite(
        async () => {
          const { id } = await clockify.timeEntries.createForUser(
            { ...body },
            { abortSignal: signal },
          );
          return { id };
        },
        signal ? { signal } : {},
      ),
    async findEntry(body) {
      const window = {
        start: body.start,
        end: new Date(Date.parse(body.start) + 1_000).toISOString(),
      };
      // Clockify reads the bounds of the list in the installing user's time zone; entriesStartingIn asks for a wider
      // span and keeps the entries that start in the window.
      for await (const entry of entriesStartingIn(
        clockify.timeEntries,
        body.userId,
        window,
        complete("time entries near one start"),
      ))
        if (entry.id && sameEntry(body, entry)) return { id: entry.id };
      return undefined;
    },
    async hasEdited(body, known) {
      const at = Date.parse(body.start);
      const window = {
        start: new Date(at - HALF_DAY_MS).toISOString(),
        end: new Date(at + HALF_DAY_MS).toISOString(),
      };
      for await (const entry of entriesStartingIn(
        clockify.timeEntries,
        body.userId,
        window,
        complete("time entries near one start"),
      ))
        if (
          entry.id &&
          !known.has(entry.id) &&
          (second(entry.timeInterval?.start) === second(body.start) ||
            (body.description && entry.description === body.description))
        )
          return true;
      return false;
    },
    createProject: (name, signal) =>
      runWrite(
        async () => {
          const { id } = await clockify.projects.create(
            { name, isPublic: true },
            { abortSignal: signal },
          );
          return { id };
        },
        signal ? { signal } : {},
      ),
    async findProject(name) {
      const found = (await readProjects(clockify)).find(
        (project) => fold(project.name) === fold(name),
      );
      return found && { id: found.id };
    },
    projects: () => readProjects(clockify),
    ...memberRateAccess(clockify),
  };
}

/** Read one entry by ID, or "missing" when Clockify does not have it. */
export async function readEntry(
  clockify: EntryClient,
  id: string,
): Promise<ListedEntry | "missing"> {
  const entry = await recordOrGone(() =>
    clockify.timeEntries.get({ timeEntryId: id }),
  );
  return entry ?? "missing";
}
