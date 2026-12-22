// Loaded before each process of a project's tests when `--ready` runs them (own-tests.mjs). It writes a line for each
// route that answered with success, each write of the add-on that the twin took, each run of a job that ended well, each
// list that was read to its end over more than one page, and each table from which a removal deleted the last row of the
// workspace. An answer that a test gives in the place of the twin is no write. A test needs no hook for this: every harness reaches the add-on through
// `Addon.handle` and gives its twin to the SDK's `watchUpdates`, which calls the watcher.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { currencyOf, watchTraffic } from "./traffic.mjs";

const asked = process.env.CLOCKIFY_READY_TESTS;
const sdk = "node_modules/@apet97/clockify-addon-sdk";

/** The SDK that the project imports: the same file gives the same class. */
function installed() {
  const { root } = parse(process.cwd());
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    if (existsSync(join(folder, sdk, "package.json")))
      return realpathSync(join(folder, sdk));
    if (folder === root) return undefined;
  }
}

const watcher = Symbol.for("clockify-addon-sdk.watcher");

/**
 * Give `note` what the add-ons of this process do. `kit` holds the class and the function of the SDK that they use,
 * and `lists` the operations of the lists to follow. Returns a function that ends the watch.
 */
export function watchAddons({ Addon, redefineAddon }, lists, note) {
  const { handle } = Addon.prototype;
  Addon.prototype.handle = async function (request) {
    const response = await handle.call(this, request);
    if ((response.status ?? 200) < 400)
      note({
        kind: "route",
        method: request.method.toUpperCase(),
        path: request.path.split(/[?#]/)[0],
      });
    return response;
  };

  const twins = new WeakMap();
  function watch(clock) {
    const traffic = watchTraffic(
      () => clock.requests,
      (operation) => lists.includes(operation),
      () => currencyOf(clock),
    );
    const { fetch, sendLifecycle } = clock;
    let app;
    clock.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (!request.headers.has("X-Addon-Token")) return fetch(request);
      const response = await traffic.transport(request, fetch);
      for (const write of traffic.writes.splice(0))
        note({ kind: "write", ...write });
      for (const operation of traffic.wholeLists())
        note({ kind: "list", operation });
      return response;
    };
    const rows = () =>
      app
        ?.residualData({
          workspaceId: clock.workspaceId,
          addonId: clock.addonId,
        })
        .catch(() => undefined);
    clock.sendLifecycle = async (type, data) => {
      const before = type === "DELETED" ? await rows() : undefined;
      const reply = await sendLifecycle.call(clock, type, data);
      const after = before && reply.ok && (await rows());
      if (after)
        for (const name of Object.keys(before))
          if (!after[name]) note({ kind: "table", name });
      return reply;
    };
    const watched = (name, job) => ({
      ...job,
      async run(ctx) {
        const { value, calls } = await traffic.during(`job ${name}`, () =>
          job.run(ctx),
        );
        const operations = new Set(calls.map(({ operation }) => operation));
        note({ kind: "job", name, calls: [...operations] });
        return value;
      },
    });
    return (addon) => {
      const jobs = Object.entries(addon.definition.jobs ?? {});
      const again = jobs.length
        ? redefineAddon(addon, {
            jobs: Object.fromEntries(
              jobs.map(([name, job]) => [name, watched(name, job)]),
            ),
          })
        : addon;
      return {
        ...again,
        instantiate: async (env) => (app = await again.instantiate(env)),
      };
    };
  }

  /** More than one function of the SDK can name the same twin. */
  function twin(clock) {
    if (!twins.has(clock)) twins.set(clock, watch(clock));
    return twins.get(clock);
  }
  /** `writes` has names such as "jobs.close timeEntries.update", each with its reason. */
  function untried(writes) {
    for (const [name, reason] of Object.entries(writes))
      note({ kind: "untried", operation: name.split(" ").at(-1), reason });
  }
  globalThis[watcher] = { twin, untried };
  return () => {
    Addon.prototype.handle = handle;
    delete globalThis[watcher];
  };
}

const folder = asked && !process.execArgv.includes("--test") && installed();
if (folder) {
  const { file, lists } = JSON.parse(asked);
  const { exports } = JSON.parse(
    readFileSync(join(folder, "package.json"), "utf8"),
  );
  const load = (entry) =>
    import(pathToFileURL(join(folder, exports[entry].import.default)).href);
  const kits = await Promise.all([load("."), load("./define")]);
  const seen = new Set();
  watchAddons(Object.assign({}, ...kits), lists, (row) => {
    const line = JSON.stringify({ test: process.argv[1], ...row });
    // Each write counts. Of everything else once is enough.
    if (row.kind !== "write" && seen.has(line)) return;
    seen.add(line);
    appendFileSync(file, line + "\n");
  });
}
