import { tableTexts } from "./cleanup.mjs";
import { actionsScript } from "./compile.mjs";
import { memberAccess } from "./member-access.mjs";
import { handlerFile } from "./scopes.mjs";
import { saveSecrets } from "./secret-fields.mjs";
import { routeEvidence } from "./stubs.mjs";
import { unmet } from "./traffic.mjs";
import { readsBody, wrongQueries, wrongRequests } from "./wrong-input.mjs";

const settleMs = 15_000;
const pollMs = 20;
const shownReason = 100;
const token = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
/** The emulator's table for an ID in a field or a path parameter with such a name. */
const recordNames = [
  [/project/i, "projects"],
  [/client/i, "clients"],
  [/task/i, "tasks"],
  [/tag/i, "tags"],
  [/entry|timer/i, "entries"],
  [/group/i, "groups"],
  [/approval|request/i, "approvals"],
  [/user|member|person|manager|owner/i, "users"],
];
const exampleValues = {
  string: "example",
  number: 1,
  integer: 1,
  boolean: true,
  "string[]": ["example"],
};

const join = (items) => items.join(", ");
const unique = (items) => [...new Set(items)];

/** A check that fails on `failures`, warns on `warnings` and is skipped when the add-on has nothing of the kind. */
function verdict(
  id,
  { failures = [], failed, warnings = [], warned, passed, none, unseen },
) {
  if (none) return { id, status: "skip", message: none };
  const open = [
    warnings.length ? `${warned} ${join(unique(warnings))}.` : undefined,
    unseen,
  ]
    .filter(Boolean)
    .join(" ");
  if (failures.length)
    return {
      id,
      status: "fail",
      message: `${failed} ${join(unique(failures))}.${open && " " + open}`,
    };
  return open
    ? { id, status: "warn", message: open }
    : { id, status: "pass", message: passed };
}

/** What a reply says, in a few words. */
async function reason(response) {
  const text = await response.text();
  let said = text;
  try {
    const body = JSON.parse(text);
    said = body.message ?? body.reason ?? body.error ?? text;
  } catch {
    // Not JSON: the text itself is the answer.
  }
  return String(said)
    .replace(token, "[token]")
    .replace(/\s+/g, " ")
    .slice(0, shownReason);
}

/**
 * Example values for the declared fields, with the ID of a record of the workspace where a name asks for one.
 * `recordId` gives that ID for a table of the emulator, or for `undefined` when the name fits none.
 */
function examples(
  declared,
  clock,
  all,
  recordId = (table) => table && clock.state[table][0]?.id,
) {
  const value = (name, type) => {
    if (type === "date")
      return new Date(clock.now()).toISOString().slice(0, 10);
    const record = /ids?$/i.test(name)
      ? recordId(recordNames.find(([pattern]) => pattern.test(name))?.[1])
      : undefined;
    if (record && type === "string") return record;
    if (record && type === "string[]") return [record];
    return exampleValues[type];
  };
  return Object.fromEntries(
    Object.entries(declared ?? {})
      .filter(([, type]) => all || !type.endsWith("?"))
      .map(([name, type]) => [name, value(name, type.replace(/\?$/, ""))]),
  );
}

/**
 * An example request for a view or action. `real` is false when a parameter of the path got a word, because the
 * emulator holds no record of that kind. `madeUp` tells whether the request has a value that is not the ID of a record.
 */
function sampleOf({ route, descriptor }, clock, all, recordId) {
  let real = true;
  const path = route.path.replace(/\/:([A-Za-z_]\w*)/g, (_, name) => {
    const { [name]: value } = examples(
      { [name]: "string" },
      clock,
      all,
      recordId,
    );
    if (value === exampleValues.string) real = false;
    return "/" + value;
  });
  const query = examples(descriptor.query, clock, all, recordId);
  const body =
    descriptor.body && examples(descriptor.body, clock, all, recordId);
  const ids = new Set(
    recordNames.flatMap(([, table]) => clock.state[table]?.[0]?.id ?? []),
  );
  return {
    path,
    real,
    madeUp:
      !real ||
      [query, body ?? {}]
        .flatMap(Object.values)
        .flat()
        .some((value) => !ids.has(value)),
    query,
    ...(body && { body }),
  };
}

const urlOf = (path, query) => {
  const search = new URLSearchParams(
    Object.entries(query ?? {}).map(([name, value]) => [name, String(value)]),
  ).toString();
  return path + (search && "?" + search);
};

/** The runs of the add-on's jobs. Their receipts tell when a run has given back its place for the next one. */
function jobRuns(db, traffic) {
  async function settle() {
    if (!db) return;
    const until = performance.now() + settleMs;
    for (;;) {
      const running = await db.run({
        sql: "SELECT id FROM clockify_job_receipts WHERE status = 'running'",
        params: [],
      });
      if (!running.length || performance.now() > until) return;
      await new Promise((done) => setTimeout(done, pollMs));
    }
  }
  return {
    settle,
    /** Run `act` under `label` and wait for the jobs that it started. */
    async during(label, act) {
      const result = await traffic.during(label, act);
      await settle();
      return result;
    },
    of: (job) => traffic.jobs.filter(({ name }) => name === job),
  };
}

/** Answers that never came: the emulator stops to wait for the add-on after some time. */
const late = new WeakSet();
const answered = (act) =>
  act().catch((error) => {
    if (error?.name !== "TimeoutError") throw error;
    const none = new Response("no answer in time", { status: 504 });
    late.add(none);
    return none;
  });
/** An add-on that answers another 5xx says what is wrong, such as a setting that the operator must give. */
const broke = (response) => response.status === 500 || late.has(response);
const isDocument = (response) =>
  Boolean(response.headers.get("content-type")?.startsWith("text/html"));
/** What the kit's exampleDeliveries calls a record that the add-on cannot read. */
const gone = "a record that is gone";

/**
 * Use the add-on in a workspace that has records: call each view and action, deliver each webhook, run the jobs,
 * send wrong input, and let Clockify fail. Each check says what broke, and warns about what this run could not show.
 */
export function createExercise(options) {
  const { app, clock, traffic, storage, plan, pages, errors, typed } = options;
  const { directory } = options;
  const { schedules, webhookExamples } = options.fixtures;
  const slots = plan.slots.filter(({ route }) => route);
  /** Each job by its name, also the one with which the SDK keeps a projection. */
  const jobs = [
    ...plan.slots
      .filter(({ type }) => type === "Job")
      .map(({ id, uses }) => ({ job: id.replace(/^jobs\./, ""), uses })),
    ...plan.kept,
  ];
  const runs = jobRuns(jobs.length ? storage.db : undefined, traffic);
  const checks = [];
  /** What the exercise causes itself is no finding of the checks "errors" and "twin.refusals". */
  async function expecting(act) {
    const from = errors.length;
    try {
      const value = await traffic.withoutRefusals(act);
      return { value, caused: errors.slice(from) };
    } finally {
      for (const error of errors.slice(from)) error.expected = true;
    }
  }
  const nameOf = ({ route }) => `${route.method} ${route.path}`;
  const call = ({ route }, { path, query, body, raw }, person) =>
    answered(() =>
      options.sendRoute(urlOf(path, query), {
        ...person,
        method: route.method,
        ...(route.method === "POST" && { body: body ?? {} }),
        raw,
      }),
    );
  const visit = (path) => answered(() => clock.sendComponent(path));
  /** How each page, view and action answers a correct request, by its name. A wrong one is compared with it. */
  const usual = new Map();
  async function visitPages() {
    for (const { path } of pages) {
      const { value, calls } = await runs.during(`GET ${path}`, () =>
        visit(path),
      );
      usual.set(`GET ${path}`, { response: value, calls });
    }
  }
  /**
   * Judge a request that a wrong input must not break. One that breaks without it too is named by "routes.success" or
   * "components.render". What the add-on needed counts only when the correct request did not get it either.
   */
  async function judge(name, label, act, { failures, warnings }) {
    const { value } = await expecting(() => runs.during(name, act));
    const before = usual.get(name);
    if (!broke(value.value) || broke(before.response)) return;
    const missing =
      value.calls.find((each) => each.unanswered)?.unanswered ??
      (before.response.ok ? undefined : unmet(value.calls));
    if (missing) warnings.push(`${name} ${label}: ${missing}`);
    else failures.push(`${name} ${label}`);
  }

  /** The paths of the actions that a page has a button for. The page's script adds the buttons. */
  async function buttons() {
    const paths = new Set();
    for (const [page, actions] of Object.entries(plan.actions ?? {})) {
      const { response } = usual.get(`GET ${page}`);
      if ((await response.clone().text()).includes(actionsScript))
        for (const [, path] of actions) paths.add(path);
    }
    return paths;
  }
  /** Whether an action refused a request without fields because it reads some. The kit's own refusal names them. */
  async function wantsFields(slot, response) {
    if (response.status !== 400) return false;
    const reply = await response
      .clone()
      .json()
      .catch(() => undefined);
    return (
      Boolean(reply?.errors) ||
      (!slot.descriptor.body && (await readsBody(directory, handlerFile(slot))))
    );
  }

  async function routes() {
    const evidence = await routeEvidence(directory, plan);
    const generated = (route) =>
      evidence.untouched.some(
        ({ method, path }) => method === route.method && path === route.path,
      );
    const failures = [];
    const warnings = [];
    const buttonPaths = await buttons();
    const refusedButtons = [];
    for (const slot of slots) {
      const name = nameOf(slot);
      const shown = evidence.named(slot.route);
      const button = slot.type === "Action" && buttonPaths.has(slot.route.path);
      for (const all of [false, true]) {
        const sample = sampleOf(slot, clock, all);
        const ask = () => runs.during(name, () => call(slot, sample));
        // What the emulator cannot answer about a value of this check says nothing about the add-on's own requests.
        const { value: response, calls } = await (sample.madeUp
          ? traffic.withoutRefusals(ask)
          : ask());
        if (!all) usual.set(name, { response: response.clone(), calls });
        const started =
          !slot.start ||
          (await response
            .clone()
            .json()
            .then(
              (reply) => reply.status === "started",
              () => false,
            ));
        const missing = unmet(calls);
        const said =
          (response.status >= 500 && missing) || (await reason(response));
        const text = `${name} (${response.status} ${said})`;
        if (response.ok && started) {
          const unanswered = calls.find((each) => each.unanswered)?.unanswered;
          if (!sample.real && !shown)
            warnings.push(`${name} (its path got no ID of a record)`);
          else if (sample.madeUp && unanswered)
            warnings.push(
              `${name} (${response.status}, but a call got no answer: ${unanswered})`,
            );
          break;
        }
        // The first request is the one that the button sends: a JSON object without fields.
        if (
          !all &&
          button &&
          (await wantsFields(slot, usual.get(name).response))
        ) {
          refusedButtons.push(`${slot.id} (400 ${said})`);
          break;
        }
        if (broke(response) && !missing) {
          failures.push(text);
          break;
        }
        if (!all) continue;
        if (generated(slot.route) && !shown) failures.push(text);
        else warnings.push(text);
      }
    }
    checks.push(
      verdict("tests.routes", {
        none: slots.length ? undefined : "The add-on has no view or action.",
        warnings: evidence.untouched.map(
          ({ method, path }) => `${method} ${path}`,
        ),
        warned:
          "The test of these routes in tests/routes.test.ts is still the generated one, which accepts every answer below 500. Check the exact answer:",
        passed: "No route test is still the generated one.",
      }),
      verdict("routes.success", {
        none: slots.length ? undefined : "The add-on has no view or action.",
        failures,
        failed:
          "Nothing shows that these routes work. One that answers HTTP 500 to example values has a bug. One that refused them needs a test that calls it and gets the wanted answer: its test in tests/routes.test.ts is still the generated one, and no other test calls it. Routes:",
        warnings,
        warned:
          "This check did not get the wanted answer of these routes, so only your own tests can show that they work:",
        passed:
          "Every view and action answered an example request with success.",
      }),
      verdict("pages.buttons", {
        none: buttonPaths.size ? undefined : "No page has a button.",
        failures: refusedButtons,
        failed:
          "The page has a button for each of these actions. A button sends no fields, only the empty JSON object {}, and the action needs some, so a click always gets HTTP 400. Declare the fields under body of the action in addon.spec.json and draw a form with that action on the page, or do not read ctx.body in its handler:",
        passed: "No action refuses what its button sends.",
      }),
    );
  }

  async function webhooks() {
    const failures = [];
    const warnings = [];
    const unsent = [];
    let withGone = false;
    for (const { event, path, payload } of webhookExamples) {
      const examples = options.exampleDeliveries(event, payload, clock.state);
      if (!examples.length) unsent.push(event);
      withGone ||= examples.some(({ about }) => about === gone);
      for (const example of examples) {
        const send = () =>
          runs.during(`webhook ${event}`, () =>
            answered(() =>
              clock.sendWebhook(
                event,
                { ...example.payload, workspaceId: clock.workspaceId },
                { path },
              ),
            ),
          );
        // The kit looks again for some seconds before it says that a record is gone.
        const { value: delivery, calls } = await (example.about === gone
          ? traffic.withoutTime(() => traffic.withoutRefusals(send))
          : send());
        if (delivery.ok) continue;
        const text = `${event} about ${example.about} (${delivery.status})`;
        const missing = unmet(calls);
        if (missing) warnings.push(`${text}: ${missing}`);
        else failures.push(text);
      }
    }
    checks.push(
      verdict("webhooks", {
        none: webhookExamples.length ? undefined : "The add-on has no webhook.",
        failures,
        failed: "These deliveries fail:",
        warnings,
        warned:
          "This check has no answer for a call of these deliveries, so they are not shown:",
        passed: withGone
          ? "Signed example deliveries succeed, also about a record that is gone."
          : "Signed example deliveries succeed.",
        unseen: unsent.length
          ? `The emulator holds no record that these events could report as new, so nothing shows that their handlers work: ${join(unsent)}.`
          : undefined,
      }),
    );
  }

  async function scheduledJobs() {
    const failures = [];
    const warnings = [];
    const refusals = new Map();
    // Jobs with one open run per workspace take turns: a refused one starts when the other has ended.
    for (let turn = 0; turn < (schedules?.length ?? 0); turn++) {
      const { value: outcomes } = await runs.during("the schedule", () =>
        app.runSchedules(),
      );
      for (const { job, reason: refusal } of outcomes)
        refusals.set(job, refusal);
      if (!outcomes.some(({ status }) => status === "refused")) break;
    }
    for (const job of schedules ?? []) {
      // A job that something else started before its time is the same job: its last run counts.
      const last = runs.of(job).at(-1);
      if (last?.status === "succeeded") continue;
      const missing = last && unmet(last.calls);
      if (missing) warnings.push(`${job}: ${missing}`);
      else
        failures.push(
          last
            ? job
            : `${job} (${refusals.get(job) ?? "its handler never ran"})`,
        );
    }
    checks.push(
      verdict("jobs.schedules", {
        none: schedules?.length
          ? undefined
          : "The add-on has no scheduled job.",
        failures,
        failed: "These scheduled jobs did not succeed:",
        warnings,
        warned:
          "This check has no answer for a call of these scheduled jobs, so they are not shown:",
        passed: "Scheduled jobs start and end without an error.",
      }),
    );
  }

  function work() {
    const failures = [];
    const warnings = [];
    for (const { job, uses } of jobs) {
      const started = runs.of(job);
      for (const { status, startedBy, calls } of started) {
        if (status === "succeeded") continue;
        const missing = unmet(calls);
        // A job that an action without input starts gets nothing that could be wrong.
        const plain = slots.some(
          (slot) => slot.start && startedBy === nameOf(slot),
        );
        if (plain && !missing) failures.push(`${job} after ${startedBy}`);
        else
          warnings.push(
            `${job} (it ${status === "failed" ? "failed" : "did not end"} after ${startedBy}${missing && `: ${missing}`})`,
          );
      }
      if (!started.length) warnings.push(`${job} (nothing started it)`);
      else if (
        uses.length &&
        !started.some(({ calls }) =>
          calls.some(({ operation }) => uses.includes(operation)),
        )
      )
        warnings.push(`${job} (it called none of ${uses.join(", ")})`);
    }
    checks.push(
      verdict("jobs.work", {
        none: jobs.length ? undefined : "The add-on has no job.",
        failures,
        failed: "These jobs did not succeed:",
        warnings,
        warned:
          "This run did not show the work of these jobs. A job that fails, or that returns before its first call, proves nothing, so test each with the settings and records it needs:",
        passed:
          "Every job ran without an error and called Clockify where its uses say so.",
      }),
    );
  }

  function lists() {
    const open = traffic
      .openLists()
      .map(
        ({ operation, label, pages: read }) =>
          `${operation} (page ${Math.max(...read.keys())}, in ${label})`,
      );
    const short = unique(traffic.shortLists());
    const unopened = traffic.unopenedLists(
      plan.slots.flatMap(({ uses = [] }) => uses),
    );
    checks.push(
      verdict("lists.complete", {
        none:
          traffic.openedLists.size || unopened.length
            ? undefined
            : "The add-on uses no list that comes in pages.",
        warnings: open,
        warned:
          "These lists go on after the last page that the add-on read. If it needs every row, read the pages until the list ends:",
        passed: "The add-on read every list that it opened to the end.",
        unseen:
          [
            short.length &&
              `The emulator holds one page or less of these lists, so nothing shows that the add-on reads them to the end: ${join(short)}.`,
            unopened.length &&
              `This run never called these lists of \`uses\`, so nothing shows that the add-on reads them to the end: ${join(unopened)}. Test each with the settings and records that make the add-on read it.`,
          ]
            .filter(Boolean)
            .join(" ") || undefined,
      }),
    );
  }

  async function wrongInput() {
    const found = { failures: [], warnings: [] };
    for (const slot of slots) {
      const sample = sampleOf(slot, clock);
      for (const { label, ...wrong } of wrongRequests(slot, sample))
        await judge(
          nameOf(slot),
          label,
          () => call(slot, { ...sample, ...wrong }),
          found,
        );
    }
    const queries = await wrongQueries(directory);
    for (const { path } of pages)
      for (const { label, query } of queries)
        await judge(
          `GET ${path}`,
          label,
          () => visit(urlOf(path, query)),
          found,
        );
    checks.push(
      verdict("input.wrong", {
        none:
          slots.length || pages.length
            ? undefined
            : "The add-on has no page, view or action.",
        ...found,
        failed:
          "These requests answer HTTP 500. Check the input and answer 400 with what is wrong:",
        warned:
          "This check has no answer for a call of these requests, so they are not shown:",
        passed: "No page, view or action fails on wrong input.",
      }),
    );
  }

  async function outage() {
    const failures = [];
    let reading = 0;
    for (const { path } of pages) {
      const { response, calls } = usual.get(`GET ${path}`);
      if (broke(response) || !calls.some(({ operation }) => operation))
        continue;
      reading++;
      for (const status of [500, 429]) {
        const { value: page, caused } = await expecting(() =>
          traffic.withoutTime(() =>
            traffic.withOutage(status, () => visit(path)),
          ),
        );
        // The kit answers for a page that did not catch Clockify's error, with a document that says what to do.
        if (!broke(page) || isDocument(page)) continue;
        const why = late.has(page) ? "no answer in time" : caused[0]?.summary;
        failures.push(
          `${path} while Clockify answers ${status}${why ? ` (${why})` : ""}`,
        );
      }
    }
    checks.push(
      verdict("pages.outage", {
        none: reading ? undefined : "No page calls Clockify while it opens.",
        failures,
        failed:
          "These pages break when a call to Clockify fails. Show the rest of the page, or do not catch Clockify's error: the kit then answers with a page that says what happened. Pages:",
        passed: "Every page answers while Clockify fails.",
      }),
    );
  }

  async function access() {
    const found = await memberAccess({
      slots,
      clock,
      db: storage.db,
      directory,
      isWrite: options.isWrite,
      sampleOf: (slot, recordId) => sampleOf(slot, clock, true, recordId),
      async call(slot, sample, person) {
        const from = traffic.jobs.length;
        const { value } = await expecting(() =>
          runs.during(nameOf(slot), () => call(slot, sample, person)),
        );
        // A run of a job keeps its calls to itself. Here they count for the request that started it.
        const started = traffic.jobs.slice(from).flatMap((run) => run.calls);
        return { ...value, calls: [...value.calls, ...started] };
      },
    });
    checks.push(verdict("actions.access", found));
  }

  /** Type a secret into each field that a page has for one, and look for it in every table. */
  async function typedSecrets() {
    const { db } = storage;
    const shown = [];
    for (const { path } of pages) {
      const { value: page } = await expecting(() => visit(path));
      shown.push(await page.text());
    }
    const inPlain = new Set();
    const { saved, refused } = await saveSecrets(
      shown,
      async (path, body) => {
        const { value: run } = await expecting(() =>
          runs.during(`POST ${path}`, () =>
            answered(() => options.sendRoute(path, { method: "POST", body })),
          ),
        );
        // After each form, because the next one may replace what this one stored.
        if (db)
          for (const [table, text] of await tableTexts(db))
            if (text.includes(typed)) inPlain.add(table);
        return run.value.ok;
      },
      typed,
    );
    const fields = join([...saved, ...refused]);
    if (!db || !fields) return;
    checks.push({
      id: "secrets.stored",
      ...(inPlain.size
        ? {
            status: "fail",
            message: `A secret that a person types (${fields}) is stored in plain text in ${join([...inPlain])}. Keep it with ctx.secrets.put(name, value), read it with ctx.secrets.get(name), and take it out of the table.`,
          }
        : refused.length
          ? {
              status: "warn",
              message: `Not checked: the add-on did not accept an example secret in ${join(refused)}. Check that it keeps the secret with ctx.secrets and in no table.`,
            }
          : {
              status: "pass",
              message: `No table holds a typed secret in plain text (${fields}).`,
            }),
    });
  }

  return {
    async run() {
      await runs.settle();
      await visitPages();
      await routes();
      await webhooks();
      await scheduledJobs();
      work();
      lists();
      await wrongInput();
      await outage();
      await typedSecrets();
      await runs.settle();
      await access();
      return checks;
    },
  };
}
