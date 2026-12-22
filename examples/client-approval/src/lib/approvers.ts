import { COMPLETE_LIST, text } from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { Context } from "../generated/context.js";
import { PAGE_SIZE } from "./requests.js";

/** Pages of clients that the settings page reads. */
export const MAX_CLIENT_PAGES = policy.addon.approverPages;
/** The longest approver name. */
export const MAX_APPROVER_LENGTH = 100;

type Clients = Awaited<
  ReturnType<Context["settings"]["clockify"]["clients"]["list"]>
>;

/** The active clients, by name, and whether the bounded walk read all of them. A page that comes incomplete throws. */
export async function activeClients(
  clockify: Pick<Context["settings"]["clockify"], "clients">,
) {
  const clients: Clients = [];
  let complete = true;
  for await (const { items } of iterPages(
    (page: PaginatedRequest) =>
      clockify.clients.list({ ...page, archived: false }),
    {},
    {
      ...COMPLETE_LIST,
      pageSize: PAGE_SIZE,
      maxPages: MAX_CLIENT_PAGES,
      onTruncated: () => (complete = false),
    },
  ))
    clients.push(...items);
  return {
    clients: clients.sort((a, b) => a.name.localeCompare(b.name)),
    complete,
  };
}

/** One text field for each client, with the ID client-<client ID>. An empty field means no approver. */
export function approverFields(clients: Clients) {
  return clients.map(({ id, name }) =>
    text({
      id: `client-${id}`,
      name,
      value: "",
      placeholder: "Name of the approver",
    }),
  );
}

/** The saved approver of each client. */
export async function approvers(
  db: SqlDatabase,
  workspaceId: string,
): Promise<ReadonlyMap<string, string>> {
  const rows = await db.run(
    sql("SELECT client_id, approver FROM approvers WHERE workspace_id = ?", [
      workspaceId,
    ]),
  );
  return new Map(
    rows.map((row) => [
      sqlText(row.client_id, "client_id"),
      sqlText(row.approver, "approver"),
    ]),
  );
}
