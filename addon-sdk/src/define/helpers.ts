import { isClockifyAdminRole } from "../clockify/clockify-request-wire";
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
 * A map from user ID to name for every user in the workspace, inactive ones too (`users.list` in `uses`). Look up a
 * missing user as you need it, such as `names.get(id) ?? ""`.
 */
export async function userNames(clockify: {
  readonly users: {
    list(request: never): PromiseLike<readonly { id: string; name?: string | null }[]>;
  };
}): Promise<Map<string, string>> {
  const users = await listAll(
    clockify.users.list as (request: {
      status: string;
      "include-roles": boolean;
    }) => PromiseLike<readonly { id: string; name?: string | null }[]>,
    { status: "ALL", "include-roles": false },
  );
  return new Map(users.map((user) => [user.id, user.name ?? ""]));
}

/** Whether the viewer is a workspace owner or admin, from the verified token: `isAdmin(ctx)` in a page or view. */
export function isAdmin(ctx: { readonly claims: { readonly workspaceRole?: unknown } }): boolean {
  return isClockifyAdminRole(ctx.claims.workspaceRole);
}
