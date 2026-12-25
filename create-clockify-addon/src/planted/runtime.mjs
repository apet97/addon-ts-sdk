// Copied into a temporary copy of an add-on's src while its tests run with a planted bug. Never part of an add-on:
// the project's own src does not import it, and no package exports it. A test can also bundle the copy for a Worker, so
// this file imports nothing of Node. In a Worker the bug works, and nothing is recorded.
import planted from "./bug.mjs";
import { cloneOf } from "./clone.mjs";
import { createdRecords, steady, steadyPath } from "./steady.mjs";

const record = globalThis.process?.env?.CLOCKIFY_PLANTED_RECORD;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const sites = {};
/** What the add-on answered, sent to Clockify or to an outside service, and stored, by what it did. */
const seen = new Map();
let called = false;
let applied = false;
/** Whether the add-on read periods at whose edge no entry can start, and one at whose edge an entry can. */
const edges = { impossible: false, possible: false };
/** The path that the add-on answers now, and the time zone in the token of that request. */
let asked;
let askedZone;
let noted = false;
const users = new Set();
/** The add-on's ID in the emulator, which is a random one for each run. */
const addons = new Set();

const write = (part) =>
  process
    .getBuiltinModule("node:fs")
    .appendFileSync(record, JSON.stringify(part) + "\n");
if (record)
  process.on("exit", () => {
    const known = (text) =>
      [...addons].reduce((all, id) => all.replaceAll(id, "~addon"), text);
    write({
      sites,
      called,
      applied: applied || (edges.impossible && !edges.possible),
      seen: [...seen].map(([what, bodies]) => [
        known(what),
        [...bodies].map(known),
      ]),
    });
  });

// Probes of the code bugs.

const operators = {
  "<": [(a, b) => a < b, (a, b) => a <= b],
  "<=": [(a, b) => a <= b, (a, b) => a < b],
  ">": [(a, b) => a > b, (a, b) => a >= b],
  ">=": [(a, b) => a >= b, (a, b) => a > b],
  "+": [(a, b) => a + b, (a, b) => a - b],
  "-": [(a, b) => a - b, (a, b) => a + b],
};
/** True: the bug would give another value. False: it would not. Null: this is text, where the bug means nothing. */
const note = (id, differs) =>
  (sites[id] = sites[id] || (differs ?? sites[id] ?? null));

/** Notes that a piece of code runs. */
export const reach = (id) => note(id, true);

export function either(id, left, operator, right) {
  const [run, wrong] = operators[operator];
  const value = run(left, right);
  note(
    id,
    typeof value === "string"
      ? undefined
      : !Object.is(value, wrong(left, right)),
  );
  return value;
}

export function zero(id, value) {
  note(id, typeof value === "number" && value !== 0 && !Number.isNaN(value));
  return value;
}

// What the add-on does that somebody can see.

const asText = (body) =>
  body === undefined || body === null
    ? ""
    : typeof body === "string"
      ? body
      : body instanceof Uint8Array
        ? new TextDecoder().decode(body)
        : JSON.stringify(body);

function saw(what, body, now, name = (text) => text) {
  if (!record) return;
  const place = name(what);
  let bodies = seen.get(place);
  if (!bodies) seen.set(place, (bodies = new Set()));
  bodies.add(name(steady(asText(body), now)));
}

function remember(token) {
  try {
    // A Worker has no Buffer. An ID is ASCII, so it does not matter how atob reads other text.
    const claims = token.split(".")[1];
    const { user, addonId, timezone } = JSON.parse(
      atob(claims.replaceAll("-", "+").replaceAll("_", "/")),
    );
    if (typeof user === "string") users.add(user);
    if (typeof addonId === "string") addons.add(addonId);
    if (user) askedZone = timezone || undefined;
  } catch {
    // Not a token.
  }
}

function watchedFetch(now, records, send = globalThis.fetch) {
  return async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const what = `${request.method} ${steadyPath(pathname, now())}`;
    let body = "";
    if (request.method !== "GET") {
      body = await cloneOf(request).text();
      saw(what, body, now(), records.name);
      if (planted.made && /\/time-entries$/.test(pathname)) keepWritten(body);
    }
    const response = await send(request);
    if (record && request.method === "POST" && response.ok) {
      const answer = await cloneOf(response)
        .json()
        .catch(() => undefined);
      if (/^[0-9a-f]{24}$/.test(answer?.id))
        records.add(answer.id, `${what} ${steady(body, now())}`);
    }
    if (request.method === "GET" && pathname.endsWith("/users") && response.ok)
      for (const { id } of await cloneOf(response)
        .json()
        .catch(() => []))
        users.add(id);
    return response;
  };
}

/** The header with which the kit names the service to the receiver of a test. */
const serviceHeader = "x-addon-outside-service";
/** The fetch that notes the messages to outside services. The kit takes the global one when an add-on starts. */
let outsideFetch;
/** The clock of the add-on that started last. The tests of one file can each start one at a time of its own. */
let outsideNow;
function watchOutside(now) {
  outsideNow = now;
  if (!record || globalThis.fetch === outsideFetch) return;
  const send = globalThis.fetch;
  outsideFetch = globalThis.fetch = async (input, init) => {
    const headers = new Headers(init?.headers ?? input.headers);
    const service = headers.get(serviceHeader);
    if (!service) return send(input, init);
    const request = new Request(input, init);
    if (request.method !== "GET")
      saw(
        `${request.method} ${steadyPath(new URL(request.url).pathname, outsideNow())} of outside.${service}`,
        await cloneOf(request).text(),
        outsideNow(),
      );
    // A Request holds the signal that it follows only weakly. With the signal itself, the deadline of the add-on still
    // ends the request after a garbage collection. Otherwise a test clock waits minutes in real time for the answer.
    return send(request, { signal: init?.signal ?? input.signal });
  };
}

function watchedDatabase(now, records, db, tables) {
  const watch = (statements) => {
    for (const { sql, params } of statements)
      if (
        /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql) &&
        tables.some((table) => sql.includes(table))
      )
        saw(
          steady(sql.replace(/\s+/g, " ").trim(), now()),
          params,
          now(),
          records.name,
        );
  };
  return {
    dialect: db.dialect,
    ...(db.queries && { queries: () => db.queries() }),
    run: (statement) => (watch([statement]), db.run(statement)),
    atomic: (statements) => (watch(statements), db.atomic(statements)),
    ...(db.withMigrationLock && {
      withMigrationLock: (namespace, fn) => db.withMigrationLock(namespace, fn),
    }),
    ...(db.close && { close: () => db.close() }),
  };
}

const tablesOf = (migrations = []) =>
  migrations.flatMap(({ statements }) =>
    statements.flatMap((statement) =>
      [
        ...JSON.stringify(statement).matchAll(
          /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?\W*(\w+)/gi,
        ),
      ].map((match) => match[1]),
    ),
  );

const header = (request, name) => [request.headers[name]].flat()[0] ?? "";

/** The add-on's webhooks without what they do on a delete event. The kit still answers and deduplicates it. */
function withoutDeletes(webhooks) {
  const deaf = (spec) => ({
    ...spec,
    handler: (ctx) => {
      called = true;
      if (!ctx.event.endsWith("_DELETED")) return spec.handler(ctx);
      applied = true;
    },
  });
  if (Array.isArray(webhooks)) return webhooks.map(deaf);
  return Object.fromEntries(
    Object.entries(webhooks ?? {}).map(([id, spec]) => [id, deaf(spec)]),
  );
}

/** The kit's own table that `ctx.storage` writes to. */
const storageTable = "clockify_addon_data";

/** Under this name the kit's `redefineAddon` finds the wrapper of an add-on. checkInvariants and tests call it. */
const wrapper = Symbol.for("clockify-addon-sdk.wrapper");

/** `defineAddon` of the kit, with what the add-on does noted and, for "deletes", each delete event lost. */
export const watchedAddon = (defineAddon, redefineAddon) => (input) => {
  const addon = defineAddon(input);
  if (planted.bug !== "deletes") return watched(addon);
  // Only the compiled definition holds the webhooks of a projection.
  const webhooks = withoutDeletes(addon.definition.webhooks);
  return watched(redefineAddon(addon, { webhooks }));
};

/** The add-on with what it does noted. */
function watched(addon) {
  const { migrations, projections = [], outside } = addon.definition;
  const tables = [
    storageTable,
    ...tablesOf(migrations),
    ...projections.map(({ name }) => name),
  ];
  const environments = new WeakMap();
  // Two processes of one add-on have the clock of their emulator in common, and two emulators count the same IDs.
  const created = new WeakMap();
  const recordsOf = (env) => {
    const emulator =
      env.now && env.now !== Date.now ? env.now : (env.db ?? env);
    if (!created.has(emulator)) created.set(emulator, createdRecords());
    return created.get(emulator);
  };
  const environment = (env = {}) => {
    const now = (addonNow = env.now ?? Date.now);
    if (outside) watchOutside(now);
    let own = environments.get(env);
    if (!own)
      environments.set(
        env,
        (own = {
          ...env,
          fetch: watchedFetch(now, recordsOf(env), env.fetch),
          ...(env.db && {
            db: watchedDatabase(now, recordsOf(env), env.db, tables),
          }),
        }),
      );
    return own;
  };
  const known = new WeakSet();
  const watch = (instance, env = {}) => {
    const { now = Date.now } = env;
    if (known.has(instance)) return instance;
    known.add(instance);
    const handle = instance.handle.bind(instance);
    instance.handle = async (request) => {
      remember(request.query?.get("auth_token") ?? "");
      for (const name of Object.keys(request.headers))
        remember(header(request, name));
      if (request.method === "GET") {
        const query = new URLSearchParams(request.query);
        query.delete("auth_token");
        asked = request.path + (query.size ? `?${query}` : "");
      }
      const response = await handle(request);
      asked = undefined;
      saw(
        `${request.method} ${steadyPath(request.path, now())} answered ${response.status ?? 200}`,
        response.body,
        now(),
        recordsOf(env).name,
      );
      return response;
    };
    return instance;
  };
  return Object.freeze({
    ...addon,
    [wrapper]: watched,
    instantiate: async (env) =>
      watch(await addon.instantiate(environment(env)), env),
    ready: async (env) =>
      watch(await addon.ready(env && environment(env)), env),
    fetchHandler: (value) =>
      value instanceof Request
        ? addon.ready().then((app) => watch(app).fetchHandler(value))
        : async (request) =>
            watch(
              await addon.ready(value && environment(value)),
              value,
            ).fetchHandler(request),
  });
}

// The bugs in the helpers.

const moved = (instant, ms) => new Date(Date.parse(instant) + ms).toISOString();
const movedDay = (day, days) =>
  moved(`${day}T00:00:00Z`, days * DAY).slice(0, 10);
const movedWindow = (window, ms) => ({
  ...window,
  start: moved(window.start, ms),
  end: moved(window.end, ms),
});
const wholeSecond = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
const shift = { day: -1, week: -7 };
const starts = (entry) => Date.parse(entry.timeInterval?.start ?? "");
const running = (entry) => !entry.timeInterval?.end;
const stopped = (entry) => ({
  ...entry,
  timeInterval: {
    ...entry.timeInterval,
    end: new Date(starts(entry) + HOUR).toISOString(),
    duration: "PT1H",
  },
});

/** The clock of the add-on that started last. */
let addonNow = Date.now;
/** One entry of each kind that a reader gave or the add-on wrote so far. What its filter lets through, it lets through again. */
const kinds = new Map();
const KINDS = 24;
const plainEntry = {
  description: "Work",
  projectId: null,
  taskId: null,
  tagIds: [],
  billable: true,
  type: "REGULAR",
};

function keepKind(entry) {
  const { type, projectId, taskId, billable, description } = entry;
  const kind = JSON.stringify([
    type,
    projectId,
    taskId,
    billable,
    description,
    entry.tagIds,
    lengthOf(entry),
  ]);
  if (kinds.size < KINDS && !kinds.has(kind)) kinds.set(kind, entry);
}

/** An add-on that looks for its own entry knows it by what it wrote. */
function keepWritten(body) {
  try {
    const entry = JSON.parse(body);
    if (entry.start) keepKind({ ...plainEntry, ...entry });
  } catch {
    // Not an entry.
  }
}

/** How long the entry took. An add-on that looks for its own entry can compare its end too. */
const lengthOf = ({ start, end, timeInterval = { start, end } }) => {
  const length = Date.parse(timeInterval.end) - Date.parse(timeInterval.start);
  return length > 0 ? length : HOUR;
};

/** The length as Clockify writes it, such as PT1H30M. */
function durationOf(length) {
  const seconds = Math.round(length / 1_000);
  const parts = [
    [Math.floor(seconds / 3_600), "H"],
    [Math.floor(seconds / 60) % 60, "M"],
    [seconds % 60, "S"],
  ];
  const text = parts.map(([n, unit]) => (n ? n + unit : "")).join("");
  return `PT${text || "0S"}`;
}

/** The largest distance of a time zone from UTC, and how far from now the control has an entry on each day. */
const ZONE_HOURS = 14;
const CONTROL_DAYS = 31;
const around = (at, count, step) =>
  Array.from({ length: 2 * count + 1 }, (_, n) => at + (n - count) * step);

/**
 * Where the made entries start. At the edge, the bug takes them or loses them. The control has them inside the period:
 * in its middle, on each day around now and at equal distances.
 */
function madeStarts({ start, end }) {
  const [from, to] = [Date.parse(start), Date.parse(end)];
  if (planted.made === "control") {
    const recent = addonNow() - 2 * HOUR;
    const step = (to - from) / (CONTROL_DAYS + 1);
    return [
      ...around(recent, CONTROL_DAYS, DAY).filter((at) => at > from && at < to),
      from + (to - from) / 2,
      ...Array.from({ length: CONTROL_DAYS }, (_, n) => from + (n + 1) * step),
    ];
  }
  if (planted.bug === "start") return [from];
  if (planted.bug === "end") return [to];
  return [from, to].flatMap((edge) => around(edge, ZONE_HOURS, HOUR));
}

/** The instants of a period for a test that the author can paste. */
function instantsOf({ start, end }) {
  const [from, to] = [Date.parse(start), Date.parse(end)];
  const recent = addonNow() - 2 * HOUR;
  const inside =
    recent >= from && recent < to ? recent : from + (to - from) / 2;
  return {
    start: wholeSecond(from),
    end: wholeSecond(to),
    inside: wholeSecond(inside),
  };
}

/** What the reader gives, and entries at the edge of the period or, as the control, inside it. */
async function* withMade(right, userIds, window) {
  for await (const entry of right) {
    if (!running(entry)) keepKind(entry);
    yield entry;
  }
  // A test that fails on the made entry ends its process before the exit above.
  if (record && !noted) {
    noted = true;
    const now = wholeSecond(addonNow());
    const madeFor = {
      ...instantsOf(window),
      now,
      path: asked,
      ...(asked && { timeZone: askedZone }),
    };
    write({ sites: {}, seen: [], madeFor });
  }
  const templates = kinds.size ? [...kinds.values()] : [plainEntry];
  let made = 0;
  for (const userId of await userIds())
    for (const start of madeStarts(window))
      for (const template of templates)
        yield {
          ...template,
          id: `3ade${String(++made).padStart(20, "0")}`,
          userId,
          timeInterval: {
            start: wholeSecond(start),
            end: wholeSecond(start + lengthOf(template)),
            duration: durationOf(lengthOf(template)),
          },
        };
}

/** Every item but the last one, as when a loop ends one page too early. */
async function* withoutLast(items) {
  let held;
  let holding = false;
  for await (const item of items) {
    if (holding) yield held;
    held = item;
    holding = true;
  }
  if (holding) applied = true;
}

/** The entries of one user as the raw list answers for the window's own bounds, which Clockify reads on a clock. */
async function* rawEntries(timeEntries, userId, window) {
  for (let page = 1; ; page++) {
    const entries = await timeEntries.listForUser({
      userId,
      start: window.start,
      end: window.end,
      page,
      "page-size": 200,
    });
    yield* entries;
    if (entries.length < 200) return;
  }
}

/**
 * A reader of the entries that start in a window, with the planted bug. `read(userIds, window, running)` is the
 * kit's own reader. `everyone()` lists the users of the workspace, when the reader has a client that can.
 */
async function* entries({
  read,
  raw,
  userIds,
  everyone,
  window,
  wantsRunning,
}) {
  if (planted.made) {
    yield* withMade(read(userIds, window, wantsRunning), userIds, window);
    return;
  }
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  // Clockify keeps a start in whole seconds, so at any other instant the bug has nothing to lose or to take.
  if (planted.bug === "start" || planted.bug === "end")
    edges[
      (planted.bug === "start" ? start : end) % 1_000
        ? "impossible"
        : "possible"
    ] = true;
  switch (planted.bug) {
    case "day":
    case "week":
      applied = true;
      yield* read(
        userIds,
        movedWindow(window, shift[planted.bug] * DAY),
        wantsRunning,
      );
      return;
    case "utc": {
      const right = [];
      for await (const entry of read(userIds, window, true))
        right.push(entry.id);
      // The kit's reader applies the options of the call, which the raw list does not know.
      const wanted = new Set();
      const wide = {
        ...window,
        start: moved(window.start, -DAY),
        end: moved(window.end, DAY),
      };
      for await (const entry of read(userIds, wide, true)) wanted.add(entry.id);
      const wrong = [];
      for (const userId of await userIds())
        for await (const entry of rawEntries(raw, userId, window))
          if (wanted.has(entry.id)) wrong.push(entry);
      if (
        wrong.length !== right.length ||
        wrong.some((entry) => !right.includes(entry.id))
      )
        applied = true;
      yield* wrong.filter((entry) => wantsRunning || !running(entry));
      return;
    }
    case "page":
      yield* withoutLast(read(userIds, window, wantsRunning));
      return;
    case "running":
      for await (const entry of read(userIds, window, true)) {
        if (running(entry)) applied = true;
        yield running(entry) ? stopped(entry) : entry;
      }
      return;
    case "end":
      // Clockify keeps a start in whole seconds, and a list can ignore a part of a second in its bounds.
      for await (const entry of read(
        userIds,
        { ...window, end: moved(window.end, 1_000) },
        wantsRunning,
      )) {
        if (starts(entry) === end) applied = true;
        yield entry;
      }
      return;
    case "start":
      for await (const entry of read(userIds, window, wantsRunning)) {
        if (starts(entry) === start) applied = true;
        else yield entry;
      }
      return;
    case "user": {
      const ids = await userIds();
      for (const id of ids) users.add(id);
      const label = ids.length > 1;
      // Each person's list is read once. More requests can use up the budget of a test with a fixed clock.
      const lists = new Map();
      const listOf = async (id) => {
        if (!lists.has(id)) {
          const list = [];
          for await (const entry of read(() => [id], window, wantsRunning))
            list.push(entry);
          lists.set(id, list);
        }
        return lists.get(id);
      };
      const theirsOf = async (id) => {
        for (const other of users)
          if (other !== id && (await listOf(other)).length)
            return listOf(other);
        return [];
      };
      for (const id of ids) {
        let theirs = await theirsOf(id);
        // An add-on that reads only the viewer's own entries never meets the other users of the test.
        if (!theirs.length && everyone) {
          for (const other of await everyone().catch(() => []))
            users.add(other);
          everyone = undefined;
          theirs = await theirsOf(id);
        }
        if (theirs.length) applied = true;
        // An empty list would show that entries are lost, not whose they are.
        for (const entry of theirs.length ? theirs : await listOf(id))
          yield label && theirs.length ? { ...entry, userId: id } : entry;
      }
      return;
    }
  }
}

const zoned = (real, zoneAt) => ({
  real,
  utc: (args) => args.with(zoneAt, "UTC"),
});

/** The text of a result. JSON leaves out what a Map holds. */
const written = (result) =>
  JSON.stringify(result instanceof Map ? [...result] : result);

/** A helper that turns days or instants into a period: `day`, `week` and `utc` change what it is asked. */
function period({ real, utc }, back) {
  return (...args) => {
    called = true;
    const right = real(...args);
    const wrong =
      planted.bug === "utc"
        ? real(...utc(args))
        : back(real, args, shift[planted.bug]);
    if (written(right) !== written(wrong)) applied = true;
    return wrong;
  };
}

const backs = {
  startOfDayIn: (real, [day, ...rest], days) =>
    real(movedDay(day, days), ...rest),
  localPeriod: (real, [day, options], days) => {
    // Move the period itself: a day before the asked one is often in the same week.
    const { from, through, ...right } = real(day, options);
    const on = (moving) =>
      real(movedDay(moving, days), { ...options, period: "day" });
    return {
      ...right,
      from: on(from).from,
      through: on(through).through,
      start: on(from).start,
      end: on(through).end,
    };
  },
  // The period before: a week before the first day of a month or of half a month is in that one.
  approvalPeriod: (real, args, days) =>
    real(movedDay(real(...args).from, days), ...args.slice(1)),
  dayIn: (real, args, days) => movedDay(real(...args), days),
  dayWindow: (real, [from, to = from, zone], days) =>
    real(movedDay(from, days), movedDay(to, days), zone),
  clockHourIn: (real, [day, ...rest], days) =>
    real(movedDay(day, days), ...rest),
};

/** A list without its last item. */
function cut(list) {
  if (list.length) applied = true;
  return list.slice(0, -1);
}
const cutMap = (map) => new Map(cut([...map]));
const cutPeople = (managers) => ({ ...managers, people: cut(managers.people) });

/** For the bug "page": what a helper gives, without the end of its list. */
const lost = {
  listAll: cut,
  projectNames: cutMap,
  userNames: cutMap,
  workedDays: cutMap,
  workShifts: cut,
  parseCsv: (read) =>
    read.ok ? { ...read, records: cut(read.records) } : read,
  planImport: (plan) => ({ ...plan, create: cut(plan.create) }),
  projectManagers: (managersOf) => (id) => cutPeople(managersOf(id)),
  teamManagers: (managersOf) => async (id) => cutPeople(await managersOf(id)),
};
const withoutEnd =
  (real, lose) =>
  (...args) => {
    called = true;
    const result = real(...args);
    return result instanceof Promise ? result.then(lose) : lose(result);
  };

const makers = {
  startOfDayIn: (real) => period(zoned(real, 1), backs.startOfDayIn),
  dayIn: (real) => period(zoned(real, 1), backs.dayIn),
  localPeriod: (real) =>
    period(
      { real, utc: ([day, options]) => [day, { ...options, timeZone: "UTC" }] },
      backs.localPeriod,
    ),
  approvalPeriod: (real) => period({ real }, backs.approvalPeriod),
  coveredApprovalPeriod: (real) => period({ real }, backs.approvalPeriod),
  dayWindow: (real) =>
    period({ real, utc: ([from, to]) => [from, to, "UTC"] }, backs.dayWindow),
  clockHourIn: (real) => period(zoned(real, 2), backs.clockHourIn),
  parseTime: (real) => period(zoned(real, 1)),
  localInstant: (real) => period(zoned(real, 1)),
  // The entries can be an iterable that is read only once.
  workedDays: (real) => (entries, zone) =>
    period(zoned(real, 1))([...entries], zone),
  viewerCalendar:
    (real) =>
    async (...args) => {
      called = true;
      const calendar = await real(...args);
      if (calendar.timeZone !== "UTC") applied = true;
      return { ...calendar, timeZone: "UTC" };
    },
  timeEntriesIn:
    (real) =>
    (clockify, window, options = {}) => {
      called = true;
      const named =
        options.userIds ??
        (options.userId !== undefined ? [options.userId] : undefined);
      const everyone = async () => {
        const ids = [];
        for (let page = 1; ; page++) {
          const list = await clockify.users.list({
            status: "ALL",
            "include-roles": false,
            page,
            "page-size": 200,
          });
          ids.push(...list.map(({ id }) => id));
          if (list.length < 200) return ids;
        }
      };
      let ids = named;
      const userIds = async () => (ids ??= await everyone());
      return entries({
        read: async function* (from, span, withRunning) {
          yield* real(clockify, span, {
            ...options,
            userId: undefined,
            userIds: await from(),
            running: withRunning,
          });
        },
        raw: clockify.timeEntries,
        userIds,
        everyone,
        window,
        wantsRunning: options.running === true,
      });
    },
  entriesStartingIn:
    (real) =>
    (reader, userId, window, ...rest) => {
      called = true;
      return entries({
        read: async function* (from, span) {
          for (const id of await from()) yield* real(reader, id, span, ...rest);
        },
        raw: reader,
        userIds: async () => [userId],
        window,
        wantsRunning: true,
      });
    },
  entriesInPeriod:
    (real) =>
    (reader, { users, period, ...request }, ...rest) => {
      called = true;
      return entries({
        read: async function* (from, span) {
          yield* real(
            reader,
            { ...request, users: await from(), period: span },
            ...rest,
          );
        },
        raw: reader,
        userIds: async () => users,
        window: period,
        wantsRunning: true,
      });
    },
  iterAll:
    (real) =>
    (...args) => {
      called = true;
      return withoutLast(real(...args));
    },
  forEachRecord: (real) => (records, work) => {
    called = true;
    return real(withoutLast(records), work);
  },
  iterPages: (real) =>
    async function* (...args) {
      called = true;
      let held;
      for await (const page of real(...args)) {
        if (held) yield held;
        held = page;
      }
      if (!held) return;
      if (held.items.length) applied = true;
      yield { ...held, items: held.items.slice(0, -1) };
    },
  zero:
    (real) =>
    (...args) => {
      called = true;
      if (real(...args) !== 0) applied = true;
      return 0;
    },
};

const makerOf = {
  entryHours: "zero",
  entryMilliseconds: "zero",
  billableAmount: "zero",
};

/** The kit's helper, or the helper with this copy's bug. */
export function helper(name, real) {
  if (planted.helper !== name) return real;
  if (planted.bug === "page" && lost[name]) return withoutEnd(real, lost[name]);
  return makers[makerOf[name] ?? name](real);
}
