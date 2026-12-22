import {
  HttpError,
  recordOrGone,
  writeOnce,
  type WriteOnceResult,
} from "@apet97/clockify-addon-sdk/define";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { Context } from "../generated/context.js";
import type { ActionHandler } from "../generated/handlers.js";
import { CalendarProblem } from "../lib/ics.js";
import {
  contentOf,
  entriesOn,
  fingerprint,
  readSettings,
  shownDays,
  type Content,
  type Settings,
} from "../lib/events.js";
import { loadPlan, REFUSALS, refusalKey, type Line } from "../lib/plan.js";
import {
  addRow,
  announce,
  follow,
  forget,
  forgetEntry,
  ownerOf,
  readRows,
  settleRow,
  type Owner,
} from "../lib/store.js";

type Ctx = Context["components.calendar.actions.accept"];
/** Look once: the person waits, and the next plan looks again. */
const AT_ONCE = createClockifyLag({ scale: 0 });

const bodyOf = ({ projectId, taskId, tagIds, ...content }: Content) => ({
  ...content,
  ...(projectId && { projectId }),
  ...(taskId && { taskId }),
  tagIds: [...tagIds],
});

/** Why a write was not done, or undefined when Clockify did not say whether it did it. */
function refusalOf(
  result: Exclude<WriteOnceResult<unknown>, { readonly status: "applied" }>,
): string | undefined {
  switch (result.status) {
    case "refused":
      return `Clockify refused it: ${result.message}`;
    case "rate-limited":
      return "Clockify received too many requests. Accept again in one minute.";
    case "not-sent":
      return "The add-on could not reach Clockify. Accept again.";
    case "unresolved":
      return undefined;
  }
}
const LOST =
  "Clockify did not say whether it did this. The plan shows what Clockify has now.";
const OVERTAKEN =
  "The entry changed in Clockify a moment ago. Look at it again.";

async function create(
  ctx: Ctx,
  owner: Owner,
  { projects, timeZone }: Settings,
  origin: string,
  { occurrence, day, after }: Line & { readonly after: Content },
): Promise<string | undefined> {
  const written = fingerprint(after);
  const place = { occurrence, day };
  const row = { ...place, state: "creating" as const, origin, written };
  // The row comes before the entry, so another accept does not create it too, and a lost answer is not forgotten.
  if (!(await addRow(owner, { ...row, changedAt: ctx.now() })))
    return OVERTAKEN;
  /** The entry that the create made, when its answer was lost: an equal one that belongs to no other event. */
  const made = async () => {
    const linked = new Set(
      (await readRows(owner)).map((other) => other.entryId),
    );
    const entries = await entriesOn(ctx, { from: day, to: day, timeZone });
    for (const [id, entry] of entries)
      if (!linked.has(id) && fingerprint(entry) === written) return { id };
    return undefined;
  };
  const result = await writeOnce<{ id?: string }>(
    () =>
      ctx.clockify.timeEntries.create({
        ...bodyOf(after),
        billable: projects.get(after.projectId ?? "")?.billable ?? false,
      }),
    { lag: AT_ONCE, readBack: made },
  );
  if (result.status === "applied") {
    await settleRow(owner, place, "written", result.value.id);
    return undefined;
  }
  const refusal = refusalOf(result);
  if (refusal === undefined) await settleRow(owner, place, "unsure");
  else await forget(owner, place);
  return refusal ?? LOST;
}

/** The entry in Clockify, or undefined when it is gone. */
const entryIn = (ctx: Ctx, entryId: string) =>
  recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: entryId }));

/** The entry as it is right before a write, or undefined when it is not what the person saw in the plan. */
const unchanged =
  (ctx: Ctx, entryId: string, before: Content | undefined) => async () => {
    const entry = await entryIn(ctx, entryId);
    return entry &&
      before &&
      fingerprint(contentOf(entry)) === fingerprint(before)
      ? entry
      : undefined;
  };

async function update(
  ctx: Ctx,
  owner: Owner,
  { projects }: Settings,
  line: Line & { readonly after: Content; readonly entryId: string },
): Promise<string | undefined> {
  const { occurrence, day, before, after, entryId } = line;
  const next = { occurrence, day, written: fingerprint(after) };
  await announce(owner, entryId, next);
  const result = await writeOnce(
    (entry) =>
      ctx.clockify.timeEntries.update({
        timeEntryId: entryId,
        body: {
          ...timeEntryUpdate.body(entry, {
            ...bodyOf(after),
            ...(before?.projectId !== after.projectId && {
              billable: projects.get(after.projectId ?? "")?.billable ?? false,
            }),
          }),
          // The helper keeps the task that the entry had, and its types know no way to take it off.
          ...(!after.taskId && { taskId: null as never }),
        },
      }),
    {
      read: unchanged(ctx, entryId, before),
      lag: AT_ONCE,
      readBack: unchanged(ctx, entryId, after),
    },
  );
  if (result.status === "applied") {
    // Only now: a move that Clockify refused must stay in the plan of both weeks.
    await follow(owner, entryId, next);
    return undefined;
  }
  if (result.status === "not-needed") return OVERTAKEN;
  return refusalOf(result) ?? LOST;
}

async function remove(
  ctx: Ctx,
  owner: Owner,
  { entryId, before }: Line & { readonly entryId: string },
): Promise<string | undefined> {
  const result = await writeOnce(
    () =>
      ctx.clockify.timeEntries
        .delete({ timeEntryId: entryId })
        .then(() => true),
    {
      read: unchanged(ctx, entryId, before),
      extractId: false,
      lag: AT_ONCE,
      readBack: async () => ((await entryIn(ctx, entryId)) ? undefined : true),
    },
  );
  if (result.status === "not-needed") return OVERTAKEN;
  if (result.status !== "applied") return refusalOf(result) ?? LOST;
  await forgetEntry(owner, entryId);
  return undefined;
}

const DONE = {
  create: "created",
  update: "changed",
  delete: "deleted",
} as const;

const handler: ActionHandler<"components.calendar.actions.accept"> = async (
  ctx,
) => {
  const { day, span, plan: seen } = ctx.body;
  if (span !== "day" && span !== "week")
    throw new HttpError(400, "Accept a day or a week.");
  const settings = await readSettings(ctx);
  let plan;
  try {
    plan = await loadPlan(ctx, settings, shownDays(day, span, settings));
  } catch (error) {
    if (!(error instanceof CalendarProblem)) throw error;
    return { message: `Nothing was written. ${error.message}` };
  }
  if (!plan) return { message: "Nothing was written. Connect your calendar." };
  // The person accepts what they saw. This answer is no error, so that the page shows the new plan.
  if (plan.digest !== seen)
    return {
      message:
        "The calendar or Clockify changed since you opened this plan. Nothing was written. Check the new plan and accept it.",
    };
  const owner = ownerOf(ctx);
  const done = { create: 0, update: 0, delete: 0 };
  const refusals: Record<string, string> = {};
  for (const line of plan.lines) {
    const { write, problem, after, entryId } = line;
    if (!write || problem) continue;
    let refusal: string | undefined;
    if (write === "create" && after)
      refusal = await create(ctx, owner, settings, plan.origin, {
        ...line,
        after,
      });
    else if (write === "update" && after && entryId)
      refusal = await update(ctx, owner, settings, { ...line, after, entryId });
    else if (write === "delete" && entryId)
      refusal = await remove(ctx, owner, { ...line, entryId });
    if (refusal === undefined) done[write]++;
    else refusals[refusalKey(line)] = refusal;
  }
  // The refusals of this accept replace the earlier ones, so none stays longer than it is true.
  await ctx.storage.put(REFUSALS, ctx.userId, refusals);
  const failed = Object.keys(refusals).length;
  const counts = Object.entries(done).flatMap(([write, count]) =>
    count ? [`${count} ${DONE[write as keyof typeof DONE]}`] : [],
  );
  return {
    message: `Entries: ${counts.join(", ") || "none written"}.${failed ? ` Not written: ${failed}. The plan says why.` : ""}`,
  };
};
export default handler;
