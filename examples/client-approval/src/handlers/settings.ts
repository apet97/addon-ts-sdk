import { form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import {
  activeClients,
  approverFields,
  approvers,
  MAX_CLIENT_PAGES,
} from "../lib/approvers.js";
import { PAGE_SIZE } from "../lib/requests.js";
import { database } from "../lib/reviews.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const { clients, complete } = await activeClients(ctx.clockify);
  const named = await approvers(database(ctx.db), ctx.workspaceId);
  return defineComponent({
    ...page("settings"),
    body: [
      "Name the person at each client who approves timesheets. When a timesheet with time for that client is submitted, the add-on prepares a link for that person. Leave a field empty for a client without an approver. A change applies to the next submissions.",
      ...(complete
        ? []
        : [
            `Only the first ${MAX_CLIENT_PAGES * PAGE_SIZE} active clients are shown.`,
          ]),
      form({
        id: "approvers",
        action: "/actions/save",
        fields: approverFields(clients),
        submit: "Save approvers",
        values: Object.fromEntries(
          [...named].map(([id, approver]) => [`client-${id}`, approver]),
        ),
      }),
    ],
  })(ctx);
};
export default handler;
