import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { CONFIG, PEOPLE } from "../lib/periods.js";
import { fromForm, settingsFields } from "../lib/settings.js";
import { members } from "../lib/time.js";

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const values = parseForm(
    settingsFields(await members(ctx.clockify)),
    ctx.body,
  );
  const saved = fromForm(values, ctx.outside.payroll);
  if ("error" in saved) throw new FormError({ destination: saved.error });
  await ctx.storage.put(CONFIG, PEOPLE, { ...saved });
  return {
    message: `Saved ${saved.managers.length} managers and ${saved.payroll.length} payroll officers.`,
  };
};
export default handler;
