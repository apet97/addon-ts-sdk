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
  const entries = await flaggedThisWeek(database(ctx.db), ctx.workspaceId, now);
  return defineComponent({
    ...page("components.flagged"),
    body: [
      html`<p>
        Entries longer than ${String(ctx.settings.thresholdHours)} hours, tagged
        long-entry, that start in the week of
        ${weekStart(now).toISOString().slice(0, 10)} (UTC).
      </p>`,
      html`<p>
        A new threshold decides for each entry when it is next saved. Until
        then, the entry keeps the flag it has.
      </p>`,
      ...(entries.length > MAX_ROWS
        ? [
            html`<p>
              Only the ${String(MAX_ROWS)} longest entries are listed.
            </p>`,
          ]
        : []),
      blocks({
        label: "Flagged entries",
        items: entries.slice(0, MAX_ROWS),
        empty: "No flagged entries this week.",
        key: (entry) => entry.entryId,
        order: (a, b) => b.seconds - a.seconds,
        value: (entry) =>
          `${entry.userId} · ${entry.start.slice(0, 16).replace("T", " ")} UTC · ${length(entry.seconds)}`,
      }),
    ],
  })(ctx);
};
export default handler;
