import { form, list, rowPart, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
const read = (db: SqlDatabase) => db.run(sql("SELECT id FROM entries ORDER BY id LIMIT ?", [200]));
const first = (db: SqlDatabase) => db.run(sql("SELECT id FROM entries LIMIT 1"));
const show = (rows: readonly { id?: unknown }[]) =>
  table({ caption: "Shown", rows, key: String, empty: "None", columns: [] });
const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  const [some, one] = await Promise.all([read(ctx.db!), first(ctx.db!)]);
  const ids = some.map(({ id }) => String(id));
  const shared = { key: String, empty: "None", value: String };
  return defineComponent({ ...page("components.panel"), body: ["/actions/rename /actions/sweep /api/rules/1/clear", list({ ...shared, label: "l", items: ["a", "b"].slice(0, 1) })] })(ctx);
};
export default handler;
