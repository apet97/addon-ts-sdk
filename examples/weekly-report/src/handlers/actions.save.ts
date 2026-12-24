import { randomBytes } from "node:crypto";
import { recordOrGone } from "@apet97/clockify-addon-sdk/define";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import {
  looksLikeClockifyId,
  matchByName,
} from "@apet97/clockify115-sdk/resolve";
import type { Context } from "../generated/context.js";
import type { ActionHandler } from "../generated/handlers.js";
import { LIST_LIMIT, listed, readFailure } from "../lib/clockify.js";
import { SIGNING_SECRET, signingSecret } from "../lib/delivery.js";
import {
  dayNamed,
  MAX_PROJECTS,
  settingsFields,
  type SettingsValues,
} from "../lib/settings.js";
import {
  database,
  readSettings,
  saveSettings,
  type Project,
} from "../lib/store.js";

const LAST_HOUR = 23;
const SECRET_BYTES = 32;
const LIMIT = LIST_LIMIT.toLocaleString("en");

/** A project read by its ID, archived or not, as an ID in the list is. Undefined when Clockify has no such project. */
async function projectById(
  clockify: Context["actions.save"]["clockify"],
  projectId: string,
): Promise<Project | undefined> {
  const found = await recordOrGone(() => clockify.projects.get({ projectId }));
  return found?.id && found.name
    ? { id: found.id, name: found.name }
    : undefined;
}

async function resolve(
  clockify: Context["actions.save"]["clockify"],
  lines: readonly string[],
  known: readonly Project[],
): Promise<Project[] | string> {
  const { items, complete } = await listed((request) =>
    clockify.projects.list(request),
  );
  const projects = items.flatMap(({ id, name, archived }) =>
    id && name ? [{ id, name, archived: archived === true }] : [],
  );
  const found = new Map<string, Project>();
  const problems: string[] = [];
  for (const line of lines) {
    // A saved project keeps its line, also when it is archived now or past the read limit.
    const named = known.filter(({ name }) => name === line);
    const saved = named.length === 1 ? named[0] : undefined;
    // After a rename or a delete, another project can have its name.
    const renamed =
      saved &&
      !projects.some(({ id, name }) => id === saved.id && name === line);
    const other =
      renamed &&
      projects.find(
        ({ id, name, archived }) =>
          name === line && id !== saved.id && !archived,
      );
    if (other) {
      problems.push(
        `The saved settings have the project ${saved.id} as ${line}, and the project ${other.id} has this name now. Enter the ID of the one to include.`,
      );
      continue;
    }
    const project = saved ?? projects.find(({ id }) => id === line);
    if (project) {
      found.set(project.id, { id: project.id, name: project.name });
      continue;
    }
    // Past the read limit, an ID can still be read directly.
    if (!complete && looksLikeClockifyId(line)) {
      const direct = await projectById(clockify, line);
      if (direct) found.set(direct.id, direct);
      else problems.push(`${line} is not the ID of a project.`);
      continue;
    }
    const match = matchByName(projects, line);
    switch (match.kind) {
      case "one":
        // Past the read limit another project may have the same name, so only an ID is certain.
        if (!complete) {
          problems.push(
            `The workspace has more than ${LIMIT} projects, so another may also be named ${line}. Enter the project ID, for example ${match.entity.id} for the one the add-on found.`,
          );
          break;
        }
        found.set(match.entity.id, {
          id: match.entity.id,
          name: match.entity.name,
        });
        break;
      case "none":
        problems.push(
          complete ||
            matchByName(projects, line, { includeArchived: true }).kind !==
              "none"
            ? `${line} is not the name of an active project or the ID of a project.`
            : `${line} is not among the first ${LIMIT} projects that the add-on reads.`,
        );
        break;
      case "many":
        problems.push(
          `${match.matches.length} projects have the name ${line}. Enter the project ID.`,
        );
        break;
    }
  }
  return problems.length > 0 ? problems.join(" ") : [...found.values()];
}

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const values = parseForm(settingsFields, ctx.body);
  const destination = values.destination.trim();
  const errors: Partial<Record<keyof SettingsValues, string>> = {};
  const unsafe = destination && ctx.outside.receiver.problem(destination);
  if (unsafe)
    errors.destination = `The add-on does not send to this URL: ${unsafe}.`;
  if (
    !Number.isInteger(values.hour) ||
    values.hour < 0 ||
    values.hour > LAST_HOUR
  )
    errors.hour = `Enter a whole hour from 0 to ${LAST_HOUR}.`;
  try {
    startOfDayIn("2000-01-01", values.timeZone);
  } catch {
    errors.timeZone = "Enter a valid time zone, such as Europe/Berlin.";
  }
  const lines = [
    ...new Set(
      values.projects
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  if (lines.length > MAX_PROJECTS)
    errors.projects = `Enter at most ${MAX_PROJECTS} projects.`;
  if (Object.keys(errors).length > 0) throw new FormError(errors);
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  let projects: Project[] | string = [];
  if (lines.length > 0)
    try {
      const known = (await readSettings(db, installation))?.projects ?? [];
      projects = await resolve(ctx.clockify, lines, known);
    } catch (error) {
      const failure = await readFailure(error);
      if (!failure) throw error;
      projects =
        failure.kind === "refused"
          ? "Clockify did not let the add-on read the projects."
          : failure.retryAfterMs === undefined
            ? `${failure.problem} Try again.`
            : `${failure.problem} Try again in ${Math.ceil(failure.retryAfterMs / 1_000)} s.`;
    }
  if (typeof projects === "string") throw new FormError({ projects });
  // The first save makes the signing secret, and later saves keep it.
  if ((await signingSecret(ctx)) === undefined)
    await ctx.secrets.put(
      SIGNING_SECRET,
      randomBytes(SECRET_BYTES).toString("base64url"),
    );
  await saveSettings(db, installation, {
    destination: destination
      ? { kind: "url", url: destination }
      : { kind: "none" },
    day: dayNamed(values.day),
    hour: values.hour,
    timeZone: values.timeZone,
    projects,
  });
  return {
    message: `The settings are saved. Each report includes ${projects.length > 0 ? `${projects.length} projects` : "all projects"}.`,
  };
};
export default handler;
