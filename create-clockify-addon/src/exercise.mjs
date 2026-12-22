import { routeEvidence } from "./stubs.mjs";
import { unmet } from "./traffic.mjs";
import { wrongQueries, wrongRequests } from "./wrong-input.mjs";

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

/** Example values for the declared fields, with the ID of a record of the workspace where a name asks for one. */
function examples(declared, clock, all) {
  const value = (name, type) => {
    if (type === "date")
      return new Date(clock.now()).toISOString().slice(0, 10);
    const table =
      /ids?$/i.test(name) &&
      recordNames.find(([pattern]) => pattern.test(name))?.[1];
    const record = table ? clock.state[table][0]?.id : undefined;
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

/** `real` is false when a parameter of the path got a word, because the emulator holds no record of that kind. */
function sampleOf({ route, descriptor }, clock, all) {
  let real = true;
  const path = route.path.replace(/\/:([A-Za-z_]\w*)/g, (_, name) => {
    const { [name]: value } = examples({ [name]: "string" }, clock);
    if (value === exampleValues.string) real = false;
    return "/" + value;
  });
  return {
    path,
    real,
    query: examples(descriptor.query, clock, all),
    ...(descriptor.body && { body: examples(descriptor.body, clock, all) }),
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

/**
 * Use the add-on in a workspace that has records: call each view and action, deliver each webhook, run the jobs,
 * send wrong input, and let Clockify and the operator's settings fail. Each check says what broke, and warns about
 * what this run could not show.
 */
export function createExercise(options) {
  const { app, clock, traffic, storage, plan, pages, errors, directory } =
    options;
  const { schedules, webhookExamples } = options.fixtures;
  const slots = plan.slots.filter(({ route }) => route);
  const jobs = plan.slots.filter(({ type }) => type === "Job");
  const runs = jobRuns(jobs.length ? storage.db : undefined, traffic);
  const checks = [];
  /** Failures that the exercise causes itself are no finding of the "errors" check. */
  async function expecting(act) {
    const from = errors.length;
    try {
      const value = await act();
      return { value, caused: errors.slice(from) };
    } finally {
      for (const error of errors.slice(from)) error.expected = true;
    }
  }
  const nameOf = ({ route }) => `${route.method} ${route.path}`;
  const call = ({ route }, { path, query, body, raw }) =>
    answered(() =>
      options.sendRoute(urlOf(path, query), {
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
   * Judge a request that a wrong input or a malformed variable must not break. One that breaks without it too is
   * named by "routes.success" or "components.render". What the add-on needed counts only when the correct request
   * did not get it either.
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

  async function routes() {
    const evidence = await routeEvidence(directory, plan);
    const generated = (route) =>
      evidence.untouched.some(
        ({ method, path }) => method === route.method && path === route.path,
      );
    const failures = [];
    const warnings = [];
    for (const slot of slots) {
      const name = nameOf(slot);
      const shown = evidence.named(slot.route);
      for (const all of [false, true]) {
        const sample = sampleOf(slot, clock, all);
        const { value: response, calls } = await runs.during(name, () =>
          call(slot, sample),
        );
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
          if (!sample.real && !shown)
            warnings.push(`${name} (its path got no ID of a record)`);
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
    );
  }

  async function webhooks() {
    const failures = [];
    const warnings = [];
    for (const { event, path, payload } of webhookExamples) {
      for (const example of options.exampleDeliveries(
        event,
        payload,
        clock.state,
      )) {
        const { value: delivery, calls } = await runs.during(
          `webhook ${event}`,
          () =>
            answered(() =>
              clock.sendWebhook(
                event,
                { ...example.payload, workspaceId: clock.workspaceId },
                { path },
              ),
            ),
        );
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
        passed:
          "Signed example deliveries succeed, about a record of the workspace and about one that is gone.",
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
    for (const { id, uses } of jobs) {
      const job = id.replace(/^jobs\./, "");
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
    checks.push(
      verdict("lists.complete", {
        warnings: open,
        warned:
          "These lists go on after the last page that the add-on read. If it needs every row, read the pages until the list ends:",
        passed: "The add-on read every list that it opened to the end.",
        unseen: short.length
          ? `The emulator holds one page or less of these lists, so nothing shows that the add-on reads them to the end: ${join(short)}.`
          : undefined,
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
    const warnings = [];
    let reading = 0;
    for (const { path } of pages) {
      const { calls } = usual.get(`GET ${path}`);
      if (!calls.some(({ operation }) => operation)) continue;
      reading++;
      for (const status of [500, 429]) {
        const { value: page, caused } = await expecting(() =>
          traffic.withOutage(status, () => visit(path)),
        );
        if (!broke(page)) continue;
        const at = `${path} while Clockify answers ${status}`;
        // The add-on's own error is a bug of the page. Clockify's error went through it unhandled.
        // That stays a warning while the kit itself answers 500 for it. When the kit answers for the page, it is a failure.
        const own = caused.find(({ clockify }) => !clockify);
        if (late.has(page)) warnings.push(`${at} (no answer in time)`);
        else if (own) failures.push(`${at} (${own.summary})`);
        else warnings.push(at);
      }
    }
    checks.push(
      verdict("pages.outage", {
        none: reading ? undefined : "No page calls Clockify while it opens.",
        failures,
        failed: "These pages break with an error of their own:",
        warnings,
        warned:
          "These pages answer HTTP 500 without a word to the person, or nothing, when a call to Clockify fails. Show the rest of the page, or say what happened:",
        passed: "Every page answers while Clockify fails.",
      }),
    );
  }

  async function operatorVariables() {
    const { variables } = options;
    const found = { failures: [], warnings: [] };
    for (const name of variables.names)
      await variables.withMalformed(name, async () => {
        const label = `with a malformed ${name}`;
        for (const { path } of pages)
          await judge(`GET ${path}`, label, () => visit(path), found);
        for (const slot of slots)
          await judge(
            nameOf(slot),
            label,
            () => call(slot, sampleOf(slot, clock)),
            found,
          );
      });
    checks.push(
      verdict("operator.variables", {
        none: variables.names.size
          ? undefined
          : "No code that ran reads an environment variable.",
        ...found,
        failed:
          "These requests answer HTTP 500. Check the variable when the add-on starts, and name it in the message:",
        warned:
          "This check has no answer for a call of these requests, so they are not shown:",
        passed: `No request fails on a malformed value of ${[...variables.names].join(", ")}.`,
      }),
    );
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
      await operatorVariables();
      await runs.settle();
      return checks;
    },
  };
}
