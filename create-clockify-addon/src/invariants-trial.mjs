import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compileSpec, operationsOf } from "./compile.mjs";
import { database } from "./probe.mjs";
import { ownMigrations } from "./stored-tables.mjs";

/**
 * Run in a process of its own, since it loads the author's file. It writes what the proposal shows of the suite, and the
 * findings, as JSON. With the `known` options it also checks the suite and the migrations. No handler exists yet, so no
 * step and no rule runs: the harness only builds the emulator of each run and runs the setup up to the point where it
 * needs the add-on.
 */

const file = "workflow/invariants.ts";
const [, , input, output] = process.argv;
const { directory, spec, known } = JSON.parse(await readFile(input, "utf8"));
const findings = [];
const report = (code, message) => {
  if (!findings.some((item) => item.message === message))
    findings.push({ code, message });
};
const text = (error) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];
const plain = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Report each name of an object that its type does not have, and each text outside a fixed list. */
function names(value, shape, place) {
  if (
    typeof value === "string" &&
    shape?.values &&
    !shape.values.includes(value)
  )
    report(
      "E_INVARIANTS_OPTION",
      `${file}: ${place} is ${JSON.stringify(value)}. Use one of ${shape.values.join(", ")}.`,
    );
  if (!plain(value) || !shape?.props) return;
  for (const [name, item] of Object.entries(value)) {
    if (Object.hasOwn(shape.props, name))
      names(item, shape.props[name], `${place}.${name}`);
    else
      report(
        "E_INVARIANTS_OPTION",
        `${file}: ${place} has the unknown name ${JSON.stringify(name)}, which has no effect. Use one of ${Object.keys(shape.props).join(", ")}.`,
      );
  }
}

const whole = (value, least) => Number.isSafeInteger(value) && value >= least;
const wrong = (name, value, need) =>
  report(
    "E_INVARIANTS_OPTION",
    `${file}: ${name} is ${typeof value === "number" ? value : JSON.stringify(value)}. Use ${need}.`,
  );

/** A fault that names an unknown option, or an operation that the add-on never calls, never happens. */
function checkFault(fault, called) {
  const place = `the fault ${JSON.stringify(fault)}`;
  if (fault.remaining !== undefined && !whole(fault.remaining, 1))
    wrong(`remaining of ${place}`, fault.remaining, "a whole number from 1");
  const own = ["webhook-lost", "webhook-repeat"];
  if (own.includes(fault.kind)) {
    names(fault, { props: { kind: {}, remaining: {} } }, place);
    return false;
  }
  const allowed = known.faults[fault.kind];
  if (!allowed) {
    report(
      "E_INVARIANTS_OPTION",
      `${file}: ${place} has an unknown kind. Use one of ${[...Object.keys(known.faults), ...own].join(", ")}.`,
    );
    return false;
  }
  names(
    fault,
    { props: Object.fromEntries(allowed.map((name) => [name, {}])) },
    place,
  );
  if (
    typeof fault.operation === "string" &&
    (fault.caller ?? "addon") === "addon" &&
    !called.has(fault.operation)
  )
    report(
      "E_INVARIANTS_UNKNOWN_PART",
      `${file}: ${place} never happens: no uses list of addon.spec.json has ${fault.operation}. The operations are ${[...called].join(", ") || "none"}. Correct the name, add the operation to uses, or remove the fault.`,
    );
  return true;
}

/** The numbers that decide how much the harness tests. A wrong one makes it pass without a test. */
function checkNumbers({ runs, length, faultRate, seed, steps }) {
  if (runs !== undefined && !whole(runs, 1))
    wrong("runs", runs, "a whole number from 1");
  if (length !== undefined && !whole(length, 1))
    wrong("length", length, "a whole number from 1");
  if (seed !== undefined && !Number.isSafeInteger(seed))
    wrong("seed", seed, "a whole number");
  if (faultRate !== undefined && !(faultRate >= 0 && faultRate <= 1))
    wrong("faultRate", faultRate, "a number from 0 to 1");
  for (const { name, weight = 1 } of steps)
    if (!(Number.isFinite(weight) && weight >= 0))
      wrong(
        `weight of the step ${JSON.stringify(name)}`,
        weight,
        "a number from 0",
      );
}

const rulesOf = (list = []) =>
  list.map(({ name, description }) => ({ name, description }));

/** What the proposal shows of the suite, whether its file holds a rule or a step as text or makes it with code. */
const shownOf = ({
  steps = [],
  faults = [],
  defaults = {},
  untriedWrites = {},
  showsIds = {},
  upgrade,
  ...suite
}) => ({
  invariants: rulesOf(suite.invariants),
  settled: rulesOf(suite.settled),
  upgrade: rulesOf(upgrade?.invariants),
  removed: rulesOf(suite.removed),
  steps: steps.map(({ name }) => name),
  faults: faults.map(({ kind, operation }) =>
    operation ? `${kind} on ${operation}` : kind,
  ),
  /** What the author says about the steps, faults and records that the harness adds, and why a page shows IDs. */
  defaults: [
    ...Object.entries(defaults).map(([name, { leaveOut, weight } = {}]) => ({
      name,
      leaveOut,
      weight,
    })),
    ...Object.entries(showsIds).map(([path, leaveOut]) => ({
      name: `names on \`${path}\``,
      leaveOut,
    })),
  ],
  untried: Object.entries(untriedWrites).map(([write, reason]) => ({
    write,
    reason,
  })),
});

async function checkSuite(suite, manifest, checkInvariants) {
  const called = operationsOf(spec, directory);
  names(suite, known.suite, "invariants");
  for (const list of [
    suite.invariants,
    suite.settled,
    suite.removed,
    suite.upgrade?.invariants,
  ])
    for (const rule of list ?? [])
      names(rule, known.rule, `the rule ${JSON.stringify(rule.name)}`);
  for (const step of suite.steps)
    names(step, known.step, `the step ${JSON.stringify(step.name)}`);
  checkNumbers(suite);
  const versions = (spec.migrations ?? []).map(({ version }) => version);
  const from = suite.upgrade?.from;
  if (suite.upgrade && !versions.some((version) => version > from))
    report(
      "E_INVARIANTS_OPTION",
      `${file}: upgrade.from is ${from}, but addon.spec.json has no migration after it (${versions.join(", ") || "it has none"}). Name the last version of the earlier release, or remove upgrade.`,
    );
  const faults = (suite.faults ?? []).filter((fault) =>
    checkFault(fault, called),
  );
  if (findings.length) return;

  // The harness itself builds the emulators, so each option meets the check that the invariants test makes.
  const each = typeof suite.emulator === "function";
  // Called when something asks the add-on or its database. Nothing after that shows whether the setup is right.
  let needed = () => {};
  const without = (parts) =>
    new Proxy(parts, {
      get(target, name) {
        if (!(name in target) && name !== "then") needed();
        return target[name];
      },
    });
  const empty = {
    definition: { outside: spec.outside, variables: spec.variables },
    compile: async () => ({ manifest }),
    instantiate: async () =>
      without({
        fetchHandler: async (request) => {
          // Clockify's own deliveries need no answer of a handler.
          if (!request.headers.has("clockify-webhook-event-type")) needed();
          return new Response(null, { status: 204 });
        },
        shutdown: async () => {},
      }),
  };
  /** Run the setup of the suite until it ends or needs the add-on. An error before that stops each later run too. */
  async function trySetup(world) {
    let asked = false;
    const reached = new Promise((stop) => {
      needed = () => {
        asked = true;
        stop();
      };
    });
    try {
      await Promise.race([suite.setup(world), reached]);
    } catch (error) {
      if (asked || findings.some(({ code }) => code === "E_INVARIANTS_SETUP"))
        return;
      const line = /workflow\/invariants\.ts:(\d+)/.exec(error?.stack)?.[1];
      report(
        "E_INVARIANTS_SETUP",
        `${file}${line ? `:${line}` : ""} setup() stops the run with seed ${world.seed}: ${text(error).replace(/\.?$/, ".")} Each run of the invariants begins with it.`,
      );
    }
  }
  let last = suite.seed;
  let planOf;
  const refuses = (seed, message) =>
    report(
      "E_INVARIANTS_OPTION",
      `${file}: the harness refuses the options${seed === undefined ? "" : ` of the run with seed ${seed}`}: ${message}`,
    );
  const result = await checkInvariants({
    addon: empty,
    invariants: [],
    steps: suite.steps.map(({ name, weight }) => ({ name, weight, run() {} })),
    length: 0,
    runs: each || suite.setup ? suite.runs : 1,
    seed: suite.seed,
    cleanup: false,
    database: async () => ({ db: without({}) }),
    setting: suite.setting,
    defaults: suite.defaults,
    showsIds: suite.showsIds,
    emulator(seed, drawn) {
      last = seed;
      const options = each ? suite.emulator(seed, drawn) : suite.emulator;
      names(options, known.emulator, "emulator");
      planOf = options?.plan === undefined ? "setting" : "emulator";
      return options;
    },
    async setup(world) {
      const { clock } = world;
      const { plan } = clock.environment();
      if (!clock.plans.includes(plan))
        report(
          "E_INVARIANTS_OPTION",
          `${file}: ${planOf}.plan is ${JSON.stringify(plan)}. Use one of ${clock.plans.join(", ")}.`,
        );
      for (const fault of faults) {
        try {
          clock.inject({ remaining: 1, ...fault });
        } catch (error) {
          report(
            "E_INVARIANTS_OPTION",
            `${file}: the emulator refuses the fault ${JSON.stringify(fault)}: ${text(error)}`,
          );
        }
        clock.clearFaults();
      }
      if (suite.setup) await trySetup(world);
    },
  }).catch((error) => {
    refuses(last, text(error));
    return { failures: [] };
  });
  for (const { message, seed } of result.failures) refuses(seed, message);
}

/** Run the migrations of the spec, one version after the other, on an empty database of its store. */
async function checkMigrations({ store, migrations = [] }, kept) {
  if (!migrations.length) return;
  // D1 is SQLite. Miniflare is not there before npm install, so SQLite in memory runs its statements.
  const engine = store === "d1" ? "sqlite" : store;
  const storage = await database(engine, (name) => import(name));
  if (storage.skip) return;
  try {
    const { CLOCKIFY_INSTALLATIONS_TABLE_SQL, migrate, sql } =
      await import("@apet97/clockify-addon-sdk/stores/sql");
    // The SDK creates the installations and the tables of the projections first, and a migration may use them.
    for (const statement of [
      CLOCKIFY_INSTALLATIONS_TABLE_SQL,
      ...kept.flatMap(({ statements }) => statements),
    ])
      await storage.db.run(sql(statement));
    const sorted = ownMigrations({ store, migrations });
    for (const [index, { version }] of sorted.entries())
      try {
        await migrate(storage.db, {
          namespace: "proposal",
          migrations: sorted.slice(0, index + 1),
        });
      } catch (error) {
        report(
          "E_MIGRATION_FAILS",
          `addon.spec.json: migration ${version} fails on an empty ${engine} database: ${text(error)} Correct its statements.`,
        );
        return;
      }
  } finally {
    await storage.close?.();
  }
}

const plan = known && compileSpec(spec, { directory, source: directory });
if (plan) await checkMigrations(spec, plan.kept);
// The invariants test runs in the project's folder.
process.chdir(directory);
let suite;
try {
  const { checkInvariants } =
    await import("@apet97/clockify-addon-sdk/testing");
  const { invariants } = await import(
    pathToFileURL(join(directory, file)).href
  );
  suite = shownOf(invariants);
  if (plan) await checkSuite(invariants, plan.manifest, checkInvariants);
} catch (error) {
  report("E_INVARIANTS_LOAD", `${file} does not load: ${text(error)}`);
}
await writeFile(output, JSON.stringify({ findings, suite }));
// A timer or a socket that the file opened must not hold the process.
process.exit(0);
