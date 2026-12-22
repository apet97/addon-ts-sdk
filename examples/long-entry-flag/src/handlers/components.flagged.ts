import {
  html,
  list as blocks,
  MAX_ROWS,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, flaggedThisWeek, weekStart } from "../lib/flags.js";

const length = (seconds: number) =>
  `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;

const handler: ComponentHandler<"components.flagged"> = async (ctx) => {
  const now = ctx.now();
  const { thresholdHours } = ctx.settings;
  const week = weekStart(now).toISOString().slice(0, 10);
  const entries = await flaggedThisWeek(database(ctx.db), ctx.workspaceId, now);
  return defineComponent({
    ...page("components.flagged"),
    body: [
      thresholdHours > 0
        ? html`<p>
            Entries longer than ${String(thresholdHours)} hours, tagged
            long-entry, that start in the week of ${week} (UTC).
          </p>`
        : html`<p>
            No threshold is set, so nothing is flagged. The list shows the
            entries that were flagged before and start in the week of ${week}
            (UTC).
          </p>`,
      html`<p>
        A new threshold decides for each entry when it is next saved. Until
        then, the entry keeps the flag it has.
      </p>`,
      blocks({
        label: "Flagged entries",
        items: entries.slice(0, MAX_ROWS),
        total: entries.length,
        empty: "No flagged entries this week.",
        key: (entry) => entry.entryId,
        order: (a, b) => b.seconds - a.seconds,
        value: (entry) =>
          `${entry.person} · ${entry.start.slice(0, 16).replace("T", " ")} UTC · ${length(entry.seconds)}`,
      }),
    ],
  })(ctx);
};
export default handler;
