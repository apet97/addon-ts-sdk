import { routeEvidence } from "./stubs.mjs";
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
  { failures = [], failed, warnings = [], warned, passed, none },
) {
  if (none) return { id, status: "skip", message: none };
  const open = warnings.length ? `${warned} ${join(unique(warnings))}.` : "";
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

function sampleOf({ route, descriptor }, clock, all) {
  const path = route.path.replace(/\/:([A-Za-z_]\w*)/g, (_, name) => {
    const { [name]: value } = examples({ [name]: "string" }, clock);
    return "/" + value;
  });
  return {
    path,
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

/** The runs of the add-on's jobs, read from the job receipts, with the calls that each one made. */
function jobRuns(db, traffic) {
  const known = new Map();
  const read = async () => {
    if (!db) return [];
    const rows = await db.run({
      sql: "SELECT id, kind, status FROM clockify_job_receipts ORDER BY started_at",
      params: [],
    });
    return rows.map((row) => ({
      id: String(row.id),
      job: JSON.parse(String(row.kind))[0],
      status: String(row.status),
    }));
  };
  async function settle() {
    const until = performance.now() + settleMs;
    for (;;) {
      const rows = await read();
      for (const row of rows)
        if (known.has(row.id)) known.get(row.id).status = row.status;
      if (
        !rows.some(({ status }) => status === "running") ||
        performance.now() > until
      )
        return rows;
      await new Promise((done) => setTimeout(done, pollMs));
    }
  }
  return {
    settle,
    /** Run `act`, wait for the jobs it started, and remember them under `label`. */
    async during(label, act) {
      const result = await traffic.during(label, act);
      for (const { id, job, status } of await settle())
        if (!known.has(id))
          known.set(id, { job, status, label, calls: result.calls });
      return result;
    },
    of: (job) => [...known.values()].filter((run) => run.job === job),
  };
}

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
  const unanswered = (calls) => calls.find((call) => call.unanswered);
  const call = ({ route }, { path, query, body, raw }) =>
    options.sendRoute(urlOf(path, query), {
      method: route.method,
      ...(route.method === "POST" && { body: body ?? {} }),
      raw,
    });

  async function routes() {
    const evidence = await routeEvidence(directory, plan);
    const untouched = new Set(evidence.untouched.map(({ path }) => path));
    const failures = [];
    const warnings = [];
    for (const slot of slots) {
      const name = `${slot.route.method} ${slot.route.path}`;
      let last;
      for (const all of [false, true]) {
        const { value: response, calls } = await runs.during(name, () =>
          call(slot, sampleOf(slot, clock, all)),
        );
        const { status } = response;
        const started =
          !slot.start ||
          (await response
            .clone()
            .json()
            .then(
              (reply) => reply.status === "started",
              () => false,
            ));
        last = {
          ok: response.ok && started,
          text: `${name} (${status} ${unanswered(calls)?.unanswered ?? (await reason(response))})`,
        };
        if (last.ok) break;
      }
      if (last.ok) continue;
      if (untouched.has(slot.route.path) && !evidence.named(slot.route.path))
        failures.push(last.text);
      else warnings.push(last.text);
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
          "Nothing shows that these routes work: they refused the example values, their test in tests/routes.test.ts is still the generated one, and no other test names them. Write a test that gets the wanted answer. Routes:",
        warnings,
        warned:
          "These routes refused the example values of this check, so only your own tests can show that they work:",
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
            clock.sendWebhook(
              event,
              { ...example.payload, workspaceId: clock.workspaceId },
              { path },
            ),
        );
        if (delivery.ok) continue;
        const text = `${event} about ${example.about} (${delivery.status})`;
        const missing = unanswered(calls);
        if (missing) warnings.push(`${text}: ${missing.unanswered}`);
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
          "The emulator has no answer for a call of these deliveries, so they are not shown:",
        passed:
          "Signed example deliveries succeed, about a record of the workspace and about one that is gone.",
      }),
    );
  }

  async function scheduledJobs() {
    const failures = [];
    if (schedules?.length)
      await runs.during("the schedule", async () => {
        for (const outcome of await app.runSchedules()) {
          if (outcome.status === "started") {
            if ((await outcome.completion).status !== "succeeded")
              failures.push(outcome.job);
            // A job that something else started before its time is the same job: its last run counts.
          } else if (runs.of(outcome.job).at(-1)?.status !== "succeeded")
            failures.push(`${outcome.job} (${outcome.reason})`);
        }
      });
    checks.push(
      verdict("jobs.schedules", {
        none: schedules?.length
          ? undefined
          : "The add-on has no scheduled job.",
        failures,
        failed: "These scheduled jobs did not succeed:",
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
      // A job that an action without input starts gets nothing that could be wrong.
      const failed = started.find(
        ({ label, status }) =>
          status !== "succeeded" &&
          slots.some(
            ({ start, route }) => start && label.endsWith(" " + route.path),
          ),
      );
      if (failed) failures.push(`${job} after ${failed.label}`);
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
          "This run did not show the work of these jobs. A job that returns before its first call proves nothing, so test each with the settings and records it needs:",
        passed: "Every job ran and called Clockify where its uses say so.",
      }),
    );
  }

  function lists() {
    const open = traffic.openLists();
    checks.push(
      verdict("lists.complete", {
        warnings: open.map(
          ({ operation, label, pages: read }) =>
            `${operation} (page ${Math.max(...read.keys())}, in ${label})`,
        ),
        warned:
          "These lists go on after the last page that the add-on read. If it needs every row, read the pages until the list ends:",
        passed: "The add-on read every list that it opened to the end.",
      }),
    );
  }

  async function wrongInput() {
    const failures = [];
    const warnings = [];
    const judge = async (name, label, act) => {
      const { value } = await expecting(() => runs.during(name, act));
      if (value.value.status < 500) return;
      (unanswered(value.calls) ? warnings : failures).push(`${name} ${label}`);
    };
    for (const slot of slots) {
      const name = `${slot.route.method} ${slot.route.path}`;
      const sample = sampleOf(slot, clock);
      for (const { label, ...wrong } of wrongRequests(slot, sample))
        await judge(name, label, () => call(slot, { ...sample, ...wrong }));
    }
    const queries = await wrongQueries(directory);
    for (const { path } of pages)
      for (const { label, query } of queries)
        await judge(`GET ${path}`, label, () =>
          clock.sendComponent(urlOf(path, query)),
        );
    checks.push(
      verdict("input.wrong", {
        none:
          slots.length || pages.length
            ? undefined
            : "The add-on has no page, view or action.",
        failures,
        failed:
          "These requests answer HTTP 500. Check the input and answer 400 with what is wrong:",
        warnings,
        warned:
          "The emulator has no answer for a call of these requests, so they are not shown:",
        passed: "No page, view or action fails on wrong input.",
      }),
    );
  }

  async function outage() {
    const failures = [];
    const warnings = [];
    let reading = 0;
    for (const { path } of pages) {
      const { calls } = await runs.during(`GET ${path}`, () =>
        clock.sendComponent(path),
      );
      if (!calls.length) continue;
      reading++;
      for (const status of [500, 429]) {
        const { value: page, caused } = await expecting(() =>
          traffic.withOutage(status, () => clock.sendComponent(path)),
        );
        if (page.status !== 500) continue;
        // The add-on's own error is a bug of the page. Clockify's error went through it unhandled.
        const own = caused.find(({ clockify }) => !clockify);
        (own ? failures : warnings).push(
          `${path} while Clockify answers ${status}${own ? ` (${own.summary})` : ""}`,
        );
      }
    }
    checks.push(
      verdict("pages.outage", {
        none: reading ? undefined : "No page calls Clockify while it opens.",
        failures,
        failed: "These pages break with an error of their own:",
        warnings,
        warned:
          "These pages answer HTTP 500 without a word to the person when a call to Clockify fails. Show the rest of the page, or say what happened:",
        passed: "Every page answers while Clockify fails.",
      }),
    );
  }

  async function operatorVariables() {
    const { variables } = options;
    const failures = [];
    for (const name of variables.names)
      await variables.withMalformed(name, async () => {
        for (const [label, act] of [
          ...pages.map(({ path }) => [
            `GET ${path}`,
            () => clock.sendComponent(path),
          ]),
          ...slots.map((slot) => [
            `${slot.route.method} ${slot.route.path}`,
            () => call(slot, sampleOf(slot, clock)),
          ]),
        ]) {
          const { value } = await expecting(() => runs.during(label, act));
          if (value.value.status >= 500 && !unanswered(value.calls))
            failures.push(`${label} with a malformed ${name}`);
        }
      });
    checks.push(
      verdict("operator.variables", {
        none: variables.names.size
          ? undefined
          : "No code that ran reads an environment variable.",
        failures,
        failed:
          "These requests answer HTTP 500. Check the variable when the add-on starts, and name it in the message:",
        passed: `No request fails on a malformed value of ${[...variables.names].join(", ")}.`,
      }),
    );
  }

  return {
    runs,
    async run() {
      await runs.settle();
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
