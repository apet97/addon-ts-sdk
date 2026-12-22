import { BridgeGuardError } from "../clockify115/guard";
import { isClockifyAdminRole } from "../clockify/clockify-request-wire";
import type { ClockifyAddonClaims } from "../clockify/clockify-signature-parser";
import { findCause } from "../shared/cause";
import { digest } from "../shared/digest";
import { once } from "../shared/once";
import { distinctNames } from "./people";
import { entryHours, listAll } from "./reports";

const loadUpdates = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/updates"));

type Billable = {
  readonly billable?: boolean | null;
  readonly hourlyRate?: { readonly amount?: number | null } | null;
  readonly timeInterval?: { readonly start?: string | null; readonly end?: string | null } | null;
};

/**
 * What a finished entry bills, in major units of `hourlyRate.currency`: `hours` (by default its duration) times its own
 * `hourlyRate`, which Clockify gives in minor units (5000 is 50.00 an hour). 0 for a non-billable entry or one without a
 * rate. Entries can have different currencies, because a client can have its own: keep one total for each
 * `hourlyRate.currency`. Pass rounded hours to bill a rounded duration. Round the total, not each entry, with `round`.
 */
export function billableAmount(entry: Billable, hours = entryHours(entry)): number {
  const cents = entry.hourlyRate?.amount;
  return entry.billable && typeof cents === "number" && Number.isFinite(cents)
    ? (cents * hours) / 100
    : 0;
}

/**
 * A short text that changes when anybody changes the entry: its times, description, project, task, tags, type, billable
 * flag or a custom field. A person decides from what a page showed, and the entry can change before the click. So put
 * this text into a hidden field beside the entry, and compare it in `read` of `writeOnce`, directly before the write.
 *
 * It takes an entry of `timeEntries.get`, `timeEntries.listForUser` or `timeEntriesIn`. For one that lacks a field, as
 * the payload of a webhook can, it throws the `UnsafeUpdateError` of the Clockify SDK.
 */
export async function entryFingerprint(entry: object): Promise<string> {
  const { timeEntryUpdate } = await loadUpdates();
  const { start, end, description, tagIds, customFields, ...rest } = timeEntryUpdate.body(entry);
  // Two answers can write a time or an empty text in another way, and can list the tags and fields in another order.
  const values = customFields?.map(({ customFieldId, value }) => [customFieldId, value]);
  const inOrder = (items: readonly unknown[] = []) =>
    items.map((item) => JSON.stringify(item)).sort();
  return digest(
    JSON.stringify({
      ...rest,
      start: Date.parse(start),
      end: end && Date.parse(end),
      description: description || undefined,
      tagIds: inOrder(tagIds),
      customFields: inOrder(values?.filter(([, value]) => value !== null && value !== "")),
    }),
  );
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
}

/** The calendar for a page that opens with a guess rather than not at all. */
export interface AssumedCalendar extends ViewerCalendar {
  /** Whether nobody told the time zone or the week start, so that UTC or Monday stands in. Say so on the page. */
  readonly assumed: boolean;
}

type ProfileReader = { readonly users: { getCurrentUser(): PromiseLike<unknown> } };
type ZoneClaim = { readonly timezone?: unknown };

/**
 * How the viewer reads a calendar, for a page, a view or an action: `viewerCalendar(ctx.clockify, ctx.claims)`, with
 * `users.getCurrentUser` in `uses`. The time zone comes from the viewer's token, or from the profile when the token
 * names none: the recorded token of a workspace owner names none, and `ctx.timeZone` is then UTC. The week start is only
 * in the profile.
 *
 * When Clockify does not give the profile, it throws, as every read does. So a page asks the person to try again, and
 * an action writes nothing for the wrong days. In a profile without a time zone or a week start, UTC and Monday count.
 *
 * A page that shows something rather than nothing passes `{ assumeUtc: true }`. UTC and Monday then stand in for what
 * nobody told, and `assumed` is true. Never write from such a calendar.
 */
export function viewerCalendar(clockify: ProfileReader, claims: ZoneClaim): Promise<ViewerCalendar>;
export function viewerCalendar(
  clockify: ProfileReader,
  claims: ZoneClaim,
  options: { readonly assumeUtc: true },
): Promise<AssumedCalendar>;
export async function viewerCalendar(
  clockify: ProfileReader,
  claims: ZoneClaim,
  options?: { readonly assumeUtc: true },
): Promise<ViewerCalendar | AssumedCalendar> {
  type Profile = {
    readonly settings?: {
      readonly timeZone?: string | null;
      readonly weekStart?: WeekStart | null;
    } | null;
  };
  let user: Profile = {};
  try {
    user = (await clockify.users.getCurrentUser()) as Profile;
  } catch (error) {
    // A call outside `uses` is a mistake of the add-on, not a failure of Clockify.
    if (!options?.assumeUtc || findCause(error, (value) => value instanceof BridgeGuardError))
      throw error;
  }
  const claim = typeof claims.timezone === "string" ? claims.timezone.trim() : "";
  const timeZone = claim || user.settings?.timeZone;
  const weekStart = user.settings?.weekStart;
  const calendar = { timeZone: timeZone || "UTC", weekStart: weekStart ?? "MONDAY" };
  return options?.assumeUtc ? { ...calendar, assumed: !timeZone || !weekStart } : calendar;
}
