import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { format } from "prettier";
import { routeTests } from "./e2e.mjs";
import { project } from "./project.mjs";
import { routeSamples } from "./typescript.mjs";

/** Generated tests that call every route, so their text shows nothing about one of them. */
const generatedTests = new Set(["addon.e2e.test.ts", "twin.ts"]);
const routeTestFile = "routes.test.ts";
/** Handler kinds whose generated stub does nothing useful, so no request can be met by it. */
const logicSlots = new Set([
  "Webhook",
  "Job",
  "Action",
  "View",
  "Link",
  "LinkSubmit",
]);

/** The code of a file without its comments, spaces and trailing commas, so a stub with an edited comment is a stub. */
const bare = (text) =>
  text
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, "")
    .replace(/,(?=[)\]}])/g, "");

const formatted = (file, text) => format(text, { filepath: file });
const read = (directory, file) =>
  readFile(join(directory, file), "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });

/**
 * The one rule for a handler that nobody wrote. `untouched` holds each handler file that still has the code of the
 * generated stub. `hollow` lists those that the add-on cannot do its work with: a handler that declares Clockify
 * calls, a webhook, job, action, view or link, and a page that neither has something on it nor an action or view of
 * its own. A lifecycle hook may stay empty, and so may a page that shows its action buttons.
 */
export async function handlerStubs(directory, plan) {
  const generated = project(plan, {});
  const untouched = new Set();
  const hollow = [];
  for (const slot of plan.slots) {
    if (slot.start) continue;
    const file = `src/handlers/${slot.id}.ts`;
    const text = await read(directory, file);
    if (text === undefined) continue;
    if (bare(text) !== bare(await formatted(file, generated[file]))) continue;
    untouched.add(file);
    const empty =
      slot.type === "Component" &&
      !plan.slots.some(({ id }) => id.startsWith(slot.id + "."));
    if (slot.uses.length || logicSlots.has(slot.type) || empty)
      hollow.push({ id: slot.id, file, uses: slot.uses });
  }
  return { untouched, hollow };
}

/**
 * What the project's own tests say about its views and actions. `untouched` lists the routes whose test in
 * tests/routes.test.ts is still the generated one, which accepts every answer below 500. `named` tells whether a
 * test that somebody wrote holds the path of a route.
 */
export async function routeEvidence(directory, plan) {
  const written = [];
  const untouched = [];
  let routes = bare((await read(directory, "tests/" + routeTestFile)) ?? "");
  for (const sample of routeSamples(plan.slots)) {
    const source = await formatted(routeTestFile, routeTests([sample]));
    const test = bare(source.slice(source.indexOf("\ntest(")));
    if (!routes.includes(test)) continue;
    routes = routes.replace(test, () => "");
    untouched.push({ method: sample.method, path: sample.path });
  }
  written.push(routes);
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
      if (!/\.[cm]?ts$/.test(name) || name === routeTestFile) continue;
      const text = await read(directory, join(folder, name));
      // An end-to-end test that somebody changed names the routes it treats in its own way.
      if (generatedTests.has(name) && !/["'`]\/(?:actions|views)/.test(text))
        continue;
      written.push(text);
    }
  }
  return {
    untouched,
    named: (path) => {
      const [fixed] = path.split("/:");
      return written.some((text) => text.includes(fixed));
    },
  };
}
