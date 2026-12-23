import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import type { AddonInstance } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import {
  outsideReceiver,
  refusalLog,
} from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { PERIODS, type Period } from "../src/lib/periods.js";
import {
  MANAGER as MINA,
  MANAGER2 as MILO,
  OUTSIDER as LEE,
  PAYROLL as PAT,
  WORKER as WES,
  WORKER2 as WREN,
  stored,
  timeIn,
} from "./lab.js";

/*
 * Tests of what the README promises. Every expected number is added up by hand from the time below. Clockify's clock
 * stands on Wednesday 2026-12-16 10:00 UTC, and the owner who installs the add-on, like everybody else, lives in
 * Kolkata (UTC+5:30), so a week in anybody's own zone gives other numbers.
 */
const NOW = "2026-12-16T10:00:00Z";
const ZONE = "Asia/Kolkata";
/** Monday 30 November to Sunday 6 December: the month ends inside it. */
const WEEK = "2026-11-30";
const NEXT = "2026-12-07";
/** The week of 6 July is more than five months back, inside the half year that the hourly check covers. */
const JULY = "2026-07-06";
const HOUR = 3_600_000;
const WORKSPACE = "0000000000000000000000aa";
const SITE = "0000000000000000000000f1";
const OFFICE = "0000000000000000000000f2";

type Entry = {
  id: string;
  userId: string;
  projectId: string | null;
  billable: boolean;
  description: string;
  timeInterval: { start: string; end: string | null; duration: string | null };
};

function time(
  id: string,
  userId: string,
  projectId: string | null,
  start: string,
  end: string | null,
  billable = true,
): Entry {
  const minutes = end && (Date.parse(end) - Date.parse(start)) / 60_000;
  return {
    id: id.padStart(24, "0"),
    userId,
    projectId,
    billable,
    description: "Work " + id,
    timeInterval: {
      start,
      end,
      duration: minutes === null ? null : `PT${minutes}M`,
    },
  };
}

const MONDAY = "a2".padStart(24, "0");
const WEDNESDAY = "a4".padStart(24, "0");
const SUNDAY = "a5".padStart(24, "0");
const TUESDAY = "b1".padStart(24, "0");

/**
 * Wes in WEEK: 1 + 4 + 3.25 + 3 = 11.25 h = 40,500 s. Wren in WEEK: 7.5 h = 27,000 s and a timer that still runs.
 * Together 18.75 h. Wren in NEXT: 2 h. Nobody else has time in either week.
 */
const TIME: readonly Entry[] = [
  // The last quarter of an hour of Sunday 29 November: the week before, although it runs into Monday.
  time("a1", WES, SITE, "2026-11-29T23:45:00Z", "2026-11-30T03:00:00Z"),
  time("a2", WES, SITE, "2026-11-30T00:00:00Z", "2026-11-30T01:00:00Z"),
  // Across midnight and the end of the month.
  time("a3", WES, SITE, "2026-11-30T22:00:00Z", "2026-12-01T02:00:00Z"),
  time("a4", WES, OFFICE, "2026-12-02T09:00:00Z", "2026-12-02T12:15:00Z"),
  // Across the end of the week. It starts on Sunday, so all three hours belong to WEEK.
  time("a5", WES, OFFICE, "2026-12-06T22:30:00Z", "2026-12-07T01:30:00Z"),
  // Without a project and not billable: paid all the same.
  time("b1", WREN, null, "2026-12-01T08:00:00Z", "2026-12-01T15:30:00Z", false),
  // The twin knows the answer to Stop only for a timer without a project that is not billable.
  time("b2", WREN, null, "2026-12-04T10:00:00Z", null, false),
  time("b3", WREN, OFFICE, "2026-12-07T00:00:00Z", "2026-12-07T02:00:00Z"),
];
const WES_LINE = { userId: WES, name: "Wes Worker", seconds: 40_500 };
const WREN_LINE = { userId: WREN, name: "Wren Worker", seconds: 27_000 };

function person(id: string, name: string, membershipStatus = "ACTIVE") {
  return {
    id,
    name,
    email: name.split(" ")[0]!.toLowerCase() + "@example.com",
    status: "ACTIVE",
    roles: [],
    memberships: [
      {
        userId: id,
        targetId: WORKSPACE,
        membershipType: "WORKSPACE",
        membershipStatus,
      },
    ],
    settings: { timeZone: ZONE, weekStart: "SUNDAY" },
  };
}

interface Batch {
  batchId: string;
  workspaceId: string;
  period: { start: string; end: string };
  approvedBy: string;
  confirmedBy: string;
  lines: { userId: string; name: string; seconds: number }[];
}

/**
 * A payroll system that behaves as `answer` says for each POST, and answers GET <address>/<batch ID> truthfully. A second
 * system answers at `second`: it keeps what it gets and never heard of the batches of the first one.
 */
async function payrollSystem(t: TestContext) {
  const posts: { key: unknown; body: Batch }[] = [];
  const kept = new Set<string>();
  const second: string[] = [];
  const receiver = await outsideReceiver(addon.definition.outside);
  t.after(() => receiver.close());
  const system = {
    address: receiver.origin + "/batches",
    second: receiver.origin + "/second/batches",
    variables: receiver.variables,
    posts,
    kept,
    /** Each request that reached the second system. */
    atSecond: second,
    /** What the next POSTs get: keep the batch or not, and the status. */
    answers: [] as { keep: boolean; status: number }[],
    /** The status of a lookup while the lookup itself is broken. */
    lookup: undefined as number | undefined,
  };
  receiver.answer = ({ method, path, headers, body: text }) => {
    if (path.startsWith("/second/")) {
      second.push(method);
      return method === "GET" ? 404 : 201;
    }
    if (method === "GET")
      return system.lookup ?? (kept.has(path.split("/").at(-1)!) ? 200 : 404);
    const body = JSON.parse(text) as Batch;
    const { keep, status } = system.answers.shift() ?? {
      keep: true,
      status: 201,
    };
    posts.push({ key: headers.get("idempotency-key"), body });
    if (keep) kept.add(body.batchId);
    return status === 302
      ? new Response(null, { status, headers: { location: "/elsewhere" } })
      : status;
  };
  return system;
}

const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#39;", "'")
    .replace(/\s+/g, " ")
    .trim();

/** The add-on installed in a workspace with the time above, Mina and Milo as managers and Pat as payroll officer. */
async function open(t: TestContext, entries: readonly Entry[] = TIME) {
  const payroll = await payrollSystem(t);
  const manifest = validateClockifyManifest(expected);
  assert.ok(manifest.ok);
  /** While true, the add-on's host is down for webhooks, and Clockify never sends them again. */
  let deaf = false;
  /** The part of Clockify that refuses the add-on with HTTP 403, and how often it did. */
  const broken = { path: undefined as string | undefined, hits: 0 };
  /** The next answer of Clockify that the add-on gets late: what it asked for, and what happens until it arrives. */
  let slow: { path: string; wait: () => Promise<void> } | undefined;
  const clock = emulateAddon({
    manifest: manifest.value,
    role: "owner",
    workspaceId: WORKSPACE,
    now: NOW,
    timeZone: ZONE,
    rateLimit: false,
    webhookRetryMs: [],
    seed: {
      users: [
        person(MINA, "Mina Manager"),
        person(MILO, "Milo Manager"),
        person(PAT, "Pat Payroll"),
        person(LEE, "Lee Leaver", "INACTIVE"),
        person(WES, "Wes Worker"),
        person(WREN, "Wren Worker"),
      ],
      projects: [
        { id: SITE, name: "Site" },
        { id: OFFICE, name: "Office" },
      ],
      entries: structuredClone([...entries]),
    },
    handler: (request) =>
      deaf && request.url.includes("/webhooks/")
        ? new Response(null, { status: 503 })
        : app.fetchHandler(request),
  });
  t.after(() => clock.close());
  // Every request of the add-on to the twin passes here: one that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  const db = createSqliteDatabase(":memory:");
  const app: AddonInstance = await addon.instantiate({
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (slow && url.includes(slow.path)) {
        const { wait } = slow;
        slow = undefined;
        const answer = await clock.fetch(input, init);
        await wait();
        return answer;
      }
      if (!broken.path || !url.includes(broken.path))
        return clock.fetch(input, init);
      broken.hits++;
      return new Response(null, { status: 403 });
    },
    db,
    codec: tokenCodec(Buffer.alloc(32, 7).toString("base64")),
    variables: payroll.variables,
    now: () => clock.now(),
    onError: () => undefined,
  });
  t.after(async () => {
    await app.shutdown();
    db.close();
  });
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const { idle, period } = stored(
    db,
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => app,
  );

  async function act(
    user: string,
    step: string,
    body: Record<string, unknown> = {},
  ) {
    const response = await clock.sendFromComponent("/actions/" + step, {
      method: "POST",
      body,
      ...(user !== clock.userId && { user, role: "member" as const }),
    });
    await idle();
    return { status: response.status, text: await response.text() };
  }
  async function page(user = WREN) {
    const response = await clock.sendComponent("/components/payroll", {
      user,
      role: user === clock.userId ? "owner" : "member",
    });
    assert.equal(response.status, 200);
    return await response.text();
  }
  /** The week's row on the page: its hours and its status. */
  async function week(start = WEEK) {
    const row = (await page())
      .split("<tr>")
      .find((part) => part.includes(`<th scope="row">${start}</th>`));
    if (!row) return undefined;
    const [hours, status] = [...row.matchAll(/<td>(.*?)<\/td>/gs)].map(
      ([, cell]) => words(cell!),
    );
    return { hours, status: status! };
  }
  /** The version of the week that the page's form for this step carries, as a person's click sends it. */
  async function version(user: string, step: string, start = WEEK) {
    const form = (await page(user))
      .split("<form ")
      .find(
        (part) =>
          part.includes(`action="/actions/${step}"`) &&
          part.includes(`value="${start}"`),
      );
    return form && /name="digest"[^>]*value="([^"]+)"/.exec(form)?.[1];
  }
  const ok = async (answer: Promise<{ status: number; text: string }>) => {
    const { status, text } = await answer;
    assert.equal(status, 200, text);
  };
  const prepare = (start = WEEK, user = MINA) =>
    ok(act(user, "prepare", { period: start }));
  const approve = async (start = WEEK, user = MINA) =>
    ok(
      act(user, "approve", {
        period: start,
        digest: await version(user, "approve", start),
      }),
    );
  const confirm = async (start = WEEK, user = PAT) =>
    ok(
      act(user, "confirm", {
        period: start,
        digest: await version(user, "confirm", start),
      }),
    );
  /** Call Clockify as the person whose time it is. Clockify sends the webhook before it answers. */
  async function call(
    user: string,
    method: "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: Record<string, unknown>,
  ) {
    const caller = clock.asUser(user, { settings: clock.settings });
    const response = await caller.fetch(
      `${clock.backendUrl}/workspaces/${clock.workspaceId}${path}`,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      },
    );
    assert.ok(response.ok, `${response.status} ${await response.text()}`);
    await idle();
  }
  return {
    clock,
    payroll,
    broken,
    act,
    page,
    week,
    version,
    prepare,
    approve,
    confirm,
    change: (
      user: string,
      method: "PUT" | "DELETE",
      entryId: string,
      body?: Record<string, unknown>,
    ) => call(user, method, "/time-entries/" + entryId, body),
    /** Press Stop on the person's running timer. */
    stop: (user: string, end: string) =>
      call(user, "PATCH", `/user/${user}/time-entries`, { end }),
    /** Change the stored week, for a size that would take the twin minutes to reach. */
    async rewrite(edit: (week: Period) => Period, start = WEEK) {
      await db.run(
        sql(
          "UPDATE clockify_addon_data SET value_json = ? WHERE collection = ? AND item_key = ?",
          [JSON.stringify(edit((await period(start))!)), PERIODS, start],
        ),
      );
    },
    settings: (body: Record<string, unknown> = {}) =>
      act(clock.userId, "save", {
        [`manager-${MINA}`]: true,
        [`manager-${MILO}`]: true,
        [`payroll-${PAT}`]: true,
        destination: payroll.address,
        ...body,
      }),
    /** Lose every webhook of the changes that `work` makes, and return them. */
    async lost(work: () => Promise<unknown>): Promise<Delivery[]> {
      const before = clock.events.length;
      deaf = true;
      await work();
      deaf = false;
      return clock.events.slice(before).map(({ eventType, requestBody }) => ({
        event: eventType,
        payload: JSON.parse(requestBody) as Record<string, unknown>,
      }));
    },
    /** Deliver a webhook. */
    async deliver({ event, payload }: Delivery) {
      const { status } = await clock.sendWebhook(event, payload);
      assert.ok(status < 300, `${event}: ${status}`);
      await idle();
      return status;
    },
    /** Run `meanwhile` between Clockify's next answer to a request for `path` and the moment the add-on gets it. */
    during(path: string, meanwhile: () => Promise<unknown>) {
      slow = {
        path,
        wait: async () => {
          await meanwhile();
        },
      };
    },
    /** Split an entry as the button on Clockify's page does. The caller delivers the events. */
    split(entryId: string, at: string) {
      const entries = timeIn(clock).entries() as unknown as Entry[];
      const first = entries.find(({ id }) => id === entryId)!;
      const { start, end } = first.timeInterval;
      const second = time("99", first.userId, first.projectId, at, end);
      entries.push(Object.assign(second, { billable: first.billable }));
      first.timeInterval = time("0", "", null, start, at).timeInterval;
      return [first, second].map((entry) => ({
        ...structuredClone(entry),
        workspaceId: WORKSPACE,
        isLocked: false,
        hourlyRate: null,
        costRate: null,
        customFieldValues: [],
      }));
    },
    /** How often the page's history names this step for a week. */
    async steps(event: string, start = WEEK) {
      return (await page()).split(`: week ${start}, ${event} by `).length - 1;
    },
    async hours(count: number) {
      for (let hour = 0; hour < count; hour++) {
        await clock.advance(HOUR);
        for (const run of await app.runSchedules({ now: clock.now() }))
          if (run.status === "started") await run.completion;
        await idle();
      }
    },
  };
}
type Office = Awaited<ReturnType<typeof open>>;
type Delivery = { event: string; payload: Record<string, unknown> };

/** Every order of the items. */
function orders<T>(items: readonly T[]): T[][] {
  if (items.length < 2) return [[...items]];
  return items.flatMap((item, index) =>
    orders(items.filter((_, other) => other !== index)).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

/** Prepare and approve weeks. */
async function approved(office: Office, ...weeks: string[]) {
  for (const start of weeks) {
    await office.prepare(start);
    await office.approve(start);
  }
}

/** Wes's Wednesday entry with another end: 09:00 to `end`, 3.25 hours before. */
const wednesday = (office: Office, end: string) =>
  office.change(WES, "PUT", WEDNESDAY, {
    start: "2026-12-02T09:00:00Z",
    end: `2026-12-02T${end}:00Z`,
    projectId: OFFICE,
    billable: true,
  });

test("a week pays each person, also one who was deactivated, all time that starts from Monday to Sunday UTC, and nothing for a running timer", async (t) => {
  // Lee worked four hours on Monday and was deactivated after that: 18.75 + 4 = 22.75 h.
  const office = await open(t, [
    ...TIME,
    time("d1", LEE, SITE, "2026-11-30T08:00:00Z", "2026-11-30T12:00:00Z"),
  ]);
  await office.settings();
  for (const start of [WEEK, NEXT]) await office.prepare(start);
  assert.equal((await office.week())?.hours, "22.75");
  assert.equal((await office.week(NEXT))?.hours, "2.00");
  for (const start of [WEEK, NEXT]) {
    await office.approve(start);
    await office.confirm(start);
  }
  const [first, second] = office.payroll.posts;
  assert.equal(office.payroll.posts.length, 2);
  assert.equal(first!.key, first!.body.batchId);
  assert.notEqual(first!.body.batchId, second!.body.batchId);
  assert.equal(first!.body.workspaceId, WORKSPACE);
  assert.deepEqual(first!.body.period, { start: WEEK, end: "2026-12-06" });
  assert.equal(first!.body.approvedBy, MINA);
  assert.equal(first!.body.confirmedBy, PAT);
  assert.deepEqual(first!.body.lines, [
    { userId: LEE, name: "Lee Leaver", seconds: 14_400 },
    WES_LINE,
    WREN_LINE,
  ]);
  assert.deepEqual(second!.body.lines, [{ ...WREN_LINE, seconds: 7200 }]);
});

test("a manager and a payroll officer see each person's hours on the page before they approve or confirm them", async (t) => {
  const office = await open(t);
  await office.settings();
  await office.prepare();
  const lines = async (user: string) => {
    const text = words(await office.page(user));
    return [/Wes Worker\D*11\.25\b/, /Wren Worker\D*7\.50\b/].map((line) =>
      line.test(text),
    );
  };
  assert.deepEqual(await lines(MINA), [true, true]);
  await office.approve();
  assert.deepEqual(await lines(PAT), [true, true]);
  // Everybody sees the week and its total, but not what a colleague worked.
  assert.equal((await office.week())?.hours, "18.75");
  assert.deepEqual(await lines(WREN), [false, false]);
});

test("each person's hours add up to the hours of the week", async (t) => {
  // Three people with 20 minutes each, one of them 10 s more: 1.00 hours, although a third of an hour alone is 0.33.
  const office = await open(
    t,
    [MILO, WES, WREN].map((user, index) =>
      time(
        "f" + index,
        user,
        SITE,
        "2026-12-01T08:00:00Z",
        user === WREN ? "2026-12-01T08:20:10Z" : "2026-12-01T08:20:00Z",
      ),
    ),
  );
  await office.settings();
  await office.prepare();
  assert.equal((await office.week())?.hours, "1.00");
  const lines = [
    ...(await office.page(MINA)).matchAll(
      /<th scope="row">\w+ (?:Manager|Worker)<\/th><td>0\.(\d\d)<\/td>/g,
    ),
  ].map(([, hundredths]) => Number(hundredths));
  assert.deepEqual(lines.sort(), [33, 33, 34]);
  await office.approve();
  await office.confirm();
  assert.deepEqual(
    office.payroll.posts[0]?.body.lines.map(({ seconds }) => seconds),
    [1200, 1200, 1210],
  );
});

test("hundredths that are left over go one each to the lines that lost most", async (t) => {
  // 2 min is 3.33 hundredths of an hour and 1 min is 1.67. Rounded down that is 3 + 3 + 1 + 1 = 8, but the week has
  // 6 min, which is 10. The two that are left go to Wes and Wren, who lost 0.67 each and not 0.33.
  const office = await open(
    t,
    (
      [
        [MINA, 2],
        [MILO, 2],
        [WES, 1],
        [WREN, 1],
      ] as const
    ).map(([user, minutes], index) =>
      time(
        "f" + index,
        user,
        SITE,
        "2026-12-01T08:00:00Z",
        `2026-12-01T08:0${minutes}:00Z`,
      ),
    ),
  );
  await office.settings();
  await office.prepare();
  assert.equal((await office.week())?.hours, "0.10");
  const lines = [
    ...(await office.page(MINA)).matchAll(
      /<th scope="row">(\w+) (?:Manager|Worker)<\/th><td>([\d.]+)<\/td>/g,
    ),
  ].map(([, name, hours]) => [name, hours]);
  assert.deepEqual(Object.fromEntries(lines), {
    Mina: "0.03",
    Milo: "0.03",
    Wes: "0.02",
    Wren: "0.02",
  });
});

test("the page shows every person and every step of a week with more than a thousand of each", async (t) => {
  const office = await open(t);
  await office.settings();
  await office.prepare();
  // A thousand more people with an hour each: 1,002 people and 18.75 + 1,000 = 1,018.75 h.
  const crowd = Array.from({ length: 1000 }, (_, index) => ({
    userId: "e" + String(index).padStart(23, "0"),
    name: `Person ${index}.`,
    seconds: 3600,
    digest: "",
  }));
  await office.rewrite((week) => ({
    ...week,
    lines: [...week.lines, ...crowd],
  }));
  const people = async (user: string) =>
    [
      ...(await office.page(user)).matchAll(
        /<th scope="row">([^<]*)<\/th><td>(1\.00|11\.25|7\.50)<\/td>/g,
      ),
    ].map(([, name]) => name!);
  const expected = [
    "Wes Worker",
    "Wren Worker",
    ...crowd.map(({ name }) => name),
  ];
  assert.deepEqual((await people(MINA)).sort(), expected.sort());
  assert.deepEqual(await people(WREN), []);
  assert.equal((await office.week())?.hours, "1018.75");
  // 1,001 steps, a second apart: each is listed once, the newest first.
  const first = Date.parse(NOW);
  await office.rewrite((week) => ({
    ...week,
    history: Array.from({ length: 1001 }, (_, index) => ({
      event: "prepare",
      by: MINA,
      at: first + index * 1000,
    })),
  }));
  assert.deepEqual(
    [
      ...(await office.page()).matchAll(
        /<li[^>]*>([\d-]+ [\d:]+ UTC): week \S+ prepare by /g,
      ),
    ].map(([, at]) => Date.parse(at!)),
    Array.from({ length: 1001 }, (_, index) => first + (1000 - index) * 1000),
  );
});

test("an edited, a deleted and a stopped entry each reopen an approved week, and only the new time is paid", async (t) => {
  const office = await open(t);
  await office.settings();
  const old = async () => {
    await office.prepare();
    const digest = await office.version(MINA, "approve");
    await office.approve();
    return digest;
  };
  const reopened = async (digest: string | undefined) => {
    assert.ok(digest);
    assert.doesNotMatch((await office.week())!.status, /^Approved/);
    const stale = { period: WEEK, digest };
    assert.notEqual((await office.act(PAT, "confirm", stale)).status, 200);
    assert.notEqual((await office.act(MINA, "approve", stale)).status, 200);
  };
  let digest = await old();
  await wednesday(office, "14:15"); // Two hours more: 20.75 h.
  await reopened(digest);
  digest = await old();
  assert.equal((await office.week())?.hours, "20.75");
  await office.change(WREN, "DELETE", TUESDAY); // 7.5 hours less: 13.25 h.
  await reopened(digest);
  digest = await old();
  assert.equal((await office.week())?.hours, "13.25");
  // Wren stops the timer that runs since Friday 10:00 at 11:30: 14.75 h.
  await office.stop(WREN, "2026-12-04T11:30:00Z");
  await reopened(digest);
  assert.equal(office.payroll.posts.length, 0);
  await old();
  await office.confirm();
  assert.deepEqual(
    office.payroll.posts.map(({ body }) => body.lines),
    [
      [
        { ...WES_LINE, seconds: 47_700 },
        { ...WREN_LINE, seconds: 5400 },
      ],
    ],
  );
});

/** The events of a change on Clockify's page that the manifest asks for, in every order in which they can arrive. */
const arrivals = (...events: string[]) =>
  orders(
    events.filter((event) =>
      expected.webhooks.some((hook) => hook.event === event),
    ),
  );
const SPLIT = arrivals(
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_SPLIT",
  "NEW_TIME_ENTRY",
);

for (const [name, entries, entryId] of [
  // Wes's three hours from Sunday 22:30: 1.5 h stay in WEEK, 1.5 h now start on Monday.
  ["an entry", TIME, SUNDAY],
  // Wren's timer from Sunday 22:30: 1.5 h stay in WEEK, and a timer that counts 0 h runs on from Monday.
  [
    "a running timer",
    [
      ...TIME.filter(({ id }) => id !== SUNDAY),
      time("a5", WREN, OFFICE, "2026-12-06T22:30:00Z", null),
    ],
    SUNDAY,
  ],
] as const)
  test(`${name} that is split at the end of the week reopens both weeks at once, one time each, in every order of the events`, async (t) => {
    const running = name === "a running timer";
    for (const events of SPLIT) {
      const office = await open(t, entries);
      await office.settings();
      await approved(office, WEEK, NEXT);
      const [first, second] = office.split(entryId, "2026-12-07T00:00:00Z");
      const deliveries = events.map((event) => ({
        event,
        payload: event === "NEW_TIME_ENTRY" ? second! : first!,
      }));
      for (const delivery of deliveries)
        assert.equal(await office.deliver(delivery), 204);
      for (const start of [WEEK, NEXT]) {
        assert.match((await office.week(start))!.status, /^The time changed/);
        assert.equal(await office.steps("changed", start), 1);
      }
      await approved(office, WEEK, NEXT);
      assert.equal((await office.week())?.hours, "17.25");
      assert.equal((await office.week(NEXT))?.hours, running ? "2.00" : "3.50");
      // The same events again describe time that is approved now.
      for (const delivery of deliveries) await office.deliver(delivery);
      if (events === SPLIT.at(-1)) await office.hours(1);
      for (const start of [WEEK, NEXT])
        assert.match((await office.week(start))!.status, /^Approved/);
    }
  });

test("an entry that is back after an undo reopens the week that was approved without it, one time", async (t) => {
  for (const events of arrivals("TIME_ENTRY_RESTORED", "NEW_TIME_ENTRY")) {
    const office = await open(t);
    await office.settings();
    await office.prepare();
    const [deleted] = await office.lost(() =>
      office.change(WREN, "DELETE", TUESDAY),
    );
    await office.deliver(deleted!);
    await approved(office, WEEK);
    assert.equal((await office.week())?.hours, "11.25");
    await office.lost(() =>
      office.clock.act("timeEntries.restore", { timeEntryId: TUESDAY }),
    );
    // The events name the entry by its old ID.
    const deliveries = events.map((event) => ({
      event,
      payload: deleted!.payload,
    }));
    for (const delivery of deliveries)
      assert.equal(await office.deliver(delivery), 204);
    assert.match((await office.week())!.status, /^The time changed/);
    assert.equal(await office.steps("changed"), 2);
    await approved(office, WEEK);
    assert.equal((await office.week())?.hours, "18.75");
    // The webhook of the deletion arrives once more, after the undo.
    for (const delivery of [...deliveries, deleted!])
      await office.deliver(delivery);
    assert.match((await office.week())!.status, /^Approved/);
  }
});

test("the add-on asks Clockify only for the events that it needs", () => {
  assert.deepEqual(expected.webhooks.map(({ event }) => event).sort(), [
    "NEW_TIME_ENTRY",
    "TIMER_STOPPED",
    "TIME_ENTRY_DELETED",
    "TIME_ENTRY_UPDATED",
  ]);
});

test("an entry that is edited and then moved reopens both weeks, also when the second webhook arrives during the first", async (t) => {
  const office = await open(t);
  await office.settings();
  await approved(office, WEEK, NEXT);
  const [edited, moved] = await office.lost(async () => {
    await wednesday(office, "13:15");
    await office.change(WES, "PUT", WEDNESDAY, {
      start: "2026-12-09T09:00:00Z",
      end: "2026-12-09T13:15:00Z",
      projectId: OFFICE,
      billable: true,
    });
  });
  let second: number | undefined;
  office.during(`/user/${WES}/time-entries`, async () => {
    second = await office.deliver(moved!);
  });
  assert.equal(await office.deliver(edited!), 204);
  assert.equal(second, 202);
  for (const start of [WEEK, NEXT])
    assert.match((await office.week(start))!.status, /^The time changed/);
  // 18.75 - 3.25 = 15.5 h and 2 + 4.25 = 6.25 h.
  await approved(office, WEEK, NEXT);
  assert.equal((await office.week())?.hours, "15.50");
  assert.equal((await office.week(NEXT))?.hours, "6.25");
});

test("a late webhook of an entry that Clockify does not have is no failure", async (t) => {
  const office = await open(t);
  await office.settings();
  const [edited] = await office.lost(() => wednesday(office, "13:15"));
  const gone = { ...edited!.payload, id: "9".repeat(24) };
  await approved(office, WEEK);
  assert.equal(
    await office.deliver({ event: "TIME_ENTRY_UPDATED", payload: gone }),
    204,
  );
  assert.match((await office.week())!.status, /^Approved/);
});

test("a check that read the time before the week was prepared and approved again leaves the new approval alone", async (t) => {
  // Wes works an hour more and Wren's Tuesday is deleted: 18.75 + 1 - 7.5 = 12.25 h.
  const late = await open(t);
  await late.settings();
  await approved(late, WEEK);
  const [longer, deleted] = await late.lost(async () => {
    await wednesday(late, "13:15");
    await late.change(WREN, "DELETE", TUESDAY);
  });
  late.during(`/user/${WREN}/time-entries`, async () => {
    await late.deliver(longer!);
    assert.match((await late.week())!.status, /^The time changed/);
    await approved(late, WEEK);
    assert.equal((await late.week())?.hours, "12.25");
  });
  assert.equal(await late.deliver(deleted!), 204);
  assert.match((await late.week())!.status, /^Approved/);
  // The hourly check has Wes's old time and waits for Wren's, while Wes's change is delivered and approved.
  const hourly = await open(t);
  await hourly.settings();
  await approved(hourly, WEEK);
  hourly.during(`/user/${WREN}/time-entries`, async () => {
    await wednesday(hourly, "13:15");
    await approved(hourly, WEEK);
    assert.equal((await hourly.week())?.hours, "19.75");
  });
  await hourly.hours(1);
  assert.match((await hourly.week())!.status, /^Approved/);
});

test("a change back to an earlier value reopens an approved week each time", async (t) => {
  const office = await open(t);
  await office.settings();
  // The third change sends the same webhook payload as the first one.
  for (const [end, before] of [
    ["13:15", "18.75"],
    ["12:15", "19.75"],
    ["13:15", "18.75"],
  ] as const) {
    await office.prepare();
    await office.approve();
    const { hours, status } = (await office.week())!;
    assert.equal(hours, before);
    assert.match(status, /^Approved by /);
    await wednesday(office, end);
    assert.doesNotMatch((await office.week())!.status, /^Approved/, end);
  }
  await office.prepare();
  assert.equal((await office.week())?.hours, "19.75");
});

test("a repeated webhook and two webhooks in the wrong order leave an approval of unchanged time alone", async (t) => {
  const office = await open(t);
  await office.settings();
  await office.prepare();
  await office.approve();
  const approved = (await office.week())!;
  assert.match(approved.status, /^Approved by /);
  // Wes adds an hour by mistake and takes it back. Both webhooks arrive late, the second one first and then again.
  await office.lost(async () => {
    await wednesday(office, "13:15");
    await wednesday(office, "12:15");
  });
  const [mistake, correction] = office.clock.events.map(
    ({ id, requestBody }) => ({
      id,
      payload: JSON.parse(requestBody) as unknown,
    }),
  );
  assert.equal(office.clock.events.length, 2);
  for (const event of [correction!, correction!, mistake!, mistake!]) {
    const answer = await office.clock.sendWebhook(
      "TIME_ENTRY_UPDATED",
      event.payload,
      { idempotencyKey: event.id },
    );
    assert.ok(answer.ok, String(answer.status));
  }
  assert.deepEqual(await office.week(), approved);
  await office.confirm();
  assert.deepEqual(office.payroll.posts[0]?.body.lines, [WES_LINE, WREN_LINE]);
});

test("a change whose webhook was lost never reaches payroll: the export checks the time once more", async (t) => {
  const office = await open(t);
  await office.settings();
  await office.prepare();
  await office.approve();
  await office.lost(() => wednesday(office, "13:15"));
  await office.confirm();
  assert.equal(office.payroll.posts.length, 0);
  assert.doesNotMatch((await office.week())!.status, /^(Approved|Confirmed)/);
  await office.prepare();
  assert.equal((await office.week())?.hours, "19.75");
});

test("the hourly check finds lost changes in weeks of the last half year, and an entry moved to another week reopens both", async (t) => {
  // 240 entries of a minute on 8 July: four hours, on more than one page of the list that the add-on reads.
  const start = Date.parse("2026-07-08T09:00:00Z");
  const many = Array.from({ length: 240 }, (_, index) =>
    time(
      "c" + String(index).padStart(3, "0"),
      WREN,
      index === 239 ? null : index % 2 ? SITE : OFFICE,
      new Date(start + index * 60_000).toISOString(),
      new Date(start + (index + 1) * 60_000).toISOString(),
    ),
  );
  const office = await open(t, [...TIME, ...many]);
  await office.settings();
  for (const each of [JULY, WEEK, NEXT]) {
    await office.prepare(each);
    await office.approve(each);
  }
  assert.equal((await office.week(JULY))?.hours, "4.00");
  await office.lost(async () => {
    await office.change(WREN, "DELETE", many[239]!.id);
    await office.change(WES, "PUT", WEDNESDAY, {
      start: "2026-12-09T09:00:00Z",
      end: "2026-12-09T12:15:00Z",
      projectId: OFFICE,
      billable: true,
    });
  });
  for (const each of [JULY, WEEK, NEXT])
    assert.match((await office.week(each))!.status, /^Approved/);
  await office.hours(1);
  for (const each of [JULY, WEEK, NEXT])
    assert.doesNotMatch((await office.week(each))!.status, /^Approved/);
  for (const each of [JULY, WEEK, NEXT]) await office.prepare(each);
  assert.equal((await office.week(JULY))?.hours, "3.98");
  assert.equal((await office.week())?.hours, "15.50");
  assert.equal((await office.week(NEXT))?.hours, "5.25");
});

test("time changed after the export is flagged for a correction in payroll and is never sent again", async (t) => {
  const office = await open(t);
  await office.settings();
  await office.prepare();
  await office.approve();
  await office.confirm();
  assert.match((await office.week())!.status, /^Exported/);
  await office.change(WREN, "DELETE", TUESDAY);
  await office.hours(2);
  assert.match((await office.week())!.status, /changed after.*correct/i);
  for (const [user, step] of [
    [MINA, "prepare"],
    [PAT, "retry"],
  ] as const)
    assert.notEqual(
      (await office.act(user, step, { period: WEEK })).status,
      200,
      step,
    );
  assert.equal(office.payroll.posts.length, 1);
});

test("after the export each change of time is one step, however often and late its webhook arrives", async (t) => {
  const office = await open(t);
  await office.settings();
  await approved(office, WEEK);
  await office.confirm();
  const steps = () => office.steps("changed-after-export");
  const [longer, deleted] = await office.lost(async () => {
    await wednesday(office, "13:15");
    await office.change(WREN, "DELETE", TUESDAY);
  });
  await office.deliver(longer!);
  await office.deliver(deleted!);
  assert.equal(await steps(), 2);
  for (const again of [longer!, deleted!, longer!]) await office.deliver(again);
  await office.hours(1);
  assert.equal(await steps(), 2);
  // Back to the time that was exported is a change too: payroll may have corrected the week already.
  await wednesday(office, "12:15");
  assert.equal(await steps(), 3);
  // One webhook is still being answered with the time before the next change, whose own webhook is quicker.
  const [shorter] = await office.lost(() => wednesday(office, "11:15"));
  office.during(`/user/${WES}/time-entries`, () =>
    office.change(WES, "PUT", MONDAY, {
      start: "2026-11-30T00:00:00Z",
      end: "2026-11-30T01:30:00Z",
      projectId: SITE,
      billable: true,
    }),
  );
  assert.equal(await office.deliver(shorter!), 204);
  await office.hours(1);
  assert.equal(await steps(), 4);
  assert.match((await office.week())!.status, /^Exported.*changed after/);
  assert.equal(office.payroll.posts.length, 1);
});

test("a payroll system that fails gets each week once: it is asked for the batch before anything is sent again", async (t) => {
  const office = await open(t);
  await office.settings();
  for (const start of [WEEK, NEXT]) {
    await office.prepare(start);
    await office.approve(start);
  }
  const { payroll } = office;
  // It keeps the batch, answers 503 and cannot be asked: uncertain until it can.
  payroll.answers = [{ keep: true, status: 503 }];
  payroll.lookup = 500;
  await office.confirm();
  await office.hours(2);
  assert.match((await office.week())!.status, /answer was lost/);
  assert.equal(payroll.posts.length, 1);
  payroll.lookup = undefined;
  await office.hours(1);
  assert.match((await office.week())!.status, /^Exported/);
  assert.equal(payroll.posts.length, 1);
  // It loses the other batch with a 503 and says so with 404: refused, and the same batch goes out when Pat tries again.
  payroll.answers = [{ keep: false, status: 503 }];
  await office.confirm(NEXT);
  await office.hours(1);
  assert.match((await office.week(NEXT))!.status, /refused/);
  assert.equal(payroll.posts.length, 2);
  assert.equal((await office.act(PAT, "retry", { period: NEXT })).status, 200);
  assert.match((await office.week(NEXT))!.status, /^Exported/);
  assert.equal(payroll.posts.length, 3);
  assert.deepEqual(payroll.posts[2], payroll.posts[1]);
  assert.equal(payroll.kept.size, 2);
});

test("a week whose answer was lost reaches no second payroll system after the export address changed", async (t) => {
  const office = await open(t);
  await office.settings();
  await approved(office, WEEK);
  const { payroll } = office;
  // The first system keeps the batch, answers 503 and cannot be asked.
  payroll.answers = [{ keep: true, status: 503 }];
  payroll.lookup = 500;
  await office.confirm();
  await office.settings({ destination: payroll.second });
  await office.hours(3);
  const { status } = (await office.week())!;
  assert.match(status, /answer was lost/);
  assert.match(
    status,
    /at the address that the week went to/,
    "The page says why the lost answer stays open.",
  );
  assert.equal(
    (await office.act(PAT, "retry", { period: WEEK })).status,
    409,
    "Payroll cannot send a week again that the first system may have.",
  );
  assert.deepEqual(payroll.atSecond, []);

  // With the first address, the add-on asks that system again.
  payroll.lookup = undefined;
  await office.settings();
  await office.hours(1);
  assert.match((await office.week())!.status, /^Exported/);
  assert.equal(payroll.posts.length, 1);
  assert.deepEqual(payroll.atSecond, []);
});

test("a refused export waits for a payroll officer to try again", async (t) => {
  const office = await open(t);
  await office.settings();
  await office.prepare();
  await office.approve();
  const { payroll } = office;
  payroll.answers = [
    { keep: false, status: 422 },
    { keep: false, status: 400 },
  ];
  await office.confirm();
  await office.hours(2);
  assert.equal(payroll.posts.length, 1);
  assert.match((await office.week())!.status, /refused/i);
  const retry = { period: WEEK };
  assert.equal((await office.act(MINA, "retry", retry)).status, 403);
  assert.equal((await office.act(PAT, "retry", retry)).status, 200);
  assert.match((await office.week())!.status, /refused/i);
  assert.equal((await office.act(PAT, "retry", retry)).status, 200);
  assert.match((await office.week())!.status, /^Exported/);
  assert.equal(new Set(payroll.posts.map(({ key }) => key)).size, 1);
  assert.deepEqual(payroll.posts[2]?.body.lines, [WES_LINE, WREN_LINE]);
});

test("an export goes out by itself in a later hour when its address turned it away, with a redirect or for its credentials", async (t) => {
  const office = await open(t);
  await office.settings();
  await approved(office, WEEK);
  const { payroll } = office;
  payroll.answers = [
    { keep: false, status: 302 },
    { keep: false, status: 401 },
  ];
  await office.confirm();
  await office.hours(1);
  assert.equal(payroll.posts.length, 2);
  assert.doesNotMatch((await office.week())!.status, /^Exported|refused/i);
  await office.hours(1);
  assert.match((await office.week())!.status, /^Exported/);
  assert.equal(payroll.posts.length, 3);
  assert.deepEqual(payroll.posts[2], payroll.posts[0]);
});

test("nobody takes a step without its duty: not a worker, not the owner, and not an approver who is also in payroll", async (t) => {
  const office = await open(t);
  const { userId: owner } = office.clock;
  await office.settings({ [`payroll-${MINA}`]: true });
  const refused = async (user: string, step: string, body: object = {}) =>
    assert.equal(
      (await office.act(user, step, { period: WEEK, ...body })).status,
      403,
      `${step} by ${user}`,
    );
  for (const user of [WES, owner, PAT]) await refused(user, "prepare");
  await office.prepare();
  const digest = await office.version(MINA, "approve");
  for (const user of [WES, owner, PAT])
    await refused(user, "approve", { digest });
  await office.approve();
  for (const user of [WES, owner, MILO, MINA])
    await refused(user, "confirm", { digest });
  await refused(WES, "save", { [`manager-${WES}`]: true });
  assert.equal(office.payroll.posts.length, 0);
  await office.confirm();
  assert.equal(office.payroll.posts[0]?.body.confirmedBy, PAT);
});

test("the add-on does not prepare a week that still runs or starts on another day, and does not post to a private address", async (t) => {
  const office = await open(t);
  await office.settings();
  for (const period of [
    "2026-12-14",
    "2026-12-21",
    "2026-12-01",
    "2026-13-07",
    "x",
  ])
    assert.equal(
      (await office.act(MINA, "prepare", { period })).status,
      400,
      period,
    );
  assert.equal(await office.week("2026-12-14"), undefined);
  for (const destination of [
    "http://payroll.example.com/batches",
    "https://localhost/batches",
    "https://10.1.2.3/batches",
    "https://169.254.169.254/batches",
    "https://[::1]/batches",
    "https://[::ffff:10.1.2.3]/batches",
  ])
    assert.equal(
      (await office.settings({ destination })).status,
      400,
      destination,
    );
  // The refused addresses did not replace the saved one.
  await office.prepare();
  await office.approve();
  await office.confirm();
  assert.equal(office.payroll.posts.length, 1);
});

test("a Clockify that fails while a week is prepared never leaves a week with part of the time", async (t) => {
  const office = await open(t);
  await office.settings();
  // Clockify answers for everybody but Wren, who comes last. The hourly check finishes the preparation.
  office.broken.path = `/user/${WREN}/time-entries`;
  await office.prepare();
  assert.ok(office.broken.hits > 0);
  assert.equal((await office.week())?.hours, "0.00");
  assert.equal(await office.version(MINA, "approve"), undefined);
  office.broken.path = undefined;
  await office.hours(1);
  assert.equal((await office.week())?.hours, "18.75");
});

test("an approved week reopens each time its time changes, also when the same change comes again", async (t) => {
  const office = await open(t);
  await office.settings();
  const approved = async (work: () => Promise<unknown>, hours: string) => {
    await office.prepare();
    await office.approve();
    assert.match((await office.week())!.status, /^Approved by /);
    await work();
    assert.doesNotMatch((await office.week())!.status, /^Approved/, hours);
    await office.prepare();
    assert.equal((await office.week())?.hours, hours);
  };
  // The add-on hears of an undo in NEW_TIME_ENTRY, which names the entry by its old ID.
  const restore = () =>
    office.clock.act("timeEntries.restore", { timeEntryId: TUESDAY });
  // Wes's Wednesday entry goes from 3.25 h to 4.25 h and back, twice.
  for (let round = 0; round < 2; round++) {
    await approved(() => wednesday(office, "13:15"), "19.75");
    await approved(() => wednesday(office, "12:15"), "18.75");
  }
  // Wren's 7.5 h of Tuesday are deleted and restored, twice.
  for (let round = 0; round < 2; round++) {
    await approved(() => office.change(WREN, "DELETE", TUESDAY), "11.25");
    await approved(restore, "18.75");
  }
});
