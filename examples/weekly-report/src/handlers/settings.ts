import { viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { form, html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { SIGNING_SECRET } from "../lib/delivery.js";
import {
  dayName,
  secretField,
  settingsFields,
  type SettingsValues,
} from "../lib/settings.js";
import { database, readSettings } from "../lib/store.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const saved = await readSettings(database(ctx.db), {
    workspaceId: ctx.workspaceId,
    addonId: ctx.addonId,
  });
  const values: Partial<SettingsValues> & { secret?: string } = saved
    ? {
        destination:
          saved.destination.kind === "url" ? saved.destination.url : "",
        day: dayName(saved.day),
        hour: saved.hour,
        timeZone: saved.timeZone,
        projects: saved.projects.map(({ name }) => name).join("\n"),
        secret: (await ctx.secrets.get(SIGNING_SECRET)) ?? "",
      }
    : {
        timeZone: (await viewerCalendar(ctx.clockify, ctx.claims)).timeZone,
      };
  return defineComponent({
    ...page("settings"),
    body: [
      html`<p>
        Each week the add-on builds a report of the last full week: the time and
        the billable amount of each project and each user. The week starts on
        the first day of the week in the workspace settings.
      </p>`,
      saved
        ? ""
        : html`<p>
            Save the settings to start. The first save makes the signing secret.
          </p>`,
      form({
        id: "save",
        action: "/actions/save",
        fields: saved ? [...settingsFields, secretField] : settingsFields,
        submit: "Save settings",
        values,
      }),
    ],
  })(ctx);
};
export default handler;
