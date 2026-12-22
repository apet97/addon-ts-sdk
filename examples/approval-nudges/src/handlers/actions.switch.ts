import { userNames } from "@apet97/clockify-addon-sdk/define";
import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { switchFields } from "../lib/forms.js";
import { database, switchPerson } from "../lib/store.js";

const handler: ActionHandler<"actions.switch"> = async (ctx) => {
  const names = await userNames(ctx.clockify);
  const { person, reminders } = parseForm(switchFields(names), ctx.body);
  await database(ctx.db).atomic(switchPerson(ctx, person, reminders === "off"));
  return { message: `Reminders for ${names.get(person)} are ${reminders}.` };
};
export default handler;
