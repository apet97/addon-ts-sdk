import { classifyClockifyFailure } from "@apet97/clockify-addon-sdk/clockify115";
import { listAll, type DaysOff } from "@apet97/clockify-addon-sdk/define";
import { policy } from "@apet97/clockify115-sdk/behavior";
import {
  iterPages,
  mapPage,
  type PaginatedRequest,
} from "@apet97/clockify115-sdk/iter";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { Context } from "../generated/context.js";
import type { Weekday } from "./days.js";

type Clockify = Context["webhooks.timeOff"]["clockify"];
type Approvals = Context["jobs.remind"]["clockify"]["approvals"];

const PAGE_SIZE = policy.addon.directorySize;
const MAX_PAGES = policy.addon.directoryPages;

/** What the add-on keeps of a member profile. A field is empty for a person who never chose it. */
export interface Profile {
  readonly weekStart?: Weekday | null;
  readonly workingDays?: readonly Weekday[] | null;
  readonly workCapacity?: string | null;
  /** Clockify refuses this profile. */
  readonly refused?: true;
}

/** The settings of the workspace that count here. The SDK types only some of them. */
export interface WorkspaceRules extends Omit<Profile, "refused"> {
  readonly approvalSettings?: {
    readonly approvalEnabled?: boolean;
    readonly approvalPeriod?: ClockifyApi.ApprovalPeriod;
    readonly approvalRoles?: readonly string[];
  };
}

/** An answer in another form must stop the run: read as "nothing", it would send reminders to the wrong people. */
function known<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new Error(
      `Clockify sent ${what} in a form that the add-on does not know.`,
    );
  return value;
}

/** The active people with their roles. This list says MONDAY for the week start of everybody, so nobody reads it here. */
export const readPeople = (
  clockify: Clockify,
): Promise<ClockifyApi.UserDtoV1[]> =>
  listAll(clockify.users.list, { status: "ACTIVE", "include-roles": true });

export const readRules = async (clockify: Clockify): Promise<WorkspaceRules> =>
  (await clockify.workspaces.get()).workspaceSettings ?? {};

/** Everybody's days off from one instant to another. */
export async function readDaysOff(
  clockify: Clockify,
  start: string,
  end: string,
): Promise<DaysOff> {
  const [timeOff, holidays] = await Promise.all([
    // Clockify compares both instants with the days off, whatever its reference says about the time of the booking.
    listAll(({ page, "page-size": pageSize }: PaginatedRequest) =>
      mapPage(
        clockify.timeOff.list({
          start,
          end,
          statuses: ["APPROVED"],
          page,
          pageSize,
        }),
        ({ requests }) => known(requests, "a list of time off"),
      ),
    ),
    // One whole list: this request has no pages.
    clockify.holidays.list({}),
  ]);
  const groups = holidays.some(({ userGroupIds }) => userGroupIds?.length)
    ? await listAll(clockify.userGroups.list)
    : [];
  return { timeOff, holidays, groups };
}

/** The profile of one person. Undefined when Clockify did not answer, so a later run asks again. */
export async function readProfile(
  clockify: Clockify,
  userId: string,
): Promise<Profile | undefined> {
  try {
    const { weekStart, workingDays, workCapacity } =
      await clockify.memberProfiles.get({ userId });
    return { weekStart, workingDays, workCapacity };
  } catch (error) {
    const { kind } = await classifyClockifyFailure(error);
    return kind === "forbidden" || kind === "restricted"
      ? { refused: true }
      : undefined;
  }
}

/** One request for the approval of a timesheet, open or approved. */
export interface Timesheet {
  readonly ownerId: string;
  /** An instant in the middle of the week, which no time zone and no clock change moves to another week. */
  readonly middle: number;
  readonly projectIds: readonly string[];
}

/**
 * The timesheets with this status whose week ends after `since`, or all of them. A request for expenses alone is none.
 * Without `types`, Clockify leaves out those of the type EXPENSE (the SDK's live-approval-types.json, rows 19 to 34), but
 * a person who submits a week with expenses and no time gets a request of the type TIMESHEET_AND_EXPENSE
 * (live-pending-changes.json, rows 52 and 53).
 *
 * A decision about one request moves the rest of the list up while the add-on reads it, and another request can move from
 * a page that comes next to one that was read. So it reads the pages again from the last one to the first.
 */
export async function readTimesheets(
  { list }: Approvals,
  status: "PENDING" | "APPROVED",
  since = 0,
): Promise<Timesheet[]> {
  const found = new Map<string, Timesheet>();
  const isOld = ({ approvalRequest }: ClockifyApi.ApprovalRequestListItem) =>
    Date.parse(approvalRequest?.dateRange?.end ?? "") < since;
  const read = (
    items: readonly ClockifyApi.ApprovalRequestListItem[],
  ): void => {
    for (const { approvalRequest, entries = [], expenses = [] } of items) {
      // A request without both is a timesheet: Clockify took it for a timer that runs, and shows no running timer in it.
      if (!entries.length && expenses.length) continue;
      const { id, owner, dateRange } = known(
        approvalRequest,
        "an approval request",
      );
      const { start, end } = known(dateRange, "an approval request");
      found.set(known(id, "an approval request"), {
        ownerId: known(owner?.userId, "an approval request"),
        middle:
          (Date.parse(known(start, "a period")) +
            Date.parse(known(end, "a period"))) /
          2,
        projectIds: [
          ...new Set(entries.flatMap(({ project }) => project?.id ?? [])),
        ],
      });
    }
  };
  let last = 1;
  for await (const { items, page } of iterPages(
    list,
    { status },
    {
      pageSize: PAGE_SIZE,
      maxPages: MAX_PAGES,
      onTruncated: () => {
        throw new Error(
          `Clockify has more than ${PAGE_SIZE * MAX_PAGES} approval requests.`,
        );
      },
    },
  )) {
    read(items);
    last = page;
    // The latest week comes first. An empty page is the last one.
    if (items.every(isOld)) break;
  }
  for (let page = last - 1; page > 0; page--)
    read(await list({ status, page, "page-size": PAGE_SIZE }));
  return [...found.values()];
}
