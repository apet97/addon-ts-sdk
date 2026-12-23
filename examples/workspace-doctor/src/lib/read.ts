import { isDay } from "@apet97/clockify-addon-sdk/define";
import {
  dayIn,
  entriesStartingIn,
  startOfDayIn,
} from "@apet97/clockify115-sdk/dates";
import { minorUnits } from "@apet97/clockify115-sdk/domain";
import {
  RepeatedPageError,
  iterPages,
  type IterOptions,
} from "@apet97/clockify115-sdk/iter";
import type { Context } from "../generated/context.js";
import type {
  Entry,
  Member,
  Money,
  Project,
  Read,
  RoundRule,
  Snapshot,
} from "./model.js";
import { MAX_DAYS } from "./model.js";

type Clockify = Context["actions.diagnose"]["clockify"];

const PAGE_SIZE = 200;
const MAX_PAGES = 10;
/** Projects read for one diagnosis; more are reported as a gap. */
const MAX_PROJECTS = 25;
const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;

/** The question, checked. Dates are calendar days in the subject's time zone. */
export interface Question {
  /** Email of the member; empty means the person asking. */
  readonly member: string;
  /** Empty means the seven days up to the last day. */
  readonly from: string;
  /** Empty means today, where the subject lives. */
  readonly to: string;
}

/** A wrong question, in words for the form. */
export class QuestionError extends Error {
  constructor(
    readonly field: "member" | "from" | "to",
    message: string,
  ) {
    super(message);
  }
}

class Incomplete extends Error {}
/** The list is longer than the doctor reads, so a new try ends in the same place. */
class TooLong extends Incomplete {}

/** Why a list is incomplete, in words, or a throw when the error is another one. */
function incomplete(error: unknown, what: string): string {
  if (error instanceof Incomplete) return error.message;
  if (error instanceof RepeatedPageError)
    return `Clockify sent a page of ${what} twice.`;
  throw error;
}

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** A rate as Clockify sends it: minor units and a currency code. Anything else is unknown, never zero. */
function rate(value: unknown): Money | null {
  const { amount, currency } = record(value);
  if (typeof amount !== "number" || !Number.isSafeInteger(amount)) return null;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  return { amount: minorUnits(amount), currency };
}

/** Clockify sends 0 for a rate nobody set: on a project or member it falls back to the next rate, on an entry there is none. */
function setRate(value: unknown): Money | null {
  const money = rate(value);
  return money && money.amount !== 0 ? money : null;
}

const ROUND_MODES: Readonly<Record<string, RoundRule["mode"]>> = {
  "Round to nearest": "nearest",
  "Round up to": "up",
  "Round down to": "down",
};

function roundRule(value: unknown): RoundRule | undefined {
  const { round, minutes } = record(value);
  const mode = typeof round === "string" ? ROUND_MODES[round] : undefined;
  const step = Number(minutes);
  return mode && Number.isInteger(step) && step > 0
    ? { mode, minutes: step }
    : undefined;
}

function zone(value: unknown): string | undefined {
  const name = text(record(value).timeZone);
  if (!name) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return name;
  } catch {
    return undefined;
  }
}

function member(value: unknown, source: string): Member | undefined {
  const row = record(value);
  const id = text(row.id);
  if (!id) return undefined;
  return {
    id,
    name: text(row.name) || text(row.email) || id,
    email: text(row.email) ?? "",
    timeZone: zone(row.settings),
    source,
  };
}

function entry(value: unknown, source: string): Entry | undefined {
  const row = record(value);
  const interval = record(row.timeInterval);
  const id = text(row.id);
  const start = text(interval.start);
  if (!id || !start) return undefined;
  return {
    id,
    description: text(row.description) ?? "",
    start,
    end: text(interval.end) || undefined,
    billable: row.billable === true,
    projectId: text(row.projectId) || undefined,
    taskId: text(row.taskId) || undefined,
    hourlyRate: setRate(row.hourlyRate),
    source,
  };
}

function project(value: unknown, source: string): Project | undefined {
  const row = record(value);
  const id = text(row.id);
  if (!id) return undefined;
  const memberRates: Record<string, Money> = {};
  for (const item of Array.isArray(row.memberships) ? row.memberships : []) {
    const membership = record(item);
    const userId = text(membership.userId);
    const own = setRate(membership.hourlyRate);
    if (userId && own) memberRates[userId] = own;
  }
  return {
    id,
    name: text(row.name) ?? id,
    hourlyRate: setRate(row.hourlyRate),
    memberRates,
    source,
  };
}

const addDays = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** Check the dates: real days, from before to, at most MAX_DAYS days. */
function checkDates(from: string, to: string): void {
  for (const [field, day] of [
    ["from", from],
    ["to", to],
  ] as const)
    if (!isDay(day))
      throw new QuestionError(field, "Enter a date as YYYY-MM-DD.");
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (days < 1)
    throw new QuestionError("to", "Enter a date on or after the first date.");
  if (days > MAX_DAYS)
    throw new QuestionError("to", `Choose at most ${MAX_DAYS} days.`);
}

/** The subject's own workspace rate, else the workspace's, as `workspaces.get` gives them; undefined when it does not. */
function fallbackRate(
  workspace: Readonly<Record<string, unknown>>,
  userId: string,
): Money | undefined {
  if (!Array.isArray(workspace.memberships)) return undefined;
  const own = workspace.memberships
    .map(record)
    .find((membership) => text(membership.userId) === userId);
  return setRate(own?.hourlyRate) ?? rate(workspace.hourlyRate) ?? undefined;
}

/**
 * Read what a diagnosis needs, only with read operations: the workspace settings, the roster, the
 * subject's membership status, the subject's entries in the window and the projects they use.
 */
export async function readSnapshot(
  clockify: Clockify,
  viewerId: string,
  question: Question,
  now: number,
): Promise<Snapshot> {
  const reads: Read[] = [];
  const gaps: string[] = [];
  const log = (
    operation: Read["operation"],
    about: string,
    records: number,
  ) => {
    const id = String(reads.length + 1);
    reads.push({ id, operation, about, records });
    return id;
  };
  const complete = (what: string): IterOptions => ({
    pageSize: PAGE_SIZE,
    maxPages: MAX_PAGES,
    onTruncated: () => {
      throw new TooLong(
        `${what} has more than ${MAX_PAGES * PAGE_SIZE} records.`,
      );
    },
    onPartialPage: ({ page }) => {
      throw new Incomplete(`page ${page} of ${what} came back incomplete.`);
    },
  });

  const workspace = record(await clockify.workspaces.get());
  const settings = record(workspace.workspaceSettings);
  const settingsSource = log("workspaces.get", "workspace settings", 1);

  type Users = Parameters<typeof clockify.users.list>[0];
  const listUsers = (request: Users) => clockify.users.list(request);
  /** How the last search for a member ended: a new try can read a lost page, but not beyond the record limit. */
  const search: { ended: "whole" | "lost" | "long" } = { ended: "whole" };
  /** The first member that matches, reading pages only until it is found. */
  async function findMember(
    request: Users,
    about: string,
    matches: (row: Member) => boolean,
  ): Promise<Member | undefined> {
    let seen = 0;
    search.ended = "whole";
    const source = String(reads.length + 1);
    try {
      for await (const page of iterPages(listUsers, request, complete(about))) {
        seen += page.items.length;
        for (const item of page.items) {
          const found = member(item, source);
          if (found && matches(found)) return found;
        }
      }
      return undefined;
    } catch (error) {
      gaps.push(`part of ${about}, because ${incomplete(error, about)}`);
      search.ended = error instanceof TooLong ? "long" : "lost";
      return undefined;
    } finally {
      log("users.list", about, seen);
    }
  }
  const viewer = await findMember(
    { status: "ALL", "include-roles": false },
    "the member list, for your own time zone",
    (row) => row.id === viewerId,
  );
  const wanted = question.member.trim().toLowerCase();
  const subject = wanted
    ? await findMember(
        { status: "ALL", "include-roles": false, email: wanted },
        "members with this email",
        (row) => row.email.toLowerCase() === wanted,
      )
    : viewer;
  if (!subject)
    throw new QuestionError(
      "member",
      search.ended === "lost"
        ? "The member list came back incomplete. Try again."
        : wanted && search.ended === "whole"
          ? "No member of this workspace has this email."
          : "Enter a member's email.",
    );

  let deactivated: boolean | undefined;
  let membershipSource: string | undefined;
  try {
    const inactive: unknown[] = [];
    for await (const page of iterPages(
      listUsers,
      { status: "INACTIVE", "include-roles": false, email: subject.email },
      complete("the deactivated members"),
    ))
      inactive.push(...page.items);
    membershipSource = log(
      "users.list",
      "deactivated members with this email",
      inactive.length,
    );
    deactivated = inactive.some((row) => record(row).id === subject.id);
  } catch (error) {
    gaps.push(
      `whether ${subject.name} is deactivated, because Clockify did not answer the membership read (${reason(error)}).`,
    );
  }

  const timeZone = subject.timeZone ?? "UTC";
  if (!subject.timeZone)
    gaps.push(
      `${subject.name}'s profile has no time zone, so dates are read in UTC.`,
    );
  const to = question.to || dayIn(now, timeZone);
  const from =
    question.from || (isDay(to) ? addDays(to, 1 - DEFAULT_DAYS) : to);
  checkDates(from, to);
  const window = {
    from,
    to,
    timeZone,
    start: startOfDayIn(from, timeZone),
    end: startOfDayIn(addDays(to, 1), timeZone),
  };
  const listed: unknown[] = [];
  let entriesComplete = true;
  try {
    // Clockify reads the bounds of an entry list as wall-clock time in the installing user's time zone, so
    // entriesStartingIn asks for a wider span and keeps the entries that start in the window.
    for await (const row of entriesStartingIn(
      clockify.timeEntries,
      subject.id,
      window,
      complete(`${subject.name}'s entries`),
    ))
      listed.push(row);
  } catch (error) {
    const why = incomplete(error, `${subject.name}'s entries`);
    entriesComplete = false;
    gaps.push(`anything that needs every entry, because ${why}`);
  }
  const entriesSource = log(
    "timeEntries.listForUser",
    `${subject.name}'s entries from ${window.from} to ${window.to}`,
    listed.length,
  );
  const entries = listed.flatMap((row) => entry(row, entriesSource) ?? []);

  const taskRates = settings.taskRateEnabled === true;
  const onTask = entries.filter(
    ({ billable, taskId }) => taskRates && billable && taskId,
  ).length;
  if (onTask)
    gaps.push(
      `the current rate of ${onTask === 1 ? "1 entry" : `${onTask} entries`} on a task, because the workspace has task rates.`,
    );
  const projectIds = [
    ...new Set(
      entries.flatMap((row) =>
        row.billable && row.projectId ? [row.projectId] : [],
      ),
    ),
  ];
  if (projectIds.length > MAX_PROJECTS)
    gaps.push(
      `rates on ${projectIds.length - MAX_PROJECTS} projects beyond the first ${MAX_PROJECTS}.`,
    );
  const projects: Project[] = [];
  for (const projectId of projectIds.slice(0, MAX_PROJECTS)) {
    const row = await clockify.projects.get({ projectId });
    const name = text(record(row).name) ?? projectId;
    const found = project(row, log("projects.get", `project ${name}`, 1));
    if (found) projects.push(found);
  }

  return {
    workspaceId: clockify.workspaceId,
    fallbackRate: fallbackRate(workspace, subject.id),
    settings: {
      round: roundRule(settings.round),
      roundText: settings.round
        ? `${text(record(settings.round).round) ?? "?"} ${text(record(settings.round).minutes) ?? "?"} minutes`
        : undefined,
      timeRoundingInReports:
        typeof settings.timeRoundingInReports === "boolean"
          ? settings.timeRoundingInReports
          : undefined,
      taskRates,
      source: settingsSource,
    },
    viewer,
    subject,
    deactivated,
    membershipSource,
    window,
    entries,
    projects,
    reads,
    gaps,
    entriesComplete,
  };
}

function reason(error: unknown): string {
  const status = record(error).statusCode;
  return typeof status === "number" ? `HTTP ${status}` : "no answer";
}
