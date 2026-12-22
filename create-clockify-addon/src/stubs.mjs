import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, tokens } from "./code.mjs";
import { loadTypeScript } from "./project-tools.mjs";
import { routeTests } from "./e2e.mjs";
import { project } from "./project.mjs";
import { refuse } from "./schema.mjs";
import { unstyled } from "./text.mjs";
import { routeSamples } from "./typescript.mjs";

const routeTestFile = "routes.test.ts";
/** Handler kinds whose generated stub does nothing useful, so no request can be met by it. */
export const logicSlots = new Set([
  "Webhook",
  "Job",
  "Action",
  "View",
  "Link",
  "LinkSubmit",
  "ProjectionChanged",
  "ProjectionReconciled",
]);

/** The code of a file without its format, because a project has its own Prettier settings. */
const parsed = async (ts, file, text) => parse(ts, await unstyled(file, text));
const read = (directory, file) =>
  readFile(join(directory, file), "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });

function typescript(directory) {
  return (
    loadTypeScript(directory) ??
    refuse(
      "E_SCOPE_CHECK_UNAVAILABLE",
      directory,
      "Install typescript in the project to read its handlers and tests.",
    )
  );
}

/** Whether the generator put a form or a button on a page. A view of the page only answers requests. */
const drawsAction = (page, slots) =>
  Boolean(page.forms) ||
  slots.some(
    ({ type, id, calledBy, unoffered }) =>
      type === "Action" &&
      id.startsWith(page.id + ".") &&
      !calledBy &&
      !unoffered,
  );

/**
 * The one rule for a handler that nobody wrote. `untouched` holds each handler file that still has the code of the
 * generated stub. `hollow` lists those that the add-on cannot do its work with: a handler that declares Clockify
 * calls, a webhook, job, action, view or link, a hook of a projection, and a page that shows only its title
 * (`titleOnly`), also when it has a view of its own. A lifecycle hook may stay empty, and so may a page on which the
 * generator put a form or a button.
 */
export async function handlerStubs(directory, plan) {
  // Before the first npm install there can be no TypeScript. Then a changed comment counts as code.
  const ts = loadTypeScript(directory);
  const codeOf = async (file, text) =>
    ts ? tokens(ts, await parsed(ts, file, text)) : unstyled(file, text);
  const generated = project(plan, {});
  const untouched = new Set();
  const hollow = [];
  for (const slot of plan.slots) {
    if (slot.start) continue;
    const file = `src/handlers/${slot.id}.ts`;
    const text = await read(directory, file);
    if (text === undefined) continue;
    if ((await codeOf(file, text)) !== (await codeOf(file, generated[file])))
      continue;
    untouched.add(file);
    const titleOnly =
      slot.type === "Component" && !drawsAction(slot, plan.slots);
    if (slot.uses.length || logicSlots.has(slot.type) || titleOnly)
      hollow.push({
        id: slot.id,
        type: slot.type,
        file,
        uses: slot.uses,
        titleOnly,
      });
  }
  return { untouched, hollow };
}

/** The routes whose test in tests/routes.test.ts is still the generated one, which accepts every answer below 500. */
export async function untouchedRoutes(directory, plan) {
  const text = await read(directory, join("tests", routeTestFile));
  if (text === undefined) return [];
  const ts = typescript(directory);
  const codeOf = async (code) =>
    (await parsed(ts, routeTestFile, code)).statements.map((statement) =>
      tokens(ts, statement),
    );
  const written = new Set(await codeOf(text));
  const untouched = [];
  for (const sample of routeSamples(plan.slots)) {
    const test = (await codeOf(routeTests([sample]))).at(-1);
    if (written.has(test))
      untouched.push({ method: sample.method, path: sample.path });
  }
  return untouched;
}
