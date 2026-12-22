import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { people } from "../lib/people.js";
import { CONFIG, PEOPLE } from "../lib/periods.js";
import { fromForm, rosterOf, settingsFields } from "../lib/settings.js";

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const config = await people(ctx.storage);
  const roster = await rosterOf(ctx.clockify, config);
  const values = parseForm(settingsFields(roster), ctx.body);
  const saved = fromForm(values, ctx.outside.payroll);
  if ("error" in saved) throw new FormError({ destination: saved.error });
  const duties = new Set([...saved.managers, ...saved.payroll]);
  const names = { ...config.names };
  for (const { id, name } of roster) if (duties.has(id)) names[id] = name;
  await ctx.storage.put(CONFIG, PEOPLE, { ...saved, names });
  return {
    message: `Saved ${saved.managers.length} managers and ${saved.payroll.length} payroll officers.`,
  };
};
export default handler;
