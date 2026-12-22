import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadTypeScript, parse, tokens } from "./code.mjs";
import { routeTests } from "./e2e.mjs";
import { project } from "./project.mjs";
import { refuse } from "./schema.mjs";
import { unstyled } from "./text.mjs";
import { routeSamples } from "./typescript.mjs";
import { namesRoute, writtenPaths } from "./written-routes.mjs";

const routeTestFile = "routes.test.ts";
/** Handler kinds whose generated stub does nothing useful, so no request can be met by it. */
const logicSlots = new Set([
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

/**
 * The one rule for a handler that nobody wrote. `untouched` holds each handler file that still has the code of the
 * generated stub. `hollow` lists those that the add-on cannot do its work with: a handler that declares Clockify
 * calls, a webhook, job, action, view or link, a hook of a projection, and a page that neither has something on it nor
 * an action or view of its own. A lifecycle hook may stay empty, and so may a page that shows its action buttons.
 */
export async function handlerStubs(directory, plan) {
  const ts = typescript(directory);
  const codeOf = async (file, text) => tokens(ts, await parsed(ts, file, text));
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
    const empty =
      slot.type === "Component" &&
      !plan.slots.some(({ id }) => id.startsWith(slot.id + "."));
    if (slot.uses.length || logicSlots.has(slot.type) || empty)
      hollow.push({ id: slot.id, type: slot.type, file, uses: slot.uses });
  }
  return { untouched, hollow };
}

/**
 * What the project's own tests say about its views and actions. `untouched` lists the routes whose test in
 * tests/routes.test.ts is still the generated one, which accepts every answer below 500. `named` tells whether a
 * test that somebody wrote calls a route: its whole path, with a value for each parameter, and its method.
 */
export async function routeEvidence(directory, plan) {
  const ts = typescript(directory);
  const samples = routeSamples(plan.slots);
  const generated = new Map();
  for (const sample of samples) {
    const { statements } = await parsed(
      ts,
      routeTestFile,
      routeTests([sample]),
    );
    generated.set(tokens(ts, statements.at(-1)), sample);
  }
  const untouched = [];
  const written = [];
  for (const [folder, recursive] of [
    ["tests", true],
    ["workflow", false],
  ]) {
    const names = await readdir(join(directory, folder), { recursive }).catch(
      (error) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      },
    );
    for (const name of names) {
      if (!/\.[cm]?ts$/.test(name)) continue;
      const text = await read(directory, join(folder, name));
      for (const statement of (await parsed(ts, name, text)).statements) {
        const sample =
          name === routeTestFile && generated.get(tokens(ts, statement));
        if (sample)
          untouched.push({ method: sample.method, path: sample.path });
        else written.push(...writtenPaths(ts, statement));
      }
    }
  }
  /** A path without a parameter is its own route, also where another route would take its last part as an ID. */
  const closest = (text) => {
    const found = samples.filter(({ path }) => namesRoute(text, path));
    return found.filter(({ path }) => !path.includes("/:"))[0] ?? found[0];
  };
  return {
    untouched,
    named: ({ method, path }) =>
      written.some(
        (call) =>
          (call.method ?? method) === method &&
          closest(call.text)?.path === path,
      ),
  };
}
