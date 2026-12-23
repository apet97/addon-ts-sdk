import { listAll, text } from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";

/** The longest approver name. */
export const MAX_APPROVER_LENGTH = 100;

type Clients = Awaited<
  ReturnType<Context["settings"]["clockify"]["clients"]["list"]>
>;

/** The active clients, by name. A list that comes incomplete throws. */
export async function activeClients(
  clockify: Pick<Context["settings"]["clockify"], "clients">,
): Promise<Clients> {
  const clients = await listAll(clockify.clients.list, { archived: false });
  return clients.sort((a, b) => a.name.localeCompare(b.name));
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
