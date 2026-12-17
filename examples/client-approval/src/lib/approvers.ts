import { text } from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";
import { PAGE_SIZE } from "./requests.js";

/** Pages of clients that the settings page reads. */
export const MAX_CLIENT_PAGES = 4;
/** The longest approver name. */
export const MAX_APPROVER_LENGTH = 100;

type Clients = Awaited<
  ReturnType<Context["settings"]["clockify"]["clients"]["list"]>
>;

/** The active clients, by name, and whether the bounded walk read all of them. */
export async function activeClients(
  clockify: Pick<Context["settings"]["clockify"], "clients">,
) {
  const clients: Clients = [];
  for (let page = 1; page <= MAX_CLIENT_PAGES; page++) {
    const items = await clockify.clients.list({
      archived: false,
      page,
      "page-size": PAGE_SIZE,
    });
    clients.push(...items);
    if (items.length < PAGE_SIZE) break;
  }
  return {
    clients: clients.sort((a, b) => a.name.localeCompare(b.name)),
    complete: clients.length < MAX_CLIENT_PAGES * PAGE_SIZE,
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

/** Save the approver of each listed client, and remove the empty ones. */
export async function saveApprovers(
  db: SqlDatabase,
  workspaceId: string,
  named: ReadonlyMap<string, string>,
) {
  await db.atomic(
    [...named].map(([clientId, approver]) =>
      approver
        ? sql(
            "INSERT INTO approvers (workspace_id, client_id, approver, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, client_id) DO UPDATE SET approver = excluded.approver, updated_at = excluded.updated_at",
            [workspaceId, clientId, approver, Date.now()],
          )
        : sql(
            "DELETE FROM approvers WHERE workspace_id = ? AND client_id = ?",
            [workspaceId, clientId],
          ),
    ),
  );
}
