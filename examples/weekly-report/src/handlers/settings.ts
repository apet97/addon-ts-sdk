import { viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { form, html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { signingSecret } from "../lib/delivery.js";
import {
  dayName,
  secretField,
  settingsFields,
  type SettingsValues,
} from "../lib/settings.js";
import { database, readSettings, type Project } from "../lib/store.js";

/** One line for each saved project: its name, or its ID when another saved project has the same name. */
const projectLines = (projects: readonly Project[]) =>
  projects
    .map(({ id, name }) =>
      projects.some((other) => other.id !== id && other.name === name)
        ? id
        : name,
    )
    .join("\n");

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
        projects: projectLines(saved.projects),
        secret: (await signingSecret(ctx)) ?? "",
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
