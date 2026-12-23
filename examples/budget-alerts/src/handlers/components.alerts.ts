import { form, html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { alertCount, alerts, budgets, database } from "../lib/budgets.js";
import {
  acknowledgeField,
  alertColumns,
  at,
  budgetColumns,
} from "../lib/views.js";

/** The recompute runs every hour. After this time without a success, something keeps it from it. */
const LATE_MS = 2 * 3_600_000;

const handler: ComponentHandler<"components.alerts"> = async (ctx) => {
  const db = database(ctx.db);
  const raised = await alerts(db, ctx.workspaceId);
  // Also those that so many newer ones follow that the table does not show them.
  const open = await alerts(db, ctx.workspaceId, { unacknowledged: true });
  const rows = await budgets(db, ctx.workspaceId);
  // 0 before the first recompute. The table then says so for each budget.
  const recomputedAt = Math.max(
    0,
    ...rows.map((budget) => budget.recomputedAt ?? 0),
  );
  const late = recomputedAt > 0 && ctx.now() - recomputedAt > LATE_MS;
  return defineComponent({
    ...page("components.alerts"),
    body: [
      ...(recomputedAt > 0
        ? [html`<p>Last recompute: ${at(recomputedAt)}.</p>`]
        : []),
      ...(late
        ? [
            html`<p>
              <strong
                >No recompute succeeded in the last two hours, so the use can be
                old and a period can be over. The add-on tries again every hour.
                Its log has the error.</strong
              >
            </p>`,
          ]
        : []),
      table({
        caption: late
          ? "Budgets as the add-on last knew them"
          : "Budgets in their current period",
        columns: budgetColumns,
        rows,
        key: ({ projectId, unit }) => `${projectId}:${unit}`,
        order: (a, b) =>
          a.projectName.localeCompare(b.projectName) ||
          a.unit.localeCompare(b.unit),
        empty:
          "No project has an active manual time or money estimate. Add one to a project in Clockify, then run Recompute in the add-on settings.",
      }),
      table({
        caption: "Alerts, newest first",
        columns: alertColumns,
        rows: raised,
        total: await alertCount(db, ctx.workspaceId),
        key: ({ id }) => id,
        order: (a, b) => b.number - a.number,
        empty: "No alerts yet.",
      }),
      ...(open.length
        ? [
            form({
              id: "acknowledge",
              action: "/actions/acknowledge",
              fields: [acknowledgeField(open)],
              submit: "Acknowledge",
              values: {},
            }),
          ]
        : []),
    ],
  })(ctx);
};
export default handler;
