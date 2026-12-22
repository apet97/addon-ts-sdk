import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { verdict } from "./verdict.mjs";

const watcher = new URL("./watch-routes.mjs", import.meta.url).href;
const pollMs = 200;
const testsTimeoutMs = 300_000;
const ended = "exited with code 0";
/** `--ready` runs this test by itself. */
const invariantsTest = "invariants.test.ts";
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
 * The names of the routes that answered a test of the project with success. `lines` is what watch-routes.mjs wrote, and
 * `routes` holds every route of the add-on. The generated test of a route accepts every answer below 500, so it shows
 * nothing.
 */
export function routesShown(lines, routes) {
  const names = new Set();
  for (const line of lines.split("\n").slice(0, -1)) {
    const [test, method, path] = JSON.parse(line);
    const asked = routes.filter(
      (route) => route.method === method && fits(route.path, path),
    );
    // A path without a parameter is its own route, also where another route would take its last part as an ID.
    const route = asked.find((one) => !one.path.includes("/:")) ?? asked[0];
    if (route && !(route.generated && basename(test ?? "") === generatedTests))
      names.add(`${route.method} ${route.path}`);
  }
  return names;
}

/**
 * The verdict about the views and actions of the add-on. `found.open` holds those that gave the check no success, each
 * with its name and a text about it, and `shown` the names of those that a test of the project shows. Of the others, one
 * that the check could not judge (`excused`) is a warning. `note` says how the tests ended.
 */
export function routesCheck(found, shown = new Set(), note = "") {
  const { none, failures, open, warnings, passed } = found;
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

/** Watch which routes answer with success while tests of the project run in processes that get `env`. */
export async function watchRoutes() {
  const folder = await mkdtemp(join(tmpdir(), "clockify-routes-"));
  const file = join(folder, "routes.jsonl");
  const env = {
    CLOCKIFY_READY_ROUTES: file,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${watcher}`]
      .filter(Boolean)
      .join(" "),
  };
  /**
   * Run the other tests of the project until each open route was seen, those that name one of the routes first. Returns
   * how the tests ended.
   */
  async function rest(directory, open, run, signal, seen) {
    const starts = open.map(({ name }) => name.split(" ")[1].split("/:")[0]);
    const groups = { first: [], then: [] };
    for (const name of await readdir(join(directory, "tests")).catch(() => []))
      if (name.endsWith(".test.ts") && name !== invariantsTest) {
        const file = join("tests", name);
        const text = await readFile(join(directory, file), "utf8");
        const named = starts.some((start) => text.includes(start));
        groups[named ? "first" : "then"].push(file);
      }
    let ending = ended;
    for (const files of Object.values(groups).filter(({ length }) => length)) {
      const enough = new AbortController();
      const timer = setInterval(async () => {
        if (await seen()) enough.abort();
      }, pollMs);
      const { status } = await run(
        directory,
        files,
        testsTimeoutMs,
        AbortSignal.any([enough.signal, signal].filter(Boolean)),
        env,
      );
      clearInterval(timer);
      if (enough.signal.aborted || (await seen())) return ended;
      if (status !== ended) ending = status;
    }
    return ending;
  }
  return {
    env,
    /**
     * Judge "routes.success" again with what the project's tests show, and end the watch. `run` starts tests of the
     * project. Without it nothing can show an open route, so each is a warning.
     */
    async judge(checks, directory, run, signal) {
      const at = checks.findIndex(({ found }) => found);
      const { found } = checks[at] ?? {};
      try {
        if (!found) return;
        const shown = async () =>
          routesShown(
            await readFile(file, "utf8").catch(() => ""),
            found.routes,
          );
        const seen = async () => {
          const names = await shown();
          return found.open.every(({ name }) => names.has(name));
        };
        const open = run
          ? found.open
          : found.open.map((route) => ({ ...route, excused: true }));
        const status =
          run && !(await seen())
            ? await rest(directory, found.open, run, signal, seen)
            : ended;
        const note =
          status === ended
            ? ""
            : ` The tests did not all pass (node --test ${status}), so run npm test first.`;
        const { found: _, ...judged } = routesCheck(
          { ...found, open },
          await shown(),
          note,
        );
        checks[at] = judged;
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
