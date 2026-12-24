import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupCheck } from "./cleanup.mjs";
import { linksCheck } from "./link-pages.mjs";
import { removeFolder } from "./project-tools.mjs";
import { routesCheck } from "./tested-routes.mjs";
import { listsCheck } from "./traffic.mjs";
import { jobsCheck, workSeen } from "./work-seen.mjs";

const watcher = new URL("./watch-tests.mjs", import.meta.url).href;
const pollMs = 200;
const testsTimeoutMs = 300_000;
const ended = "exited with code 0";
/** `--ready` runs this test by itself. */
const invariantsTest = "invariants.test.ts";

/**
 * The checks that a test of the project can settle. Each gives its verdict from what the run found and what the tests
 * showed. It keeps `found` in the verdict while something is open that a test could show.
 */
const judges = {
  "routes.success": routesCheck,
  "jobs.work": jobsCheck,
  "work.seen": workSeen,
  "lists.complete": listsCheck,
  "lifecycle.cleanup": cleanupCheck,
  "links.open": linksCheck,
};

/** What the tests showed, by kind, from the lines of watch-tests.mjs. A test may still be writing the last line. */
const evidence = (lines) =>
  Object.groupBy(
    lines
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line)),
    ({ kind }) => kind,
  );

/** The files of the project's other tests: those that name an open route first, then the rest. */
async function testFiles(directory, routes) {
  const starts = routes.map(({ name }) => name.split(" ")[1].split("/:")[0]);
  const groups = { first: [], then: [] };
  for (const name of await readdir(join(directory, "tests")).catch(() => []))
    if (name.endsWith(".test.ts") && name !== invariantsTest) {
      const file = join("tests", name);
      const text = await readFile(join(directory, file), "utf8");
      const named = starts.some((start) => text.includes(start));
      groups[named ? "first" : "then"].push(file);
    }
  return Object.values(groups).filter(({ length }) => length);
}

/**
 * Let the project's own tests settle what the run left open in `checks`. Tests that run in processes with `env` are
 * watched. When nothing is open, `env` is empty and no test is watched.
 */
export async function watchTests(checks) {
  const open = checks.filter(({ found }) => found);
  if (!open.length) return { env: {}, judge: async () => undefined };
  const folder = await mkdtemp(join(tmpdir(), "clockify-tests-"));
  const file = join(folder, "shown.jsonl");
  const foundBy = (id) => open.find((check) => check.id === id)?.found;
  const { short = [], unopened = [] } = foundBy("lists.complete") ?? {};
  const env = {
    CLOCKIFY_READY_TESTS: JSON.stringify({
      file,
      lists: [...short, ...unopened],
    }),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${watcher}`]
      .filter(Boolean)
      .join(" "),
  };
  const shown = async () =>
    evidence(await readFile(file, "utf8").catch(() => ""));
  const judged = (tests, note) =>
    open.map(({ id, found }) => judges[id](found, tests, note));
  const settled = async () =>
    judged(await shown()).every(({ found }) => !found);

  /** Run the other tests of the project until nothing is open. Returns how they ended. */
  async function rest(directory, run, signal) {
    let ending = ended;
    const routes = foundBy("routes.success")?.open ?? [];
    for (const files of await testFiles(directory, routes)) {
      const enough = new AbortController();
      const timer = setInterval(async () => {
        if (await settled()) enough.abort();
      }, pollMs);
      const { status } = await run(
        directory,
        files,
        testsTimeoutMs,
        AbortSignal.any([enough.signal, signal].filter(Boolean)),
        env,
      );
      clearInterval(timer);
      if (enough.signal.aborted || (await settled())) return ended;
      if (status !== ended) ending = status;
    }
    return ending;
  }

  return {
    env,
    /**
     * Judge each open check again, and end the watch. `run` starts tests of the project. Without it nothing can show
     * what is open, so each open part is a warning.
     */
    async judge(directory, run, signal) {
      try {
        let verdicts;
        if (run) {
          const status = (await settled())
            ? ended
            : await rest(directory, run, signal);
          const note =
            status === ended
              ? ""
              : ` The tests did not all pass (node --test ${status}), so run npm test first.`;
          verdicts = judged(await shown(), note);
        } else {
          for (const route of foundBy("routes.success")?.open ?? [])
            route.excused = true;
          verdicts = judged();
        }
        open.forEach((check, index) => {
          const { found: _, ...rest } = verdicts[index];
          checks[checks.indexOf(check)] = rest;
        });
      } finally {
        await removeFolder(folder);
      }
    },
  };
}
