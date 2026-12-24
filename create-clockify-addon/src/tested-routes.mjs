import { basename } from "node:path";
import { verdict } from "./verdict.mjs";

const generatedTests = "routes.test.ts";

/** Whether a request to `path` goes to the route `pattern`, such as /api/imports/:id/undo. */
export const fits = (pattern, path) => {
  const [parts, given] = [pattern, path].map((text) => text.split("/"));
  return (
    parts.length === given.length &&
    parts.every((part, index) => part.startsWith(":") || part === given[index])
  );
};

/**
 * The route that takes a request to `path`. One without a parameter is its own route, also where another route would take
 * its last part as an ID. `pathOf` gives the path of a route.
 */
export function routeAt(routes, path, pathOf = (route) => route.path) {
  const fitting = routes.filter((route) => fits(pathOf(route), path));
  return fitting.find((route) => !pathOf(route).includes("/:")) ?? fitting[0];
}

/**
 * The names of the routes that answered a test of the project with success. `answered` holds each request with the file
 * of its test, and `routes` every route of the add-on. The generated test of a route accepts every answer below 500, so
 * it shows nothing.
 */
export function routesShown(answered, routes) {
  const names = new Set();
  for (const { test, method, path } of answered) {
    const route = routeAt(
      routes.filter((one) => one.method === method),
      path,
    );
    if (route && !(route.generated && basename(test ?? "") === generatedTests))
      names.add(`${route.method} ${route.path}`);
  }
  return names;
}

/**
 * The verdict about the views and actions of the add-on. `found.open` holds those that gave the check no success, each
 * with its name and a text about it. `tests` is what the project's own tests showed. Of the routes that no test shows
 * either, one that the check could not judge (`excused`) is a warning. `note` says how the tests ended.
 */
export function routesCheck(found, tests, note = "") {
  const { none, failures, open, warnings, passed } = found;
  const shown = routesShown(tests?.route ?? [], found.routes);
  const missing = open.filter(({ name }) => !shown.has(name));
  const texts = (kind) =>
    missing.filter(({ excused }) => excused === kind).map(({ text }) => text);
  return {
    ...verdict("routes.success", {
      none,
      failures: [...failures, ...texts(false)],
      failed: `Nothing shows that these routes work. One that answers HTTP 500 has a bug. One that refused what this check sent needs a test that calls it and gets the wanted answer, and no test of the project got one.${note} Routes:`,
      warnings: [...warnings, ...texts(true)],
      warned:
        "This check did not get the wanted answer of these routes, so only your own tests can show that they work:",
      passed: open.length
        ? `Every view and action answered with success, these only in the project's own tests: ${open.map(({ name }) => name).join(", ")}.`
        : passed,
    }),
    ...(missing.length && { found }),
  };
}
