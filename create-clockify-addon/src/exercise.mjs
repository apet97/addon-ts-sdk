import { randomUUID } from "node:crypto";
import { actionsScript } from "./compile.mjs";
import { minutesOf } from "./cron.mjs";
import { jobsEnded } from "./job-runs.mjs";
import { linkRequest, newestLinks, openLinks } from "./link-pages.mjs";
import { memberAccess } from "./member-access.mjs";
import { hiddenFailure, shownText, withHidden } from "./outage-pages.mjs";
import { asks } from "./page-forms.mjs";
import { oftenCheck, oftenMinutes, pagesCheck } from "./page-load.mjs";
import { pageViewers } from "./page-viewers.mjs";
import { pageUse, personIn, recordNames } from "./page-use.mjs";
import { cloneOf } from "./planted/clone.mjs";
import { handlerFile } from "./scopes.mjs";
import { untouchedRoutes } from "./stubs.mjs";
import { routeAt, routesCheck } from "./tested-routes.mjs";
import { listsCheck, unmet } from "./traffic.mjs";
import { watchSecrets } from "./typed-secrets.mjs";
import { verdict } from "./verdict.mjs";
import {
  dayStep,
  peopleCheck,
  weekHours,
  weekStep,
  workDone,
} from "./worker-load.mjs";
import { jobsCheck, workSeen } from "./work-seen.mjs";
import {
  bodyUse,
  queriesOf,
  queryNames,
  wrongQueries,
  wrongRequests,
} from "./wrong-input.mjs";

/** Longer than any schedule waits, so that every scheduled job is due again. */
const nextScheduleMs = 8 * 24 * 3_600_000;
/** After this time each job that runs every hour or more often is due again. Links and viewers last longer. */
const nextHourMs = 61 * 60_000;
const hourMs = 3_600_000;
/** After this time a clock shows another hour, another minute and another second. */
const otherTimeMs = nextHourMs + 1_000;
/** How soon the timer of a Worker checks the schedules again. */
const nextCheckMs = 5 * 60_000;
/** How often the check presses the buttons that the last ones and the jobs left on the pages. */
const maxRounds = 4;
/** The time that the kit gives an event of Clockify and a person for the answer: see request-time.ts of the SDK. */
const eventMs = 7_000;
const personMs = 25_000;
const shownReason = 100;
const token = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const exampleValues = {
  string: "example",
  number: 1,
  integer: 1,
  boolean: true,
  "string[]": ["example"],
};

const join = (items) => items.join(", ");
const unique = (items) => [...new Set(items)];

/** What a reply says, in a few words. */
async function reason(response) {
  const text = await shownText(response);
  let said = text;
  try {
    const body = JSON.parse(text);
    const fields = Object.entries(body.errors ?? {}).map(
      ([name, message]) => `${name}: ${message}`,
    );
    said = body.message ?? body.reason ?? body.error ?? (join(fields) || text);
  } catch {
    // Not JSON: the text itself is the answer, for a page the one that a person reads.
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
  const reply = await cloneOf(response)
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

const urlOf = (path, query) => {
  const search = new URLSearchParams(
    Object.entries(query ?? {}).map(([name, value]) => [name, String(value)]),
  ).toString();
  return path + (search && "?" + search);
};

/**
 * The runs of the add-on's jobs in the workspace. Their receipts tell when a run has given back its place for the next
 * one.
 */
function jobRuns(db, traffic, workspaceId) {
  /** Wait until no job runs. It gives false when one still does. */
  const settle = async () => !db || jobsEnded(db);
  return {
    settle,
    /** Run `act` under `label` and wait for the jobs that it started. */
    async during(label, act) {
      const result = await traffic.during(label, act);
      return { ...result, settled: await settle() };
    },
    of: (job, own = true) =>
      traffic.jobs.filter(
        (run) => run.name === job && (run.workspaceId === workspaceId) === own,
      ),
  };
}

/** Answers that never came: the emulator stops to wait for the add-on after some time. */
const late = new WeakSet();
/** A time as Clockify writes it. */
const inSeconds = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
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
/** The kit's page for an error that is not Clockify's: the handler itself broke. */
const crashed = async (response) =>
  (await cloneOf(response).text()).includes(
    "The add-on could not show this page.",
  );
/** What the kit's exampleDeliveries calls a record that the add-on cannot read. */
const gone = "a record that is gone";

/** How long Clockify waits before it delivers a failed event again: about one minute, and then 11 minutes. */
const redeliveryMs = [60_000, 660_000];

/** The IDs that Clockify gives records. */
const newId = () => randomUUID().replaceAll("-", "").slice(0, 24);
/**
 * An example delivery about a new record like the one that it names, as it was in `early`. A handler that works once for
 * each record has nothing to do for the old one.
 */
function newRecordOf(example, state, early) {
  const { id } = example.payload;
  const like = ([, rows]) =>
    Array.isArray(rows) && rows.some((row) => row?.id === id);
  const [table, rows] = Object.entries(early).find(like) ?? [];
  // A person has records in several tables.
  if (!id || !rows || table === "users") return example;
  const record = {
    ...structuredClone(rows.find((row) => row.id === id)),
    id: newId(),
  };
  // A person has one timer, so the new one takes the place of the other.
  const now = state[table].findIndex((row) => row.id === id);
  if (record.timeInterval?.end === null && now >= 0)
    state[table].splice(now, 1);
  state[table].push(record);
  // Clockify refuses a second record with the same name.
  if (record.name) record.name += " 2";
  const names = record.name !== undefined && { name: record.name };
  return {
    ...example,
    payload: { ...example.payload, ...names, id: record.id },
  };
}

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
  const runs = jobRuns(
    jobs.length ? storage.db : undefined,
    traffic,
    clock.workspaceId,
  );
  const checks = [];
  /** The records that the webhook examples are about, before the add-on worked on them. */
  const early = structuredClone(clock.state);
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
  /** The same for a visit whose time says nothing about the add-on either. */
  const quietly = async (act) =>
    (await expecting(() => traffic.withoutTime(act))).value;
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
  const visit = (path, person) =>
    answered(() => clock.sendComponent(path, person));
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
    const reply = await cloneOf(response)
      .json()
      .catch(() => undefined);
    return reply?.status === "started";
  }
  const world = personIn(clock, typed);
  const secrets = watchSecrets(storage.db, typed, options.secretPages);
  const actionAt = (path) =>
    routeAt(
      slots.filter(({ type }) => type === "Action"),
      path,
      ({ route }) => route.path,
    );
  const owner = {
    pages,
    world,
    async visit(path) {
      const name = `GET ${path}`;
      const { value: response, calls } = await runs.during(name, () =>
        visit(path),
      );
      if (response.ok) {
        if (usual.has(name))
          usual.set(name, { response: cloneOf(response), calls });
        return { html: await response.text() };
      }
      const first = usual.get(`GET ${path.split("?")[0]}`).response;
      if (broke(response) && first.ok && !unmet(calls))
        broken.set(
          name.split("?")[0],
          `${name.split("?")[0]} (${response.status} ${await reason(cloneOf(response))})`,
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
      await secrets.sent(form, ok);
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
   * "components.render". What the add-on needed counts only when the correct request did not get it either. Returns the
   * answer.
   */
  async function judge(name, label, act, { failures, warnings }) {
    const { value } = await expecting(() => runs.during(name, act));
    const before = usual.get(name);
    if (!broke(value.value) || broke(before.response)) return value.value;
    const missing =
      value.calls.find((each) => each.unanswered)?.unanswered ??
      (before.response.ok ? undefined : unmet(value.calls));
    if (missing) warnings.push(`${name} ${label}: ${missing}`);
    else failures.push(`${name} ${label}`);
    return value.value;
  }

  /** The paths of the actions that a page has a button for. The page's script adds the buttons. */
  async function buttons() {
    const paths = new Set();
    for (const [page, actions] of Object.entries(plan.actions ?? {})) {
      const { response } = usual.get(`GET ${page}`);
      if ((await cloneOf(response).text()).includes(actionsScript))
        for (const [, path] of actions) paths.add(path);
    }
    return paths;
  }
  /** Whether an action refused a request without fields because it reads some. The kit's own refusal names them. */
  async function wantsFields(slot, response) {
    if (response.status !== 400) return false;
    const reply = await cloneOf(response)
      .json()
      .catch(() => undefined);
    return (
      Boolean(reply?.errors) ||
      (!slot.descriptor.body &&
        (await bodyUse(directory, handlerFile(slot))) === "reads")
    );
  }

  /** What this check found out about the views and actions, for its three verdicts about them. */
  const found = { failures: [], open: [], warnings: [], refusedButtons: [] };
  const examined = new Set();
  /**
   * An answer without success, which `text` describes. A test of the project can still show that the route works. When
   * this check could not judge the route, `excused`, it is a warning without such a test, and else a failure.
   */
  const refusedBy = (slot, text, excused) =>
    found.open.push({ name: nameOf(slot), text, excused });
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
        if (!all) usual.set(name, { response: cloneOf(response), calls });
        const missing = unmet(calls);
        const said =
          (response.status >= 500 && missing) ||
          (await reason(cloneOf(response)));
        const text = `${name} (${response.status} ${said})`;
        if (await did(slot, response)) {
          const unanswered = calls.find((each) => each.unanswered)?.unanswered;
          if (!sample.real)
            refusedBy(slot, `${name} (its path got no ID of a record)`, true);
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
        if (all) refusedBy(slot, text, response.ok || Boolean(missing));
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
      (response.status >= 500 && missing) || (await reason(cloneOf(response)));
    const text = `${name} (${response.status} ${said})`;
    if (broken) found.failures.push(text);
    else if (!ok) refusedBy(slot, text, response.ok || Boolean(missing));
  }

  async function routes() {
    const untouched = await untouchedRoutes(directory, plan);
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
      routesCheck({
        none: slots.length ? undefined : "The add-on has no view or action.",
        ...found,
        passed: shown.length
          ? `Every view and action answered with success. This check sent the forms of the pages with what they offer (${join([...forms, ...names(false)])})${shown.length < slots.length ? ", and an example request to the other routes" : ""}.`
          : "Every view and action answered an example request with success.",
        routes: slots.map(({ route: { method, path } }) => ({
          method,
          path,
          generated: untouched.some(
            (route) => route.method === method && route.path === path,
          ),
        })),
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
          "In this run no page showed a form, a button in a row, or a button that the kit adds for an action without fields.",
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
        usual.set(`webhook ${event}`, { response: delivery, calls });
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
    if (!schedules?.length) return;
    // A job can wait until another one has ended, and the kit stops one before the limit of D1. Then it starts, or goes
    // on, when the schedules are checked again.
    for (let turn = 0; turn <= schedules.length; turn++) {
      const { value: outcomes, settled } = await runs.during(
        "the schedule",
        () => app.runSchedules(),
      );
      let waits = false;
      for (const {
        job,
        workspaceId,
        status,
        reason: refusal,
        completion,
      } of outcomes) {
        refusals.set(job, refusal);
        waits ||= status === "refused";
        if (!settled) continue;
        // A handler can catch the error of that stop, so ask the kit how the run ended.
        const ended = await completion?.catch(() => undefined);
        if (ended?.reason !== "query-limit") continue;
        waits = true;
        const run = runs.of(job, workspaceId === clock.workspaceId).at(-1);
        if (run) run.atLimit = true;
      }
      if (!waits) break;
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
    for (const { job } of jobs) {
      const last = runs.of(job, false).at(-1);
      if (last?.status === "failed" && !unmet(last.calls))
        if (runs.of(job).at(-1)?.status === "succeeded")
          options.second.broke(`the job ${job}`);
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
    const open = [];
    const worked = [];
    for (const { job, uses } of jobs) {
      const unseen = (why) => open.push({ job, uses, text: `${job} (${why})` });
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
          unseen(
            `it ${status === "failed" ? "failed" : "did not end"} after ${startedBy}${missing && `: ${missing}`}`,
          );
      }
      if (!started.length) unseen("nothing started it");
      else if (!started.some(calledOne))
        unseen(`it called none of ${uses.join(", ")}`);
    }
    const declared = unique(
      [...plan.slots, ...plan.kept].flatMap(({ uses = [] }) => uses),
    ).filter((operation) => options.isWrite?.(operation));
    checks.push(
      jobsCheck({ jobs: jobs.length, failures, open }),
      workSeen({
        declared,
        written: traffic.writes.filter(({ operation }) =>
          declared.includes(operation),
        ),
        jobs: jobs.map(({ job, uses }) => ({ job, uses })),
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
    const unopened = traffic.unopenedLists(
      plan.slots.flatMap(({ uses = [] }) => uses),
    );
    checks.push(
      listsCheck({
        used: traffic.openedLists.size > 0 || unopened.length > 0,
        open,
        short,
        unopened,
      }),
    );
  }

  async function wrongInput() {
    const found = { failures: [], warnings: [] };
    const accepted = new Set();
    const names = await queryNames(directory);
    const shared = [...names].flatMap(([file, read]) =>
      file.startsWith("src/lib/") ? read : [],
    );
    /** The parameters that a view or an action without a declared query reads. An action can change something. */
    const undeclared = ({ type, descriptor, ...slot }) => {
      if (descriptor.query) return [];
      const own = names.get(handlerFile(slot)) ?? [];
      return type === "View" ? [...own, ...shared] : own;
    };
    for (const slot of slots) {
      const { path, body } = formOf(slot) ?? {};
      const sample = { ...sampleOf(slot, clock), ...(body && { path, body }) };
      const read = undeclared(slot);
      for (const { label, ...wrong } of [
        ...wrongRequests(slot, sample),
        ...(read.length ? wrongQueries(read) : []),
      ]) {
        const response = await judge(
          nameOf(slot),
          label,
          () => call(slot, { ...sample, ...wrong }),
          found,
        );
        if (response.ok) accepted.add(nameOf(slot));
      }
    }
    const everywhere = [...names.values()].flat();
    for (const { path } of pages) {
      const name = `GET ${path}`;
      const before = found.failures.length;
      // An action can have saved a value that the page cannot show. Then no query is the cause.
      if (accepted.size)
        await judge(
          name,
          `because ${join([...accepted])} accepted wrong input that it cannot show`,
          () => visit(path),
          found,
        );
      if (found.failures.length > before) continue;
      const html = await cloneOf(usual.get(name).response).text();
      const read = [...everywhere, ...queriesOf(html)];
      for (const { label, query } of wrongQueries(
        read.length ? read : ["page"],
      ))
        await judge(name, label, () => visit(urlOf(path, query)), found);
    }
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

  /**
   * Let each person have finished work a minute ago while `act` runs. The clock is days after the entries of the
   * workspace then, so a page about today or this week shows none, and nobody sees whether it hides that a read failed.
   */
  async function withRecentWork(act) {
    const { entries } = clock.state;
    const end = clock.now() - 60_000;
    const last = new Map(
      entries
        .filter(
          ({ type, timeInterval }) => type === "REGULAR" && timeInterval.end,
        )
        .map((entry) => [entry.userId, entry]),
    );
    const recent = [...last.values()].map((entry, place) => {
      const { timeInterval } = entry;
      const length =
        Date.parse(timeInterval.end) - Date.parse(timeInterval.start);
      return {
        ...entry,
        id: `5eed${String(place).padStart(20, "0")}`,
        timeInterval: {
          ...timeInterval,
          start: inSeconds(end - length),
          end: inSeconds(end),
        },
      };
    });
    entries.push(...recent);
    try {
      await act();
    } finally {
      for (const entry of recent) {
        const place = entries.indexOf(entry);
        if (place >= 0) entries.splice(place, 1);
      }
    }
  }

  /** What the pages, views and links did while Clockify failed. */
  const outages = { failures: [], hidden: [], silent: [], reading: 0 };
  /**
   * Open one of them while every call to Clockify fails. `mayBreak` is set for one whose reader keeps what it has after
   * an error, such as a feed, or shows the error, as a page does for its view. `uses` holds the operations that the spec
   * declares for it.
   */
  async function whileFailing(name, open, { uses = [], mayBreak } = {}) {
    const asks = ({ calls }) => calls.some(({ operation }) => operation);
    let before = usual.get(name);
    // Since the last visit, a job can have stored what makes the page ask Clockify.
    if (!before || !asks(before)) {
      const { value: response, calls } = await quietly(() =>
        runs.during(name, open),
      );
      before = { response, calls };
    }
    if (broke(before.response)) return;
    if (!asks(before)) {
      if (uses.length && before.response.ok) outages.silent.push(name);
      return;
    }
    outages.reading++;
    const hiding = { name, statuses: [], emptied: [] };
    /** Fail every call, or those of one operation, and say whether the page hid it. */
    const failing = async (status, only) => {
      const { value: opened, caused } = await expecting(() =>
        traffic.withoutTime(() =>
          traffic.withOutage(status, () => traffic.during(name, open), only),
        ),
      );
      const page = opened.value;
      // A page that kept what it read before sent nothing that Clockify could refuse.
      const emptied =
        opened.calls.some(({ operation }) => operation === "outage") &&
        (await hiddenFailure(page, {
          empty: () => quietly(() => traffic.withoutRecords(open, only)),
          usual: () => quietly(open),
          later: () => clock.advance(otherTimeMs),
        }));
      if (emptied) {
        hiding.statuses = [...new Set([...hiding.statuses, status])];
        hiding.emptied = [...new Set([...hiding.emptied, ...emptied])];
      }
      // The kit answers for a page that did not catch Clockify's error, with a document that says what to do.
      if (mayBreak || !broke(page)) return;
      if (isDocument(page) && !(await crashed(page))) return;
      const why = late.has(page) ? "no answer in time" : caused[0]?.summary;
      outages.failures.push(
        `${name.replace("GET ", "")} while Clockify answers ${status}${only ? ` to ${only}` : ""}${why ? ` (${why})` : ""}`,
      );
    };
    const found = outages.failures.length;
    for (const status of [500, 429]) await failing(status);
    const read = new Set(
      before.calls.map(({ operation }) => operation).filter(Boolean),
    );
    // While every call fails, a page stops at its first read. What it does with an error of a later one shows only when
    // that one fails alone.
    if (
      read.size > 1 &&
      !hiding.statuses.length &&
      outages.failures.length === found
    )
      for (const operation of read) await failing(500, operation);
    if (hiding.statuses.length) outages.hidden.push(hiding);
  }

  async function outage() {
    await openAll((name, open, { uses, isView }) =>
      whileFailing(name, open, { uses, mayBreak: isView }),
    );
    const { failures, hidden, silent, reading } = outages;
    const check = verdict("pages.outage", {
      none:
        reading || silent.length
          ? undefined
          : "No page, view or link calls Clockify while it opens.",
      failures,
      failed:
        "These pages break when a call to Clockify fails. Show the rest of the page, or do not catch Clockify's error: the kit then answers with a page that says what happened. Pages:",
      warnings: silent,
      warned:
        "These have `uses` and did not call Clockify when this check made it fail, so nothing shows what they say then. Open them in a test with the records that make them ask, while Clockify answers 500:",
      passed:
        "Every page answers while Clockify fails, and no page, view or link answers as if the workspace had no records.",
    });
    checks.push(withHidden(check, hidden));
  }

  /**
   * Open the pages and views that are for everyone as each kind of person. Clockify refuses some reads to a team manager
   * that it allows a plain member, such as the profile of another person, and the token does not tell the two apart.
   */
  async function managers() {
    const failures = [];
    const warnings = [];
    const answers = new Map();
    for (const role of ["owner", "member", "team_manager"])
      await openAll(
        async (name, open, about) => {
          const { value } = await expecting(() => runs.during(name, open));
          const { value: response, calls } = value;
          if (role !== "team_manager") {
            answers.set(name, [...(answers.get(name) ?? []), response.ok]);
            return;
          }
          if (response.ok) {
            const known = new Set(
              usual.get(name)?.calls.map(({ operation }) => operation),
            );
            // What only a team manager makes the page read can fail too.
            if (
              calls.some(({ operation }) => operation && !known.has(operation))
            )
              await whileFailing(`${name} as a team manager`, open, {
                mayBreak: about.isView,
              });
            return;
          }
          if (!answers.get(name).every(Boolean)) return;
          const missing = unmet(calls);
          if (missing) warnings.push(`${name}: ${missing}`);
          else
            failures.push(
              `${name} (${response.status} ${await reason(response)})`,
            );
        },
        { role },
      );
    checks.push(
      verdict("components.managers", {
        none: answers.size
          ? undefined
          : "The add-on has no page or view for everyone.",
        failures,
        failed:
          "The owner and a plain member can open these, and a team manager gets an error. Clockify refuses some reads to a team manager, such as memberProfiles.get about another person. Leave such a read out for a team manager, or let a job with the add-on's own rights store what the page shows:",
        warnings,
        warned:
          "This check has no answer for a call of these for a team manager, so they are not shown:",
        passed:
          "A team manager can open each page and view that the owner and a plain member can open.",
      }),
    );
  }

  /** What a plain member sees, when the spec records that only admins may see the result. */
  async function viewers() {
    const { viewers: choice } = options;
    if (!choice) return;
    const links = plan.slots.filter(({ type }) => type === "Link");
    checks.push(
      await pageViewers({
        choice,
        links: links.map(({ id }) => id),
        openAll,
        quietly,
        traffic,
        clock,
      }),
    );
  }

  /** An admin saves other settings while Clockify limits the rate. */
  async function savedSettings() {
    const { limited } = options;
    const { value: lost = [] } = limited
      ? await expecting(() =>
          traffic.withoutTime(() =>
            limited.lost({
              settled: runs.settle,
              async later() {
                await clock.advance(nextScheduleMs);
                await runSchedules();
                await runs.settle();
              },
            }),
          ),
        )
      : {};
    checks.push(
      lost.length
        ? { id: "settings.limited", status: "fail", message: lost.join(" ") }
        : limited?.refused
          ? {
              id: "settings.limited",
              status: "pass",
              message:
                "Each write that Clockify refused once for its rate limit during the settings event came again.",
            }
          : {
              id: "settings.limited",
              status: "skip",
              message: limited
                ? "The settings event wrote nothing to Clockify."
                : "The add-on does nothing when an admin saves the settings.",
            },
    );
  }

  /**
   * How long each request that writes takes while Clockify refuses its writes. A loop of the add-on's own that waits and
   * tries again passes every check that refuses a write once, and is still busy when nobody waits for it any more. The
   * write of a webhook must also come later: when Clockify delivers a failed event again, or from a scheduled job.
   */
  async function limitedRequests() {
    const { limits, limited } = options;
    if (!limits) return;
    const requests = [
      ...(limited ? [{ name: "SETTINGS_UPDATED", most: eventMs }] : []),
      ...webhookExamples.flatMap(({ event, path, payload }) =>
        options
          .exampleDeliveries(event, payload, clock.state)
          .filter(({ about }) => about !== gone)
          .map((example) => newRecordOf(example, clock.state, early))
          .map((example) => ({
            name: event,
            most: eventMs,
            event: true,
            send: () =>
              clock.sendWebhook(
                event,
                { ...example.payload, workspaceId: clock.workspaceId },
                { path },
              ),
          })),
      ),
      ...slots
        .filter(({ type }) => type === "Action")
        .map((slot) => ({
          name: nameOf(slot),
          most: personMs,
          send: () => call(slot, formOf(slot) ?? sampleOf(slot, clock, true)),
        })),
    ];
    const failures = new Map();
    const lost = new Map();
    let writes = false;
    let events = false;
    for (const { name, most, event, send } of requests) {
      if (failures.has(name)) continue;
      const { value: took } = await expecting(() =>
        traffic.withoutTime(async () => {
          let answer;
          const took = await limits.whileLimited(
            send && (async () => (answer = await send())),
          );
          await runs.settle();
          if (!event || !took.write) return took;
          events = true;
          for (const pause of redeliveryMs) {
            if (answer?.ok || !took.missing().length) break;
            await clock.advance(pause);
            answer = await answered(send);
            await runs.settle();
          }
          if (took.missing().length) {
            await clock.advance(nextScheduleMs);
            await runSchedules();
            await runs.settle();
          }
          const [write] = took.missing();
          if (write) lost.set(name, `${name} (${write})`);
          return took;
        }),
      );
      writes ||= took.write !== undefined;
      if (took.write && took.ms > most)
        failures.set(
          name,
          `${name} (${Math.round(took.ms / 1000)} s for ${took.write}, and it has ${most / 1000} s)`,
        );
    }
    checks.push(
      verdict("requests.limited", {
        none: writes
          ? undefined
          : "No settings event, webhook or action wrote to Clockify in this run.",
        failures: [...failures.values()],
        failed:
          "These requests wait and send a write again and again while Clockify refuses it for its rate limit (HTTP 429), so their answer comes when nobody waits for it any more. Clockify then sends a webhook again, and the change of a settings event can be lost. Start a job with ctx.jobs.start, and send each write there with writeOnce, which waits as long as Clockify asks. In a request, writeOnce stops in time. The requests:",
        passed:
          "Each request that writes answers in time, also while Clockify refuses its writes for the rate limit.",
      }),
      verdict("webhooks.limited", {
        none: events ? undefined : "No webhook wrote to Clockify in this run.",
        failures: [...lost.values()],
        failed:
          "Clockify refused a write of these webhooks for its rate limit (HTTP 429), and the write never came: not when Clockify delivered the event again, and not from a scheduled job. Clockify delivers an event again only when the handler fails, so do not hide the error, and do not note the event as done before its write. Or start a job with ctx.jobs.start, and send the write there with writeOnce. The webhooks:",
        passed:
          "Each write of a webhook that Clockify refused for its rate limit came later.",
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

  /** Open the links that the add-on made in this run, as a person who has no login, also while Clockify fails. */
  async function linkPages() {
    const links = plan.slots.filter(({ type }) => type === "Link");
    if (!links.length) return;
    const { made, header, origin } = options.links;
    const { workspaceId } = clock;
    const known = links.map(({ id, link, descriptor, uses }) => ({
      id: id.replace(/^links\./, ""),
      path: link.path,
      feed: descriptor.feed,
      submit: Boolean(descriptor.submit),
      uses,
    }));
    // A link can end when its form is sent, and later in the run each one has.
    for (const { id, path, feed, uses } of known)
      for (const { credential } of newestLinks(made, id, workspaceId)) {
        const { url, headers } = linkRequest(
          { path, feed, credential },
          header,
        );
        const open = () =>
          answered(() => options.sendStranger(url, { method: "GET", headers }));
        const { value: response } = await expecting(open);
        if (!response.ok) continue;
        await whileFailing(`GET ${path}`, open, { uses, mayBreak: feed });
        break;
      }
    checks.push(
      await openLinks(known, made, {
        workspaceId,
        header,
        origin,
        world,
        async ask(label, path, init) {
          const { value: response, calls } = await runs.during(label, () =>
            answered(() => options.sendStranger(path, init)),
          );
          const missing = unmet(calls);
          const said =
            (response.status >= 500 && missing) ||
            (await reason(cloneOf(response)));
          return {
            response,
            text: `${label} (${response.status} ${said})`,
            broke: response.status >= 500 && !missing,
          };
        },
      }),
    );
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

  /** Let a second workspace use the add-on, and then open every page and view of the first one again. */
  async function secondWorkspace() {
    await expecting(() =>
      options.second.work({
        during: runs.during,
        worked: (name) => usual.get(name)?.response.ok ?? true,
        pages,
        webhookExamples,
        exampleDeliveries: options.exampleDeliveries,
      }),
    );
    await expecting(() => openAll(runs.during));
  }

  /**
   * Open each page and call each view once: `open` gets its name, what sends the request, and what it is. A `person`
   * opens only what is for everyone.
   */
  async function openAll(open, person) {
    for (const { path, accessLevel } of pages) {
      if (person && accessLevel === "ADMINS") continue;
      const { uses } = plan.slots.find(({ page }) => page === path) ?? {};
      await open(`GET ${path}`, () => visit(path, person), { uses });
    }
    for (const slot of slots.filter(({ route }) => route.method === "GET")) {
      if (person && slot.route.admin) continue;
      const ask = () => call(slot, sampleOf(slot, clock, true), person);
      await open(nameOf(slot), ask, { uses: slot.uses, isView: true });
    }
  }

  /** Open each page and view once in a workspace with many people, and let the jobs of a Worker run once more there. */
  async function manyPeople() {
    const seen = new Map(jobs.map(({ job }) => [job, runs.of(job).length]));
    const earlier = new Map(seen);
    const before = jobs.map(({ job }) => ({
      job,
      worked: runs.of(job).some(({ status }) => status === "succeeded"),
    }));
    options.addPeople();
    // What waits or breaks there is a finding of these two checks only.
    const there = (act) => traffic.withoutTime(() => expecting(act));
    const visits = [];
    await there(() =>
      openAll(async (name, act) => {
        const { value: response, calls } = await runs.during(name, act);
        const worked = usual.get(name)?.response.ok && !unmet(calls);
        visits.push({
          name,
          calls,
          ...(worked &&
            broke(response) && {
              broke: `${response.status} ${await reason(response)}`,
            }),
        });
      }),
    );
    checks.push(pagesCheck(visits));
    const often = jobs.filter(
      ({ job }) =>
        schedules?.includes(job) &&
        minutesOf(plan.spec?.jobs?.[job]?.every ?? "hour") <= oftenMinutes,
    );
    /** What these jobs asked in this workspace: each run since it has many people. */
    const judgeOften = () => {
      if (often.length)
        checks.push(
          oftenCheck(
            often.map(({ job }) => ({
              job,
              runs: runs.of(job).slice(earlier.get(job)),
            })),
          ),
        );
    };
    if (!options.worker || !jobs.length) {
      if (often.length)
        await there(async () => {
          await clock.advance(nextScheduleMs);
          await runSchedules();
          await runs.settle();
        });
      judgeOften();
      return;
    }
    const newRuns = (wanted) =>
      wanted.map(({ job }) => {
        const all = runs.of(job);
        const from = seen.get(job);
        seen.set(job, all.length);
        return all.slice(from);
      });
    let first = true;
    /** Let these jobs run once, and give the runs of each since the last round. */
    const work = async (wanted) => {
      await there(async () => {
        // The forms save what a job needs, and they start one that has no schedule.
        if (first || !wanted.every(({ job }) => schedules?.includes(job))) {
          use.again();
          await use.walk();
          for (const slot of slots.filter(({ route }) =>
            buttonPaths.has(route.path),
          ))
            await runs.during(nameOf(slot), () =>
              call(slot, sampleOf(slot, clock, false)),
            );
        }
        // The kit starts a job that goes on at the next check of the schedules. Any other one starts over after its
        // period, and it comes again at the same hour a week later: on another day it can have less to do.
        for (const wait of first
          ? [nextScheduleMs]
          : [nextCheckMs, weekHours * hourMs - nextCheckMs]) {
          await clock.advance(wait);
          await runSchedules();
          if (wanted.every(({ job }) => runs.of(job).length > seen.get(job)))
            break;
        }
        await runs.settle();
      });
      first = false;
      return newRuns(wanted);
    };
    /** The schedules at each hour of a week, or on each day when a job runs once a day. */
    const week = () => {
      // The SDK reconciles a projection each hour.
      const everies = schedules.map(
        (job) => plan.spec.jobs?.[job]?.every ?? "hour",
      );
      const daily = everies.every((every) => every === "day");
      const from = clock.now();
      const shortest = Math.min(...everies.map(minutesOf)) * 60_000;
      /** A job that the kit stopped can have moved the clock past that hour. The same hour of the week comes again. */
      const startAt = async (time) => {
        let at = time;
        while (at <= clock.now()) at += weekHours * hourMs;
        await there(async () => {
          await clock.advance(at - clock.now());
          await runSchedules();
          await runs.settle();
        });
        return newRuns(jobs);
      };
      return {
        steps: daily ? 7 : weekHours,
        unit: daily ? "day" : "hour",
        now: () => clock.now(),
        next: (step) =>
          startAt(daily ? dayStep(step, from) : weekStep(step, from)),
        again: startAt,
        follow: () => startAt(clock.now() + shortest),
      };
    };
    const start = clock.now();
    checks.push(
      await peopleCheck(before, work, {
        ...(schedules?.length && { week: week() }),
        withoutStop: options.worker.withoutStop,
        asIf: options.worker.asIf,
        done: () => workDone(storage.db, clock, start),
      }),
    );
    judgeOften();
  }

  /** Give the add-on an address and a secret again, so that the next runs of its jobs can send messages. */
  async function messages() {
    if (!options.sends) return;
    use.again();
    await expecting(() => use.walk());
    await clock.advance(nextScheduleMs);
    await runSchedules();
  }

  return {
    async run() {
      await runs.settle();
      await visitPages();
      const taken = await usePages();
      await routes();
      if (options.second) await secondWorkspace();
      if (taken) {
        // A button can have removed what the forms saved. The next jobs and the removal of the add-on need it again.
        use.again();
        await use.walk();
      }
      // A link lasts for days, and the next schedules are later than that.
      await linkPages();
      await clock.advance(nextScheduleMs);
      await scheduledJobs();
      work();
      lists();
      await withRecentWork(managers);
      await withRecentWork(viewers);
      await wrongInput();
      await withRecentWork(outage);
      const stored = secrets.check();
      if (stored) checks.push(stored);
      await messages();
      await runs.settle();
      await limitedRequests();
      // It ends with the settings that the add-on declares.
      await savedSettings();
      await access();
      if (options.addPeople) await manyPeople();
      return checks;
    },
  };
}
