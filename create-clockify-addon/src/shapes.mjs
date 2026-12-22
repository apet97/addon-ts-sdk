import { readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { refuse } from "./schema.mjs";

/** The folder with the files of a shape. */
export const shapeFolder = (name) =>
  join(fileURLToPath(new URL("../shapes", import.meta.url)), name);

/**
 * The five kinds of add-ons that a project can start from. Each is a folder in `shapes/` with the files that a person
 * writes. The generator writes the rest, as for every other spec.
 *
 * `shared` names the files that are copies of an example's files. `npm run docs:agents` writes the copies, and
 * `npm run docs:agents:check` fails when one differs, so a shape and its example cannot drift apart in them.
 */
export const shapes = Object.freeze([
  {
    name: "team-report",
    take: "A page that adds up the time of several people for a range of days.",
    leave:
      "Not for one person's own hours, for a check of rules or for a file.",
    shared: {
      "weekly-report": ["icon.svg", "src/lib/subjects.ts"],
      "data-feeds": ["tests/planted.ts"],
    },
  },
  {
    name: "threshold-alert",
    take: "A message, once, when a total reaches a share of its limit.",
    leave:
      "Not for a page that only shows the total, or for a reminder at a fixed time.",
    shared: {
      "budget-alerts": [
        "icon.svg",
        "src/lib/jobs.ts",
        "src/lib/signed-post.ts",
      ],
      "data-feeds": ["src/lib/stored.ts", "tests/planted.ts"],
    },
  },
  {
    name: "bulk-fix",
    take: "A person starts one change of many existing records, after a preview.",
    leave:
      "Not for a change that the add-on makes by itself when a record is saved.",
    shared: {
      "required-fields-audit": ["icon.svg", "src/lib/found.ts"],
      "data-feeds": ["src/lib/stored.ts", "tests/planted.ts"],
    },
  },
  {
    name: "import",
    take: "A person uploads a file once, checks the rows and starts the import.",
    leave:
      "Not for a source that Clockify must follow, such as a calendar (recipe `import-in-step.md`).",
    shared: {
      "csv-time-import": [
        "icon.svg",
        "src/handlers/actions.preview.ts",
        "src/handlers/components.import.actions.cancel.ts",
        "src/handlers/components.import.actions.start.ts",
        "src/handlers/components.import.ts",
        "src/handlers/jobs.import.ts",
        "src/handlers/jobs.resume.ts",
        "src/lib/clockify.ts",
        "src/lib/imports.ts",
        "src/lib/rows.ts",
      ],
      "data-feeds": ["tests/planted.ts"],
    },
  },
  {
    name: "scheduled-export",
    take: "Another tool, such as Excel or payroll, fetches the data again and again.",
    leave:
      "Not when the add-on must push a file to another system (SFTP, a bucket, a mail). Start that without a shape.",
    shared: {
      "data-feeds": [
        "icon.svg",
        "src/handlers/actions.revoke.ts",
        "src/handlers/actions.rotate.ts",
        "src/lib/access.ts",
        "src/lib/csv-cell.ts",
        "src/lib/stored.ts",
        "tests/planted.ts",
      ],
    },
  },
]);

/** A manifest key and a name for a project folder. A key has 2 to 50 characters, so a short name gets the default. */
export function identityOf(directory) {
  const slug = basename(resolve(directory))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-|-$/g, "");
  const key = slug.length >= 2 ? slug : "clockify-addon";
  return {
    key,
    name: key
      .replace(/-/g, " ")
      .replace(/^./, (letter) => letter.toUpperCase()),
  };
}

/** Refuse a folder that holds more than installed packages and a Git repository. */
export async function requireEmpty(directory, code, advice) {
  const present = (await readdir(directory).catch(() => [])).filter(
    (entry) => entry !== "node_modules" && entry !== ".git",
  );
  if (present.length) refuse(code, directory, advice);
}

/** The text of workflow/request.md. */
export function requestText(request) {
  if (typeof request !== "string" || !request.trim())
    refuse("E_WORKFLOW", "request", "Give the feature request as text.");
  return `# Request\n\n${request.replace(/^# Request\s*/, "").trim()}\n`;
}

/** The rows for a reader who chooses a shape: `take` says when, `leave` when not. The guides show the same rows. */
export const shapeRows = shapes.map(({ name, take, leave }) => ({
  name,
  take,
  leave,
}));
