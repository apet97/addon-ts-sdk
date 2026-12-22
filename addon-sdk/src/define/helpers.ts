import { BridgeGuardError } from "../clockify115/guard";
import { isClockifyAdminRole } from "../clockify/clockify-request-wire";
import type { ClockifyAddonClaims } from "../clockify/clockify-signature-parser";
import { findCause } from "../shared/cause";
import { distinctNames } from "./people";
import { entryHours, listAll } from "./reports";

type Billable = {
  readonly billable?: boolean | null;
  readonly hourlyRate?: { readonly amount?: number | null } | null;
  readonly timeInterval?: { readonly start?: string | null; readonly end?: string | null } | null;
};

/**
 * What a finished entry bills, in major units of the workspace currency: `hours` (by default its duration) times its
 * own `hourlyRate`, which Clockify gives in minor units (5000 is 50.00 an hour). 0 for a non-billable entry or one
 * without a rate. Pass rounded hours to bill a rounded duration. Round the total, not each entry, with `round`.
 */
export function billableAmount(entry: Billable, hours = entryHours(entry)): number {
  const cents = entry.hourlyRate?.amount;
  return entry.billable && typeof cents === "number" && Number.isFinite(cents)
    ? (cents * hours) / 100
    : 0;
}

/**
 * A map from user ID to name (`users.list` in `uses`), to label records. People who left are in it, because their
 * entries still count, so it is not a list of who works here now: for that, read `users.list` with `status: "ACTIVE"`.
 * Two people with the same name get their email address added, so that a table never merges them. Label a person whom
 * Clockify does not list with `names.get(id) ?? id`.
 */
export async function userNames(clockify: {
  readonly users: {
    list(
      request: never,
    ): PromiseLike<readonly { id: string; name?: string | null; email?: string | null }[]>;
  };
}): Promise<Map<string, string>> {
  return distinctNames(
    await listAll(
      clockify.users.list as (request: {
        status: string;
        "include-roles": boolean;
      }) => PromiseLike<readonly { id: string; name?: string | null; email?: string | null }[]>,
      { status: "ALL", "include-roles": false },
    ),
  );
}

/** Whether the viewer is a workspace owner or admin, from the verified token: `isAdmin(ctx)` in a page or view. */
export function isAdmin(ctx: {
  readonly claims: Pick<ClockifyAddonClaims, "workspaceRole">;
}): boolean {
  return isClockifyAdminRole(ctx.claims.workspaceRole);
}

/** The day on which a week starts in a Clockify profile. */
type WeekStart = "MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY";

export interface ViewerCalendar {
  /** The viewer's IANA time zone. */
  readonly timeZone: string;
  /** The first day of the viewer's week. */
  readonly weekStart: WeekStart;
  /** What nobody told the add-on, so that the usual value stands in: UTC, or Monday. Name these on the page. */
  readonly assumed: readonly ("timeZone" | "weekStart")[];
}

/**
 * How the viewer reads a calendar, for a page, a view or an action: `viewerCalendar(ctx.clockify, ctx.claims)`, with
 * `users.getCurrentUser` in `uses`. The time zone comes from the viewer's token, or from the profile when the token
 * names none: the recorded token of a workspace owner names none, and `ctx.timeZone` is then UTC. The week start is only
 * in the profile. When Clockify does not answer the profile, the page still opens, with UTC and Monday for what is missing, and `assumed` lists them.
 */
export async function viewerCalendar(
  clockify: { readonly users: { getCurrentUser(): PromiseLike<unknown> } },
  claims: { readonly timezone?: unknown },
): Promise<ViewerCalendar> {
  type Settings = { readonly timeZone?: string | null; readonly weekStart?: WeekStart | null };
  let profile: Settings = {};
  try {
    const user = (await clockify.users.getCurrentUser()) as {
      readonly settings?: Settings | null;
    };
    profile = user.settings ?? {};
  } catch (error) {
    // A call outside `uses` is a mistake of the add-on, not a failure of Clockify.
    if (findCause(error, (value) => value instanceof BridgeGuardError)) throw error;
  }
  const claim = typeof claims.timezone === "string" ? claims.timezone.trim() : "";
  const timeZone = claim || profile.timeZone;
  const { weekStart } = profile;
  return {
    timeZone: timeZone || "UTC",
    weekStart: weekStart ?? "MONDAY",
    assumed: [
      ...(timeZone ? [] : (["timeZone"] as const)),
      ...(weekStart ? [] : (["weekStart"] as const)),
    ],
  };
}
