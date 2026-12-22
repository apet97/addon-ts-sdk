import { tableTexts } from "./cleanup.mjs";
import { actionsScript } from "./compile.mjs";
import { memberAccess } from "./member-access.mjs";
import { asks } from "./page-forms.mjs";
import { pageUse, personIn } from "./page-use.mjs";
import { handlerFile } from "./scopes.mjs";
import { saveSecrets } from "./secret-fields.mjs";
import { routeEvidence } from "./stubs.mjs";
import { unmet } from "./traffic.mjs";
import { workSeen } from "./work-seen.mjs";
import { readsBody, wrongQueries, wrongRequests } from "./wrong-input.mjs";

const settleMs = 15_000;
/** Longer than any schedule waits, so that every scheduled job is due again. */
const nextScheduleMs = 8 * 24 * 3_600_000;
/** After this time each job that runs every hour or more often is due again. Links and viewers last longer. */
const nextHourMs = 61 * 60_000;
/** How often the check presses the buttons that the last ones and the jobs left on the pages. */
const maxRounds = 4;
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
    const fields = Object.entries(body.errors ?? {}).map(
      ([name, message]) => `${name}: ${message}`,
    );
    said = body.message ?? body.reason ?? body.error ?? (join(fields) || text);
  } catch {
    // Not JSON: the text itself is the answer.
  }
  return String(said)
    .replace(token, "[token]")
    .replace(/\s+/g, " ")
    .slice(0, shownReason);
}

/** A person without a role who joins the workspace now. */
function newcomer({ state: { users }, userId }) {
  const plain = users.find(({ id, roles }) => id !== userId && !roles.length);
  const person = { ...plain, name: "New Member", email: "new@example.com" };
  return JSON.parse(
    JSON.stringify(person).replaceAll(plain.id, "c".repeat(24)),
  );
}

/** What a refusal says about each field of a form (`errors`), or about the whole request (`message`). */
async function refusalOf(response) {
  const reply = await response
    .clone()
    .json()
    .catch(() => undefined);
  if (reply?.errors && typeof reply.errors === "object")
    return { errors: reply.errors };
  const message = reply?.message ?? reply?.error;
  return typeof message === "string" ? { message } : {};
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

/** Whether a request to `path` goes to the route `pattern`, such as /api/imports/:id/undo. */
const fits = (pattern, path) => {
  const [parts, given] = [pattern, path].map((text) => text.split("/"));
  return (
    parts.length === given.length &&
    parts.every((part, index) => part.startsWith(":") || part === given[index])
  );
};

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
  /** What each action answered to the forms and buttons of the pages, by the name of its route. */
  const sent = new Map();
  /** The forms that send to no action, and the pages that broke after a form or a button was used. */
  const strays = new Set();
  const broken = new Map();
  /** Whether an action did what it says. One that starts a job says in its answer whether the job started. */
  async function did(slot, response) {
    if (!response.ok || !slot.start) return response.ok;
    const reply = await response
      .clone()
      .json()
      .catch(() => undefined);
    return reply?.status === "started";
  }
  const actionAt = (path) =>
    slots.find(
      ({ type, route }) => type === "Action" && fits(route.path, path),
    );
  const owner = {
    pages,
    world: personIn(clock, typed, recordNames),
    async visit(path) {
      const name = `GET ${path}`;
      const { value: response, calls } = await runs.during(name, () =>
        visit(path),
      );
      if (response.ok) {
        if (usual.has(name))
          usual.set(name, { response: response.clone(), calls });
        return { html: await response.text() };
      }
      const first = usual.get(`GET ${path.split("?")[0]}`).response;
      if (broke(response) && first.ok && !unmet(calls))
        broken.set(
          name.split("?")[0],
          `${name.split("?")[0]} (${response.status} ${await reason(response.clone())})`,
        );
      return refusalOf(response);
    },
    async send(form, { path, body }, guessed) {
      const slot = actionAt(path);
      if (!slot) {
        strays.add(`"${form.button || form.id}" (${path})`);
        return {};
      }
      const name = nameOf(slot);
      const ask = () => runs.during(name, () => call(slot, { path, body }));
      const from = errors.length;
      // What the emulator cannot answer about a value of this check says nothing about the add-on's own requests.
      const { value: response, calls } = await (guessed.size
        ? traffic.withoutRefusals(ask)
        : ask());
      if (guessed.size && calls.some(({ unanswered }) => unanswered))
        for (const error of errors.slice(from)) error.expected = true;
      const ok = await did(slot, response);
      if (!sent.has(name)) sent.set(name, []);
      sent
        .get(name)
        .push({ ok, path, body, response, calls, asked: asks(form) });
      return { ok, ...(await refusalOf(response)) };
    },
  };
  const use = pageUse(owner);
  /** What a form of a page sent to an action: the last request that the action took, or else the last one. */
  function formOf(slot) {
    const tries = sent.get(nameOf(slot));
    return tries?.findLast(({ ok }) => ok) ?? tries?.at(-1);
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

  const evidence = routeEvidence(directory, plan);
  /** What this check found out about the views and actions, for its three verdicts about them. */
  const found = { failures: [], warnings: [], refusedButtons: [] };
  const examined = new Set();
  /** Judge an answer without success: `text` says what it was. */
  async function refusedBy({ route }, text) {
    const { untouched, named } = await evidence;
    const generated = untouched.some(
      ({ method, path }) => method === route.method && path === route.path,
    );
    if (generated && !named(route)) found.failures.push(text);
    else found.warnings.push(text);
  }
  /** The paths of the actions that a page has a button for. */
  let buttonPaths = new Set();
  /** Press the buttons that the script of a page adds. They send a JSON object without fields. */
  async function generatedButtons() {
    buttonPaths = await buttons();
    await exampleRequests(
      slots.filter(({ route }) => buttonPaths.has(route.path)),
      true,
    );
  }
  /** Send an example request to each view and action of `chosen`. */
  async function exampleRequests(chosen, button) {
    const { named } = await evidence;
    for (const slot of chosen) {
      const name = nameOf(slot);
      if (examined.has(name)) continue;
      examined.add(name);
      for (const all of [false, true]) {
        const sample = sampleOf(slot, clock, all);
        const ask = () => runs.during(name, () => call(slot, sample));
        // What the emulator cannot answer about a value of this check says nothing about the add-on's own requests.
        const { value: response, calls } = await (sample.madeUp
          ? traffic.withoutRefusals(ask)
          : ask());
        if (!all) usual.set(name, { response: response.clone(), calls });
        const missing = unmet(calls);
        const said =
          (response.status >= 500 && missing) ||
          (await reason(response.clone()));
        const text = `${name} (${response.status} ${said})`;
        if (await did(slot, response)) {
          const unanswered = calls.find((each) => each.unanswered)?.unanswered;
          if (!sample.real && !named(slot.route))
            found.warnings.push(`${name} (its path got no ID of a record)`);
          else if (sample.madeUp && unanswered)
            found.warnings.push(
              `${name} (${response.status}, but a call got no answer: ${unanswered})`,
            );
          break;
        }
        // The first request is the one that the button sends: a JSON object without fields.
        if (!all && button && (await wantsFields(slot, response))) {
          found.refusedButtons.push(`${slot.id} (400 ${said})`);
          break;
        }
        if (broke(response) && !missing) {
          found.failures.push(text);
          break;
        }
        if (all) await refusedBy(slot, text);
      }
    }
  }
  /** Judge what the forms and buttons of the pages got from an action. */
  async function judgeForms(slot) {
    const name = nameOf(slot);
    const tries = sent.get(name);
    const broken = tries.find(
      ({ response, calls }) => broke(response) && !unmet(calls),
    );
    const { ok, response, calls } = broken ?? formOf(slot);
    const missing = unmet(calls);
    const said =
      (response.status >= 500 && missing) || (await reason(response.clone()));
    const text = `${name} (${response.status} ${said})`;
    if (broken) found.failures.push(text);
    else if (!ok) await refusedBy(slot, text);
  }

  async function routes() {
    const { untouched } = await evidence;
    const shown = slots.filter((slot) => sent.has(nameOf(slot)));
    for (const slot of shown) {
      await judgeForms(slot);
      usual.set(nameOf(slot), formOf(slot));
    }
    await exampleRequests(slots.filter((slot) => !shown.includes(slot)));
    const names = (asked) =>
      shown.filter((slot) => formOf(slot).asked === asked).map(({ id }) => id);
    const forms = names(true);
    const pressed = [
      ...names(false),
      ...slots
        .filter(({ route }) => buttonPaths.has(route.path))
        .map(({ id }) => id),
    ];
    checks.push(
      verdict("tests.routes", {
        none: slots.length ? undefined : "The add-on has no view or action.",
        warnings: untouched.map(({ method, path }) => `${method} ${path}`),
        warned:
          "The test of these routes in tests/routes.test.ts is still the generated one, which accepts every answer below 500. Check the exact answer:",
        passed: "No route test is still the generated one.",
      }),
      verdict("routes.success", {
        none: slots.length ? undefined : "The add-on has no view or action.",
        failures: found.failures,
        failed:
          "Nothing shows that these routes work. One that answers HTTP 500 has a bug. One that refused what this check sent needs a test that calls it and gets the wanted answer: its test in tests/routes.test.ts is still the generated one, and no other test calls it. Routes:",
        warnings: found.warnings,
        warned:
          "This check did not get the wanted answer of these routes, so only your own tests can show that they work:",
        passed: shown.length
          ? `Every view and action answered with success. This check sent the forms of the pages with what they offer (${join([...forms, ...names(false)])})${shown.length < slots.length ? ", and an example request to the other routes" : ""}.`
          : "Every view and action answered an example request with success.",
      }),
      buttonCheck(forms, pressed),
    );
  }
  /** What the pages did with their forms and buttons. */
  function buttonCheck(forms, pressed) {
    const id = "pages.buttons";
    const wrong = [
      found.refusedButtons.length &&
        `The page has a button for each of these actions. A button sends no fields, only the empty JSON object {}, and the action needs some, so a click always gets HTTP 400. Declare the fields under body of the action in addon.spec.json and draw a form with that action on the page, or do not read ctx.body in its handler: ${join(found.refusedButtons)}.`,
      strays.size &&
        `These forms send to a path that is no action of the add-on, so they always get HTTP 404: ${join(strays)}. The actions are ${
          join(
            slots
              .filter(({ type }) => type === "Action")
              .map(({ route }) => route.path),
          ) || "none"
        }.`,
      broken.size &&
        `These pages open in a new workspace and break after somebody used a form or a button: ${join(broken.values())}.`,
    ].filter(Boolean);
    if (wrong.length) return { id, status: "fail", message: wrong.join(" ") };
    if (!forms.length && !pressed.length)
      return {
        id,
        status: "skip",
        message:
          "No page has a form, a button in a row, or a button that the kit adds for an action without fields.",
      };
    const did = [
      forms.length && `filled in the forms of ${join(forms)}`,
      pressed.length && `pressed the buttons of ${join(pressed)}`,
    ].filter(Boolean);
    return {
      id,
      status: "pass",
      message: `This check ${did.join(" and ")}. No page broke after that${buttonPaths.size ? ", and each button that the kit adds sends all that its action needs" : ""}.`,
    };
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

  /** Why a scheduled job did not start the last time that it was due. */
  const refusals = new Map();
  /** Run the scheduled jobs that are due. */
  async function runSchedules() {
    // Jobs with one open run per workspace take turns: a refused one starts when the other has ended.
    for (let turn = 0; turn < (schedules?.length ?? 0); turn++) {
      const { value: outcomes } = await runs.during("the schedule", () =>
        app.runSchedules(),
      );
      for (const { job, reason: refusal } of outcomes)
        refusals.set(job, refusal);
      if (!outcomes.some(({ status }) => status === "refused")) break;
    }
  }

  async function scheduledJobs() {
    const failures = [];
    const warnings = [];
    await runSchedules();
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
    const worked = [];
    for (const { job, uses } of jobs) {
      const started = runs.of(job);
      const calledOne = ({ calls }) =>
        !uses.length || calls.some(({ operation }) => uses.includes(operation));
      if (started.some((run) => run.status === "succeeded" && calledOne(run)))
        worked.push(job);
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
      else if (!started.some(calledOne))
        warnings.push(`${job} (it called none of ${uses.join(", ")})`);
    }
    const declared = unique(
      [...plan.slots, ...plan.kept].flatMap(({ uses = [] }) => uses),
    ).filter((operation) => options.isWrite?.(operation));
    const taken = new Set(
      (clock.requests ?? [])
        .filter(({ status }) => status < 300)
        .map(({ action }) => action),
    );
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
      workSeen({
        declared,
        written: declared.filter((operation) => taken.has(operation)),
        jobs: jobs.map(({ job }) => job),
        worked,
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
      const { path, body } = formOf(slot) ?? {};
      const sample = { ...sampleOf(slot, clock), ...(body && { path, body }) };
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
    // The settings of an add-on can give people rights of their own, and this check gives them to everybody whom that
    // page lists. So the person who asks is in the workspace only while the add-on answers.
    const guest = newcomer(clock);
    const found = await memberAccess({
      slots,
      clock,
      member: guest.id,
      db: storage.db,
      directory,
      isWrite: options.isWrite,
      sampleOf: (slot, recordId) => sampleOf(slot, clock, true, recordId),
      async call(slot, sample, person) {
        const from = traffic.jobs.length;
        const { users } = clock.state;
        users.push(guest);
        const { value } = await expecting(() =>
          runs.during(nameOf(slot), () => call(slot, sample, person)),
        ).finally(() => users.splice(users.indexOf(guest), 1));
        // A run of a job keeps its calls to itself. Here they count for the request that started it.
        const started = traffic.jobs.slice(from).flatMap((run) => run.calls);
        return { ...value, calls: [...value.calls, ...started] };
      },
      asOwner: (first) =>
        expecting(async () => {
          await pageUse({
            ...owner,
            async send(form, request, guessed) {
              const slot = actionAt(request.path);
              if (slot) await first(slot, form, request);
              return owner.send(form, request, guessed);
            },
          }).walk({ all: true });
          // A button can have removed what the forms saved, and the removal of the add-on needs it.
          use.again();
          await use.walk();
        }),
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

  /**
   * Use the pages as a person does: fill in the forms, let the jobs work on what they saved, press the buttons that
   * the pages have then, and so on until nothing new is there.
   */
  async function usePages() {
    let taken = await use.walk();
    await webhooks();
    await runSchedules();
    await generatedButtons();
    for (let round = 0; round < maxRounds; round++) {
      const more = await use.walk({ all: true });
      if (!more) break;
      taken += more;
      await clock.advance(nextHourMs);
      await runSchedules();
    }
    return taken;
  }

  /** The forms gave the add-on an address and a secret, so the next runs of its jobs can send messages. */
  async function messages() {
    if (!options.sends) return;
    await clock.advance(nextScheduleMs);
    await runSchedules();
  }

  return {
    async run() {
      await runs.settle();
      await visitPages();
      const taken = await usePages();
      await routes();
      if (taken) {
        // A button can have removed what the forms saved. The next jobs and the removal of the add-on need it again.
        use.again();
        await use.walk();
        await clock.advance(nextScheduleMs);
      }
      await scheduledJobs();
      work();
      lists();
      await wrongInput();
      await outage();
      await typedSecrets();
      await messages();
      await runs.settle();
      await access();
      return checks;
    },
  };
}
