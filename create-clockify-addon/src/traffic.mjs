import { AsyncLocalStorage } from "node:async_hooks";
import { withoutRows } from "./outage-pages.mjs";
import { cloneOf } from "./planted/clone.mjs";
import { verdict } from "./verdict.mjs";
import { moneyOf } from "./work-seen.mjs";

/** The rows on the default page of a list that names no size, where the list has another one than 50. */
const defaultRows = new Map([["timeEntries.listInProgress", 10]]);
const defaultPage = 50;
const outages = {
  500: () => Response.json({ message: "Internal error" }, { status: 500 }),
  // The kit waits as long as the answer asks. The check shows what the page does with the error, not the pauses.
  429: () =>
    Response.json(
      { message: "Too many requests", code: 429 },
      { status: 429, headers: { "retry-after": "0" } },
    ),
};

/** What the add-on does now: a request, a webhook or a job, with the calls that it makes. */
const context = new AsyncLocalStorage();
/** This machine's time. While the emulator runs, performance.now() tells the emulator's time instead. */
const elapsedMs = () => Number(process.hrtime.bigint()) / 1e6;
const note = (call) => {
  for (let run = context.getStore(); run; run = run.outer) run.calls.push(call);
};

const pagingFields = new Set(["page", "page-size", "pageSize"]);
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The page and the size that a list request asks for, and the rest of it, which stays the same on every page. */
function paging(url, text) {
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const query = Object.fromEntries(url.searchParams);
  const hasPage = (part) =>
    isObject(part) && Object.keys(part).some((name) => pagingFields.has(name));
  // A report takes its page in a filter inside the body.
  const report = isObject(body) && Object.values(body).find(hasPage);
  const {
    page,
    "page-size": size,
    pageSize = size,
  } = [query, body, report].find(hasPage) ?? {};
  const rest = [query, body].map((part) =>
    JSON.stringify(part ?? {}, (name, value) =>
      pagingFields.has(name) ? undefined : value,
    ),
  );
  return {
    page: Number(page ?? 1),
    size: pageSize === undefined ? undefined : Number(pageSize),
    list: [url.pathname, ...rest].join(" "),
    everything: Boolean(report) || rest.every((part) => part === "{}"),
    report: Boolean(report),
  };
}

/** The rows of an answer and, where it says so, how many the whole list has. An object holds them in its longest list. */
function rowsOf(answer) {
  if (Array.isArray(answer)) return { rows: answer };
  if (!isObject(answer)) return {};
  const [rows] = Object.values(answer)
    .filter(Array.isArray)
    .sort((a, b) => b.length - a.length);
  const total = answer.total ?? answer.count;
  return { rows, total: typeof total === "number" ? total : undefined };
}

/**
 * Watch what the add-on sends to the emulator. `transport` stands between the two, as in `openTwin`.
 * `during(label, act)` runs `act` and returns the calls that it made, also after it answered. Each call names its
 * operation, the text of its request, whether it succeeded, and the person `by` whose rights Clockify judged it.
 * `job(name, act)` does so for one run of a job, whose calls are its own. `jobs` lists these runs with their
 * workspace. `withOutage` makes every call fail, or those of one operation. `withoutRecords` empties the answer of each
 * list and report, or of one operation, and names the operations that had rows. `counts("refusals")` and `counts("time")` are false during
 * `withoutRefusals` and `withoutTime`: what the emulator cannot answer, or the time that the add-on takes, then says
 * nothing about the add-on. `workMs()` is how long this machine has worked on everything but the answers of the
 * emulator. `openLists()` names the lists of which the add-on read a page and not the next one, and `shortLists()` the
 * operations that never had a second page. `openedLists` holds the operations of which it read a page, and
 * `unopenedLists(uses)` gives those of `uses` of which it read none. `writes` holds each request that Clockify took and
 * that is no GET, with its operation and the money that it left there. `wholeLists()` names the lists that the add-on
 * read to the end over more than one page. `requests()` is the emulator's log, `isPaged` tells whether an operation
 * answers page by page, and `home()` gives the currency of the workspace.
 */
export function watchTraffic(requests, isPaged, home) {
  const lists = new Map();
  const opened = new Set();
  const jobs = [];
  const writes = [];
  const left = { refusals: 0, time: 0 };
  /** The emulator's work. Requests that it answers at the same time count once. */
  const answers = { open: 0, since: 0, ms: 0 };
  let outage;
  let emptied;

  const without = (what) => async (act) => {
    left[what]++;
    try {
      return await act();
    } finally {
      left[what]--;
    }
  };

  async function follow(request, text, response, operation, label) {
    if (!isPaged(operation)) return;
    opened.add(operation);
    const { page, size, list, everything, report } = paging(
      new URL(request.url),
      text,
    );
    const { rows, total } = rowsOf(
      await cloneOf(response)
        .json()
        .catch(() => undefined),
    );
    // One row is a look for the latest record or for any record, not a list.
    if (!rows || size === 1) return;
    const usual = defaultRows.get(operation) ?? defaultPage;
    const last = response.headers.get("last-page");
    const more =
      last !== null
        ? last === "false"
        : total !== undefined
          ? page * (size ?? usual) < total
          : rows.length >= (size ?? usual);
    const key = `${label} ${list}`;
    const seen = lists.get(key) ?? { operation, label, pages: new Map() };
    seen.pages.set(page, more);
    // No helper reads the pages of a report, so only a second page shows that the add-on's own loop goes on.
    seen.long ||= more || page > 1 || (!report && rows.length > usual);
    seen.everything = everything;
    lists.set(key, seen);
  }

  /** The answer without its rows. Another answer than that of a list or a report stays as it is. */
  async function emptyOf(response, operation) {
    const answer = await cloneOf(response)
      .json()
      .catch(() => undefined);
    const isList =
      Array.isArray(answer) ||
      isPaged(operation) ||
      operation.startsWith("reports.");
    const empty = isList ? withoutRows(answer) : answer;
    if (JSON.stringify(empty) === JSON.stringify(answer)) return response;
    emptied.operations.add(operation);
    return Response.json(empty, { headers: { "last-page": "true" } });
  }

  async function transport(request, next) {
    if (!answers.open++) answers.since = elapsedMs();
    try {
      return await answer(request, next);
    } finally {
      if (!--answers.open) answers.ms += elapsedMs() - answers.since;
    }
  }

  async function answer(request, next) {
    const run = context.getStore();
    const refuse = () => {
      note({ operation: "outage" });
      return outages[outage.status]();
    };
    if (outage && !outage.operation) return refuse();
    const text = await cloneOf(request).text();
    const response = await next(request);
    const path = new URL(request.url).pathname;
    const logged = requests().findLast(
      (entry) =>
        entry.method === request.method &&
        entry.status === response.status &&
        path.endsWith(entry.path),
    );
    const operation = logged?.action ?? "unknown";
    // The emulator alone knows the operation of a request, so it answers first.
    if (outage?.operation === operation) return refuse();
    const unanswered = logged?.refusal?.reason;
    note({
      operation,
      ok: response.ok,
      by: logged?.userId,
      request: request.url + text,
      ...(unanswered && { unanswered }),
    });
    if (emptied && response.ok && (emptied.only ?? operation) === operation)
      return emptyOf(response, operation);
    if (response.ok)
      await follow(request, text, response, operation, run?.label);
    if (response.ok && request.method !== "GET") {
      const answer = await cloneOf(response).text();
      const money = moneyOf(operation, text, answer, home);
      writes.push({ operation, money });
    }
    return response;
  }

  return {
    transport,
    jobs,
    writes,
    counts: (what) => !left[what],
    withoutRefusals: without("refusals"),
    withoutTime: without("time"),
    workMs: () => (answers.open ? answers.since : elapsedMs()) - answers.ms,
    async during(label, act) {
      const run = { label, calls: [], outer: context.getStore() };
      return { value: await context.run(run, act), calls: run.calls };
    },
    async job(name, act, workspaceId) {
      let from = context.getStore();
      while (from?.outer) from = from.outer;
      const run = {
        name,
        workspaceId,
        label: `job ${name}`,
        startedBy: from?.label ?? "the start of the add-on",
        status: "running",
        calls: [],
        queries: 0,
      };
      jobs.push(run);
      try {
        const value = await context.run(run, act);
        run.status = "succeeded";
        return value;
      } catch (error) {
        run.status = "failed";
        run.reason = error instanceof Error ? error.message : String(error);
        run.atLimit = isAtLimit(error);
        throw error;
      }
    },
    /** Count a query that the run of a job sends to the database. */
    query() {
      const run = context.getStore();
      if (run?.queries !== undefined) run.queries++;
    },
    async withOutage(status, act, operation) {
      outage = { status, operation };
      try {
        return await act();
      } finally {
        outage = undefined;
      }
    },
    async withoutRecords(act, only) {
      const operations = new Set();
      emptied = { operations, only };
      try {
        return { page: await act(), emptied: [...operations] };
      } finally {
        emptied = undefined;
      }
    },
    openLists: () => [...lists.values()].filter(goesOn),
    wholeLists: () =>
      [...lists.values()]
        .filter((list) => list.long && !goesOn(list))
        .map(({ operation }) => operation),
    openedLists: opened,
    unopenedLists: (uses) =>
      [...new Set(uses)].filter(
        (operation) => isPaged(operation) && !opened.has(operation),
      ),
    shortLists() {
      const read = [...lists.values()];
      const long = new Set(
        read.filter((list) => list.long).map(({ operation }) => operation),
      );
      return read
        .filter((list) => list.everything && !long.has(list.operation))
        .map(({ operation }) => operation);
    },
  };
}

/** Whether a list has a page after one that the add-on read, and the add-on did not read it. */
const goesOn = ({ pages }) =>
  [...pages].some(([page, more]) => more && !pages.has(page + 1));

/** The currency of an emulator's workspace. */
export const currencyOf = (clock) =>
  clock.environment().currencies.find(({ isDefault }) => isDefault)?.code;

/**
 * The verdict about the lists that the add-on reads. `open` tells of each that goes on after the last page that the
 * add-on read. `short` holds the operations whose lists had one page or less in the run, and `unopened` those that the
 * run never called. A test of the project that reads such a list to the end over more than one page settles it.
 */
export function listsCheck(found, tests) {
  const { used, open, short, unopened } = found;
  const whole = (tests?.list ?? []).map(({ operation }) => operation);
  const left = (operations) =>
    operations.filter((operation) => !whole.includes(operation));
  const own = [...new Set([...short, ...unopened])].filter((operation) =>
    whole.includes(operation),
  );
  const [few, never] = [left(short), left(unopened)];
  return {
    ...verdict("lists.complete", {
      none: used ? undefined : "The add-on uses no list that comes in pages.",
      warnings: open,
      warned:
        "These lists go on after the last page that the add-on read. If it needs every row, read the pages until the list ends:",
      passed: `The add-on read every list that it opened to the end${own.length ? `. For these only the project's own tests show it, each in at least one place: ${own.join(", ")}` : ""}.`,
      unseen:
        [
          few.length &&
            `The emulator holds one page or less of these lists, so nothing shows that the add-on reads them to the end: ${few.join(", ")}.`,
          never.length &&
            `This run never called these lists of \`uses\`, so nothing shows that the add-on reads them to the end: ${never.join(", ")}.`,
          (few.length || never.length) &&
            "Test each with records for more than one page, and with the settings that make the add-on read it.",
        ]
          .filter(Boolean)
          .join(" ") || undefined,
    }),
    ...((few.length || never.length) && { found }),
  };
}

/** Whether the kit stopped a job before the limit of D1. A client can wrap that error in one of its own. */
function isAtLimit(error) {
  for (let at = error; at instanceof Error; at = at.cause)
    if (at.name === "JobFenceError") return at.reason === "query-limit";
  return false;
}

/** Why a run could not get what it asked for: the emulator holds no answer, or another service had to give it. */
export function unmet(calls) {
  const unanswered = calls.find((call) => call.unanswered)?.unanswered;
  if (unanswered) return unanswered;
  const outside = calls.filter((call) => call.outside);
  if (!outside.length) return "";
  const names = [...new Set(outside.map((call) => call.outside))].join(", ");
  return `it needs a real answer of ${names}${
    outside.some((call) => call.declared)
      ? ": give an example in `answers` of the service"
      : ", and got an empty one"
  }`;
}

/**
 * Keep a local run local: a request to an address outside this machine is not sent and gets an empty 200 answer.
 * A readiness check calls every action, and an action may mail or post something. The run that sent it remembers the
 * address, because an add-on that needs more than an empty answer is right to fail. A call to a declared outside
 * service goes to the receiver on this machine, which gives the example in the spec, so the run remembers that one too.
 */
export function keepLocal() {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { hostname, pathname } = new URL(
      input instanceof Request ? input.url : input,
    );
    if (/^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) {
      // The kit names the service in this header, only for the receiver.
      const service = new Headers(init?.headers).get("x-addon-outside-service");
      if (service)
        note({
          outside: `outside.${service} (${init.method ?? "GET"} ${pathname})`,
          declared: true,
        });
      return original(input, init);
    }
    note({ outside: hostname });
    return new Response("", { status: 200 });
  };
}
