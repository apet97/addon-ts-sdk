import type { ClockifyInstallationRecord } from "../clockify/clockify-installation-store";
import type { ClockifyTokenCodec } from "../clockify/clockify-installation-store";
import { rotations, transformTokens } from "../clockify/stored-tokens";
import type { AddonErrorReporter } from "../shared/addon";
import { AddonStorageError } from "../shared/errors";
import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "../stores/sql";
import { KIT_COLLECTIONS } from "./kit-collections";
import { secretContext } from "./secrets";

const PAGE = 100;

/** Each row of a table, in pages, because an answer of D1 has a limit. The key columns give the order. */
async function* pages(db: SqlDatabase, from: string, keys: readonly string[], where = "") {
  const order = keys.join(", ");
  for (let last: string[] | undefined; ;) {
    const after = last && `(${order}) > (${keys.map(() => "?").join(", ")})`;
    const conditions = [where, after].filter(Boolean).join(" AND ");
    const rows = await db.run(
      sql(
        `SELECT * FROM ${from}${conditions && ` WHERE ${conditions}`} ORDER BY ${order} LIMIT ${PAGE}`,
        last,
      ),
    );
    if (rows.length) yield rows;
    if (rows.length < PAGE) return;
    last = keys.map((key) => sqlText(rows.at(-1)![key], key));
  }
}

function installation(row: SqlRow): ClockifyInstallationRecord {
  const backendUrl = sqlOptionalText(row.backend_url, "backend_url");
  const hooks = sqlOptionalText(row.webhooks_json, "webhooks_json");
  return {
    workspaceId: sqlText(row.workspace_id, "workspace_id"),
    addonId: sqlText(row.addon_id, "addon_id"),
    addonUserId: sqlText(row.addon_user_id, "addon_user_id"),
    asUser: sqlText(row.as_user, "as_user"),
    apiUrl: sqlText(row.api_url, "api_url"),
    authToken: sqlText(row.auth_token, "auth_token"),
    installedAt: sqlInt(row.installed_at, "installed_at"),
    ...(backendUrl !== undefined && { backendUrl }),
    ...(hooks !== undefined && { webhooks: JSON.parse(hooks) }),
  };
}

/**
 * With a rotating codec, save each stored token and secret with the new key. Only a value that is still the one that was
 * read changes, so an uninstall or a new token meanwhile wins. A start after that finds nothing to change.
 */
export async function rotateKey(
  db: SqlDatabase | undefined,
  codec: ClockifyTokenCodec | undefined,
  report: AddonErrorReporter,
) {
  const keys = codec && rotations.get(codec);
  if (!db || !keys) return;
  const { newCodec, oldCodec } = keys;
  const closed = new Set<string>();
  const renew = async (value: string, context: string) => {
    try {
      await newCodec.decode(value, context);
      return value;
    } catch {
      return newCodec.encode(await oldCodec.decode(value, context), context);
    }
  };
  async function convert(
    rows: AsyncIterable<readonly SqlRow[]>,
    change: (row: SqlRow) => Promise<SqlStatement | undefined>,
  ) {
    for await (const page of rows) {
      const changes = await Promise.all(
        page.map((row) =>
          change(row).catch(() => {
            closed.add(sqlText(row.workspace_id, "workspace_id"));
            return undefined;
          }),
        ),
      );
      const statements = changes.filter((item) => item !== undefined);
      if (statements.length) await db!.atomic(statements);
    }
  }
  await convert(pages(db, "clockify_installations", ["workspace_id", "addon_id"]), async (row) => {
    const stored = installation(row);
    const next = await transformTokens(stored, renew);
    if (JSON.stringify(next) === JSON.stringify(stored)) return;
    return sql(
      "UPDATE clockify_installations SET auth_token = ?, webhooks_json = ? WHERE workspace_id = ? AND addon_id = ? AND auth_token = ?",
      [
        next.authToken,
        next.webhooks === undefined ? null : JSON.stringify(next.webhooks),
        stored.workspaceId,
        stored.addonId,
        stored.authToken,
      ],
    );
  });
  await convert(
    pages(
      db,
      "clockify_addon_data",
      ["workspace_id", "addon_id", "item_key"],
      `collection = '${KIT_COLLECTIONS.secrets}'`,
    ),
    async (row) => {
      const [workspaceId, addonId, name, stored] = [
        "workspace_id",
        "addon_id",
        "item_key",
        "value_json",
      ].map((column) => sqlText(row[column], column)) as [string, string, string, string];
      const next = JSON.stringify(
        await renew(JSON.parse(stored) as string, secretContext(workspaceId, addonId, name)),
      );
      if (next === stored) return;
      return sql(
        "UPDATE clockify_addon_data SET value_json = ? WHERE workspace_id = ? AND addon_id = ? AND collection = ? AND item_key = ? AND value_json = ?",
        [next, workspaceId, addonId, KIT_COLLECTIONS.secrets, name, stored],
      );
    },
  );
  report(
    new AddonStorageError(
      closed.size
        ? `Neither the new key nor the old one opens what is stored for ${closed.size === 1 ? "workspace" : "the workspaces"} ${[...closed].join(", ")}. Keep both keys, and find the one that saved it.`
        : "Each stored token and secret has the new key now. Set ADDON_KEY to the value of ADDON_KEY_NEW and remove ADDON_KEY_NEW. With a codec of your own, use the new codec alone.",
    ),
    { source: "storage" },
  );
}
