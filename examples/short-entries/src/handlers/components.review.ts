import {
  html,
  list as blocks,
  MAX_ROWS,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, shortEntries } from "../lib/short.js";

const minutes = (seconds: number) =>
  `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

const handler: ComponentHandler<"components.review"> = async (ctx) => {
  const [workspace, entries] = await Promise.all([
    ctx.clockify.workspaces.get(),
    shortEntries(
      database(ctx.db),
      ctx.workspaceId,
      ctx.settings.minimumMinutes,
      MAX_ROWS + 1,
    ),
  ]);
  return defineComponent({
    ...page("components.review"),
    body: [
      html`<p>
        ${workspace.name ?? ""}: entries shorter than
        ${String(ctx.settings.minimumMinutes)} minutes.
      </p>`,
      ...(entries.length > MAX_ROWS
        ? [
            html`<p>
              Only the ${String(MAX_ROWS)} shortest entries are listed.
            </p>`,
          ]
        : []),
      blocks({
        label: "Short entries",
        items: entries.slice(0, MAX_ROWS),
        empty: "No short entries.",
        key: (entry) => entry.entryId,
        order: (a, b) => a.seconds - b.seconds,
        value: (entry) => `${entry.person} · ${minutes(entry.seconds)}`,
      }),
    ],
  })(ctx);
};
export default handler;
