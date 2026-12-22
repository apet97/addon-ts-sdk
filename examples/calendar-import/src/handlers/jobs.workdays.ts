import { forEachRecord, recordOrGone } from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import type { JobHandler } from "../generated/handlers.js";

const WORKWEEK = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];

/** A length such as PT7H30M in milliseconds. */
function lengthOf(text: string | null | undefined): number | undefined {
  const match = /^PT(?=\d)(?:(\d+)H)?(?:(\d+)M)?$/.exec(text ?? "");
  if (!match) return undefined;
  const [, hours = 0, minutes = 0] = match;
  return (Number(hours) * 60 + Number(minutes)) * 60_000;
}

/**
 * Read the working day of each person who connected a calendar, or of the one person who connected it now. Clockify
 * answers a member's own request for their profile with 403, so the page cannot read it.
 */
const handler: JobHandler<"jobs.workdays"> = async (ctx) => {
  const { userId } = (ctx.data ?? {}) as { readonly userId?: string };
  const [people = []] = await ctx.fencedAtomic([
    sql("SELECT user_id FROM calendar_people WHERE workspace_id = ?", [
      ctx.workspaceId,
    ]),
  ]);
  const ids = people
    .map((row) => sqlText(row.user_id, "user_id"))
    .filter((id) => userId === undefined || id === userId);
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const usual = (workspaceSettings ?? {}) as {
    readonly workCapacity?: string | null;
  };
  await forEachRecord(ids, async (id) => {
    const profile = await recordOrGone(() =>
      ctx.clockify.memberProfiles.get({ userId: id }),
    );
    // The person left the workspace.
    if (!profile) return;
    await ctx.fencedAtomic([
      sql(
        "UPDATE calendar_people SET capacity_ms = ?, working_days = ? WHERE workspace_id = ? AND user_id = ?",
        [
          lengthOf(profile.workCapacity) ??
            lengthOf(usual.workCapacity) ??
            8 * 3_600_000,
          JSON.stringify(profile.workingDays ?? WORKWEEK),
          ctx.workspaceId,
          id,
        ],
      ),
    ]);
  });
  return { people: ids.length };
};
export default handler;
