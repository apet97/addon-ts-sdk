// Acceptance tests of the promises in README.md, written without the add-on's code. The emulator holds no
// recorded answer for the approval list and the status change, so clockify() below answers these two requests in
// the recorded shape. Each expected number is computed by hand from the seed.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { LINK_HEADER } from "@apet97/clockify-addon-sdk/define";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ANA = "000000000000000000000002";
const BEN = "0000000000000000000000b2";
const ACME = "00000000000000000000c001";
const BETA = "00000000000000000000c002";
const GAMMA = "00000000000000000000c003";
const SITE = "00000000000000000000a001";
const STUDIO = "00000000000000000000a002";
const APP = "00000000000000000000a003";
const LAB = "00000000000000000000a004";
const INTERNAL = "00000000000000000000a005";

const projects = [
  [SITE, "Site", ACME, "Acme"],
  [STUDIO, "Studio", ACME, "Acme"],
  [APP, "App", BETA, "Beta"],
  [LAB, "Lab", GAMMA, "Gamma"],
  [INTERNAL, "Internal", "", ""],
] as const;

type Seed = readonly [
  user: string,
  project: string,
  start: string,
  end: string | null,
  description: string,
];

// The week of Monday 7 December 2026. Ben: 2:00 + 3:30 for Acme, 1:00 for Beta. Ana: 4:00 for Acme, 0:45 for Beta.
const WEEK: readonly Seed[] = [
  [BEN, SITE, "2026-12-07T09:00:00Z", "2026-12-07T11:00:00Z", "Ben plans"],
  [BEN, STUDIO, "2026-12-08T09:00:00Z", "2026-12-08T12:30:00Z", "Ben draws"],
  [BEN, APP, "2026-12-09T09:00:00Z", "2026-12-09T10:00:00Z", "Ben codes"],
  [ANA, SITE, "2026-12-10T09:00:00Z", "2026-12-10T13:00:00Z", "Ana builds"],
  [ANA, APP, "2026-12-11T10:00:00Z", "2026-12-11T10:45:00Z", "Ana tests"],
];
const BEN_ACME = WEEK.slice(0, 2);
const BEN_WEEK = WEEK.slice(0, 3);

interface Entry {
  id: string;
  userId: string;
  projectId: string | null;
  description: string | null;
  timeInterval: { start: string; end: string | null };
}
interface Approval {
  id: string;
  dateRange: { start: string; end: string };
  owner: {
    userId: string;
    userName: string;
    timeZone: string;
    startOfWeek: string;
  };
  status: { state: string; updatedAt: string; note?: string | null };
}

const entryId = (index: number) => "00000000000000000000e0" + (10 + index);

const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

async function start(t: TestContext, entries: readonly Seed[]) {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok);
  const manifest = validated.value;
  const clock = emulateAddon({
    manifest,
    role: "owner",
    now: "2026-12-14T08:00:00Z",
    seed: {
      clients: [
        { id: ACME, name: "Acme" },
        { id: BETA, name: "Beta" },
        { id: GAMMA, name: "Gamma" },
      ],
      projects: projects.map(([id, name, clientId, clientName]) => ({
        id,
        name,
        clientId,
        clientName,
        color: "#03a9f4",
        archived: false,
        public: true,
      })),
      entries: entries.map(([userId, projectId, from, to, description], i) => ({
        id: entryId(i),
        userId,
        projectId,
        description,
        billable: true,
        timeInterval: { start: from, end: to },
      })),
    },
    handler: (request) =>
      fetch(server.url + request.url.slice(manifest.baseUrl.length), request),
  });
  t.after(() => clock.close());
  // Every request of the add-on to the twin passes here: one that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  const state = clock.state as unknown as {
    approvals: Approval[];
    entries: Entry[];
    users: { id: string; name: string; settings: { timeZone: string } }[];
  };
  // Leave only the seed above: the emulator adds its own request and entries of yesterday.
  state.approvals.length = 0;
  state.entries = state.entries.filter(({ id }) =>
    id.startsWith("00000000000000000000e0"),
  );
  const person = (id: string) => {
    const user = state.users.find((item) => item.id === id);
    assert.ok(user);
    return user;
  };
  person(ANA).name = "Ana";
  person(BEN).name = "Ben";

  // The entries that a request covers: those of the period that had ended at the submission. A later entry is not in it.
  const covered = new Map<string, readonly string[]>();
  const expensed = new Set<string>();
  const inside = ({ id, dateRange, owner }: Approval) => {
    let ids = covered.get(id);
    if (!ids) {
      ids = state.entries
        .filter(
          ({ userId, timeInterval }) =>
            userId === owner.userId &&
            timeInterval.end !== null &&
            Date.parse(timeInterval.start) >= Date.parse(dateRange.start) &&
            Date.parse(timeInterval.start) <= Date.parse(dateRange.end),
        )
        .map((entry) => entry.id);
      covered.set(id, ids);
    }
    return state.entries.filter((entry) => ids.includes(entry.id));
  };
  const patches: { id: string; state: string; note?: string }[] = [];
  const deliveries: Promise<unknown>[] = [];
  let failure: number | "lost" | undefined;
  let lists = 0;
  let overlap: (() => Promise<void>) | undefined;

  const clockify: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const found = /\/approval-requests(?:\/([^/]+))?$/.exec(url.pathname);
    if (!found) return clock.fetch(request);
    assert.equal(request.headers.get("x-addon-token"), clock.authToken);
    if (request.method === "GET") {
      lists++;
      const size = Number(url.searchParams.get("page-size") ?? 50);
      const page = Number(url.searchParams.get("page") ?? 1);
      const status = url.searchParams.get("status");
      const rows = state.approvals
        .filter((row) => !status || row.status.state === status)
        .slice((page - 1) * size, page * size);
      const listed = Response.json(
        rows.map((approvalRequest) => ({
          approvalRequest,
          entries: inside(approvalRequest).map((entry) => {
            const project = projects.find(([id]) => id === entry.projectId);
            return {
              id: entry.id,
              description: entry.description,
              tags: [],
              billable: true,
              task: null,
              project: project && {
                id: project[0],
                name: project[1],
                color: "#03a9f4",
                clientId: project[2],
                clientName: project[3],
              },
              timeInterval: entry.timeInterval,
              customFieldValues: [],
              approvalRequestId: approvalRequest.id,
              type: "REGULAR",
              isLocked: false,
            };
          }),
          expenses: expensed.has(approvalRequest.id)
            ? [{ id: "0000000000000000000000f1", total: 480_000 }]
            : [],
        })),
      );
      const meanwhile = overlap;
      overlap = undefined;
      await meanwhile?.();
      return listed;
    }
    assert.equal(request.method, "PATCH");
    const [, id = ""] = found;
    const body = (await request.json()) as { state: string; note?: string };
    patches.push({ id, ...body });
    if (typeof failure === "number")
      return Response.json(
        { code: 501, message: "Access Denied" },
        { status: failure },
      );
    // Clockify changes the request, answers, and sends its webhook on its own time.
    deliveries.push(
      clock.act("approvals.updateStatus", { approvalRequestId: id, ...body }),
    );
    if (failure === "lost") throw new TypeError("fetch failed");
    return Response.json(state.approvals.find((row) => row.id === id));
  };

  const server = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: clockify,
    db: createSqliteDatabase(":memory:"),
    codec: tokenCodec(Buffer.alloc(32, 7).toString("base64")),
    schedule: "manual",
    now: () => clock.now(),
  });
  t.after(() => server.close());
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);

  const post = (path: string, body: unknown = {}, options = {}) =>
    clock.sendFromComponent(path, { method: "POST", body, ...options });
  const saved = await post("/actions/save", {
    ["client-" + ACME]: "Jane",
    ["client-" + BETA]: "Bob",
  });
  assert.equal(saved.status, 200, await saved.text());

  async function tab() {
    await Promise.all(deliveries);
    const response = await clock.sendComponent("/components/reviews");
    assert.equal(response.status, 200);
    return response.text();
  }
  const credential = (link: string) => ({
    [LINK_HEADER]:
      new URLSearchParams(new URL(link).hash.slice(1)).get("link") ?? "",
  });
  const workspace = clock.backendUrl + "/workspaces/" + clock.workspaceId;

  return {
    clock,
    state,
    patches,
    person,
    post,
    fail(kind: typeof failure) {
      failure = kind;
    },
    /** How often the add-on read a page of the approval list during some work. */
    async reads(work: () => Promise<void>) {
      const before = lists;
      await work();
      return lists - before;
    },
    /** Let something happen while the answer to the add-on's next list read is on its way. */
    meanwhile(work: () => Promise<void>) {
      overlap = work;
    },
    /** Another delivery describes a change of entries, and ends while the add-on still waits for its own list read. */
    overlapping(request: Approval, change: () => void) {
      this.meanwhile(async () => {
        change();
        await this.deliver("NEW_APPROVAL_REQUEST", request);
      });
    },
    /** Change the project of an entry in Clockify without an event. */
    put(index: number, projectId: string) {
      const entry = state.entries.find(({ id }) => id === entryId(index));
      assert.ok(entry);
      entry.projectId = projectId;
    },
    /** Ben moves an entry of the seed to another project and keeps its time. */
    async move(index: number, projectId: string, description?: string) {
      const entry = state.entries.find(({ id }) => id === entryId(index));
      assert.ok(entry);
      await this.change(BEN, "PUT", "/time-entries/" + entry.id, {
        start: entry.timeInterval.start,
        end: entry.timeInterval.end,
        projectId,
        description: description ?? entry.description,
        billable: true,
      });
    },
    /** A person submits a week, given by its Monday in UTC. The emulator sends the webhook. */
    async submit(userId: string, monday = "2026-12-07T00:00:00Z") {
      const { record } = await clock.act("approvals.submit", {
        userId,
        start: monday,
      });
      const { id } = record as Approval;
      const request = state.approvals.find((row) => row.id === id);
      assert.ok(request);
      return request;
    },
    /** The request also holds an expense, as one that names no type can. */
    expense: ({ id }: Approval) => void expensed.add(id),
    /** The person submits the pending week again: the same request then also holds what ended since. */
    submitAgain({ id }: Approval) {
      covered.delete(id);
    },
    /** Send the webhook of a request as Clockify recorded it, once more or late. */
    async deliver(event: string, request: Approval) {
      const { userId, userName, timeZone } = request.owner;
      const response = await clock.sendWebhook(event, {
        ...request,
        workspaceId: clock.workspaceId,
        status: { note: "", updatedBy: userId, ...request.status },
        statuses: [],
        type: "TIMESHEET_AND_EXPENSE",
        creator: { userId, userName, userTimeZone: timeZone, userEmail: "" },
        timeEntries: [],
        expenses: [],
        timeViewMode: "TIME_SENSITIVE_VIEW",
        approvalHistories: [],
      });
      assert.ok(
        response.ok,
        `${event} answered ${response.status} ${await response.text()}`,
      );
    },
    /** A person or, for another person's entry, the owner changes an entry. The emulator sends the webhook. */
    async change(userId: string, method: string, path: string, body?: unknown) {
      const caller =
        userId === ANA
          ? clock
          : clock.asUser(userId, { settings: clock.settings });
      const response = await caller.fetch(workspace + path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      assert.ok(response.ok, method + " " + (await response.text()));
    },
    tab,
    /** The status that the tab shows for a person and a client. */
    async status(name: string, client: string) {
      const rows = [...(await tab()).matchAll(/<tr>(.*?)<\/tr>/gs)]
        .map(([, row = ""]) =>
          [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(
            ([, cell = ""]) => words(cell),
          ),
        )
        .filter((cells) => cells[0] === name && cells[2] === client);
      return rows.map((cells) => cells[3] ?? "").join(" | ");
    },
    /** The links that the tab offers, as "person/client". */
    async links() {
      const fields = (await tab()).matchAll(
        /<label for="links-[^"]+">([^:<]+): [^<]*<\/label><p[^>]*>[^<]*, for ([^.]+)\. It works.*?value="([^"]+)"/gs,
      );
      return Object.fromEntries(
        [...fields].map(([, client, name, link]) => [
          `${name}/${client}`,
          link,
        ]),
      );
    },
    async open(link = "") {
      const response = await fetch(server.url + "/links/review", {
        headers: credential(link),
      });
      return { status: response.status, text: words(await response.text()) };
    },
    /** Send a decision, as the page does. The approver has the page open. */
    async decide(link = "", decision = "Approve", note = "") {
      const response = await fetch(server.url + "/links/review", {
        method: "POST",
        headers: {
          ...credential(link),
          origin: manifest.baseUrl,
          "content-type": "application/json",
        },
        body: JSON.stringify({ decision, note }),
      });
      return { status: response.status, text: await response.text() };
    },
    /** Open the link, then decide. */
    async answer(link = "", decision = "Approve", note = "") {
      assert.equal((await this.open(link)).status, 200);
      const reply = await this.decide(link, decision, note);
      assert.equal(reply.status, 200, reply.text);
    },
  };
}

test("An approver sees the time of one person for the own client, and no time of another client, person or week", async (t) => {
  const app = await start(t, [
    ...WEEK,
    [BEN, SITE, "2026-12-04T09:00:00Z", "2026-12-04T17:00:00Z", "Last week"],
  ]);
  // Clockify lists 60 other pending requests first, so these two are not on its first page.
  for (let i = 0; i < 60; i++)
    app.state.approvals.push({
      id: "0000000000000000000f" + String(1000 + i),
      dateRange: { start: "2026-11-02T00:00:00Z", end: "2026-11-08T23:59:59Z" },
      owner: {
        userId: "0000000000000000000d" + String(1000 + i),
        userName: "Empty",
        timeZone: "UTC",
        startOfWeek: "MONDAY",
      },
      status: { state: "PENDING", updatedAt: "2026-11-09T00:00:00Z" },
    });
  await app.submit(BEN);
  await app.submit(ANA);
  const links = await app.links();
  assert.deepEqual(Object.keys(links).sort(), [
    "Ana/Acme",
    "Ana/Beta",
    "Ben/Acme",
    "Ben/Beta",
  ]);
  const shown = {
    "Ben/Acme": ["Total: 5:30", "Ben plans", "Ben draws"],
    "Ben/Beta": ["Total: 1:00", "Ben codes"],
    "Ana/Acme": ["Total: 4:00", "Ana builds"],
    "Ana/Beta": ["Total: 0:45", "Ana tests"],
  };
  for (const [name, [total = "", ...own]] of Object.entries(shown)) {
    const { text } = await app.open(links[name]);
    assert.ok(text.includes(total), `${name}: ${text}`);
    const all = [...WEEK.map((seed) => seed[4]), "Last week"];
    assert.deepEqual(
      all.filter((description) => text.includes(description)),
      own,
      name,
    );
  }
});

test("The page shows each entry on its day in the time zone of the person, across midnight and the end of a month and a week", async (t) => {
  // Auckland is 13 hours ahead of UTC. The week is Monday 30 November to Sunday 6 December there.
  const app = await start(t, [
    [BEN, SITE, "2026-11-29T19:00:00Z", "2026-11-29T20:30:00Z", "Early Monday"],
    [BEN, SITE, "2026-11-30T10:00:00Z", "2026-11-30T12:00:00Z", "Month end"],
    [BEN, STUDIO, "2026-12-06T10:30:00Z", "2026-12-06T11:45:00Z", "Week end"],
    [BEN, SITE, "2026-12-06T11:30:00Z", "2026-12-06T14:30:00Z", "Next week"],
  ]);
  app.person(BEN).settings.timeZone = "Pacific/Auckland";
  // A recorded request holds the local week as UTC instants. The emulator's own submission always uses the UTC week.
  const request: Approval = {
    id: "00000000000000000000f001",
    dateRange: { start: "2026-11-29T11:00:00Z", end: "2026-12-06T10:59:59Z" },
    owner: {
      userId: BEN,
      userName: "Ben",
      timeZone: "Pacific/Auckland",
      startOfWeek: "MONDAY",
    },
    status: { state: "PENDING", updatedAt: "2026-12-07T01:00:00Z", note: "" },
  };
  app.state.approvals.push(request);
  await app.deliver("NEW_APPROVAL_REQUEST", request);
  const { text } = await app.open((await app.links())["Ben/Acme"]);
  assert.match(text, /Nov 30 – Dec 6, 2026/);
  // 1:30 + 2:00 + 1:15
  assert.match(text, /Total: 4:45/);
  assert.match(text, /Mon, Nov 30 Site Early Monday 1:30/);
  assert.match(text, /Mon, Nov 30 Site Month end 2:00/);
  assert.match(text, /Sun, Dec 6 Studio Week end 1:15/);
  assert.doesNotMatch(text, /Next week/);
});

test("A running timer is not on the page, also after it stops, until the week is submitted again", async (t) => {
  const app = await start(t, [
    ...BEN_ACME,
    [BEN, SITE, "2026-12-11T09:00:00Z", null, "Still going"],
  ]);
  const request = await app.submit(BEN);
  const link = (await app.links())["Ben/Acme"];
  const total = async () => {
    const { text } = await app.open(link);
    return [/Total: (\d+:\d+)/.exec(text)?.[1], text.includes("Still going")];
  };
  assert.deepEqual(await total(), ["5:30", false]);
  await app.change(ANA, "PATCH", `/user/${BEN}/time-entries`, {
    end: "2026-12-11T10:15:00Z",
  });
  assert.deepEqual(await total(), ["5:30", false]);
  app.submitAgain(request);
  const refused = await app.decide(link);
  assert.ok(
    refused.status >= 400,
    "a decision on an old page: " + refused.text,
  );
  assert.match(refused.text, /reload/i);
  assert.equal(request.status.state, "PENDING");
  assert.deepEqual(await total(), ["6:45", true]);
  assert.equal((await app.decide(link)).status, 200);
  assert.equal(request.status.state, "APPROVED");
});

test("Time that joins the request after one client approved needs the approval of that client again", async (t) => {
  // No recording shows whether Clockify sends an event for a second submission.
  for (const event of [undefined, "NEW_APPROVAL_REQUEST"]) {
    const app = await start(t, [
      ...BEN_WEEK,
      [BEN, SITE, "2026-12-11T09:00:00Z", null, "Still going"],
    ]);
    const request = await app.submit(BEN);
    const links = await app.links();
    await app.answer(links["Ben/Acme"]);
    await app.change(ANA, "PATCH", `/user/${BEN}/time-entries`, {
      end: "2026-12-11T10:15:00Z",
    });
    assert.doesNotMatch(await app.status("Ben", "Acme"), /changed/);
    app.submitAgain(request);
    if (event) await app.deliver(event, request);
    await app.answer(links["Ben/Beta"]);
    assert.equal(request.status.state, "PENDING", "Acme approved less time");
    assert.match(await app.status("Ben", "Acme"), /entries changed after that/);
    assert.equal((await app.post("/actions/renew")).status, 200);
    const renewed = (await app.links())["Ben/Acme"];
    assert.match((await app.open(renewed)).text, /Total: 6:45/);
    await app.answer(renewed);
    assert.equal(request.status.state, "APPROVED");
  }
});

test("The add-on approves the request in Clockify once, and only when the approvers of all clients approved", async (t) => {
  const app = await start(t, WEEK);
  const ben = await app.submit(BEN);
  const ana = await app.submit(ANA);
  const links = await app.links();
  await app.answer(links["Ben/Acme"]);
  assert.equal(ben.status.state, "PENDING");
  assert.match(
    words(await app.tab()),
    /Approved by 1 of 2 clients; waiting for: Beta/,
  );
  // Two clicks at the same moment on the last link: one decision counts.
  assert.equal((await app.open(links["Ben/Beta"])).status, 200);
  const clicks = await Promise.all([
    app.decide(links["Ben/Beta"]),
    app.decide(links["Ben/Beta"]),
  ]);
  assert.equal(clicks.filter(({ status }) => status === 200).length, 1);
  await app.tab();
  await app.deliver("APPROVAL_REQUEST_STATUS_UPDATED", ben);
  assert.equal(ben.status.state, "APPROVED");
  assert.equal(ana.status.state, "PENDING");
  assert.deepEqual(
    app.patches.map(({ id, state }) => [id, state]),
    [[ben.id, "APPROVED"]],
  );
  assert.equal((await app.open(links["Ben/Acme"])).status, 401);
  assert.equal(
    (await app.decide(links["Ben/Acme"], "Reject", "No")).status,
    401,
  );
});

test("The first rejection rejects the request with the note of that approver and ends the links of the other clients", async (t) => {
  const app = await start(t, WEEK);
  const ben = await app.submit(BEN);
  const ana = await app.submit(ANA);
  const links = await app.links();
  await app.answer(links["Ben/Beta"], "Reject", "Wednesday was free of charge");
  assert.equal(ben.status.state, "REJECTED");
  assert.equal(ben.status.note, "Wednesday was free of charge");
  assert.equal((await app.open(links["Ben/Acme"])).status, 401);
  assert.equal((await app.decide(links["Ben/Acme"])).status, 401);
  assert.equal(ana.status.state, "PENDING");
  assert.equal((await app.open(links["Ana/Acme"])).status, 200);
  assert.equal(app.patches.length, 1);
});

test("A manager decides in Clockify when a timesheet has time for no client or for a client without an approver", async (t) => {
  const app = await start(t, [
    ...BEN_ACME,
    [BEN, INTERNAL, "2026-12-09T09:00:00Z", "2026-12-09T10:00:00Z", "Admin"],
    ...WEEK.slice(3, 4),
    [ANA, LAB, "2026-12-11T09:00:00Z", "2026-12-11T10:00:00Z", "Research"],
  ]);
  const requests = [await app.submit(BEN), await app.submit(ANA)];
  const links = await app.links();
  assert.deepEqual(Object.keys(links).sort(), ["Ana/Acme", "Ben/Acme"]);
  await app.answer(links["Ben/Acme"]);
  await app.answer(links["Ana/Acme"], "Reject", "Too much");
  for (const [index, name] of ["Ben", "Ana"].entries()) {
    assert.equal(requests[index]?.status.state, "PENDING", name);
    assert.match(
      await app.status(name, "Acme"),
      /Decision recorded, not applied.*time that no approver checks/i,
    );
  }
  assert.deepEqual(app.patches, []);
});

test("A manager decides in Clockify when a request also holds expenses, because no approver sees them", async (t) => {
  const app = await start(t, BEN_ACME);
  const ben = await app.submit(BEN);
  const link = (await app.links())["Ben/Acme"];
  // The expense joins the request after the approver opened the page.
  await app.open(link);
  app.expense(ben);
  assert.match((await app.decide(link)).text, /not applied in Clockify/);
  // Every hour has an approver, so the reason must not say that some time has none.
  assert.match(
    await app.status("Ben", "Acme"),
    /Decision recorded, not applied: the request has expenses, or time that no approver checks/,
  );
  assert.equal(ben.status.state, "PENDING");
  assert.deepEqual(app.patches, []);
});

test("An approval counts and a link works after an admin clears the name of the approver", async (t) => {
  for (const cleared of ["after", "before"]) {
    const app = await start(t, BEN_WEEK);
    const ben = await app.submit(BEN);
    const links = await app.links();
    const clear = () =>
      app.post("/actions/save", { ["client-" + ACME]: "Jane" });
    if (cleared === "before") await clear();
    await app.answer(links["Ben/Beta"]);
    if (cleared === "after") await clear();
    await app.answer(links["Ben/Acme"]);
    assert.equal(ben.status.state, "APPROVED", cleared);
    assert.deepEqual(
      app.patches.map(({ state }) => state),
      ["APPROVED"],
    );
  }
});

test("The page says that lines are rounded when an entry has seconds", async (t) => {
  const call = (minute: number): Seed => [
    BEN,
    SITE,
    `2026-12-07T09:${minute}:00Z`,
    `2026-12-07T09:${minute + 10}:20Z`,
    "Call",
  ];
  const app = await start(t, [call(10), call(25), call(40)]);
  await app.submit(BEN);
  const { text } = await app.open((await app.links())["Ben/Acme"]);
  assert.match(text, /Total: 0:31\. Each line is rounded on its own/);
  const even = await start(t, BEN_ACME);
  await even.submit(BEN);
  assert.doesNotMatch(
    (await even.open((await even.links())["Ben/Acme"])).text,
    /rounded/,
  );
});

test("An approval of time that changes afterwards does not count until the approver approves the new time", async (t) => {
  const app = await start(t, WEEK);
  const ben = await app.submit(BEN);
  const ana = await app.submit(ANA);
  const links = await app.links();
  await app.answer(links["Ben/Acme"]);
  await app.answer(links["Ana/Acme"]);
  // Ben makes 3:30 into 7:30, and Ana deletes the only entry for Acme, which leaves only time for Beta.
  await app.change(BEN, "PUT", "/time-entries/" + entryId(1), {
    start: "2026-12-08T09:00:00Z",
    end: "2026-12-08T16:30:00Z",
    projectId: STUDIO,
    description: "Ben draws",
    billable: true,
  });
  assert.match(await app.status("Ben", "Acme"), /changed/i);
  await app.answer(links["Ben/Beta"]);
  assert.equal(ben.status.state, "PENDING", "Acme approved 5:30, not 9:30");
  assert.equal((await app.open(links["Ben/Acme"])).status, 401);
  assert.equal((await app.post("/actions/renew")).status, 200);
  const renewed = (await app.links())["Ben/Acme"];
  assert.match((await app.open(renewed)).text, /Total: 9:30/);
  await app.answer(renewed);
  assert.equal(ben.status.state, "APPROVED");

  await app.change(ANA, "DELETE", "/time-entries/" + entryId(3));
  assert.equal(await app.status("Ana", "Acme"), "", "Acme has no time left");
  assert.equal(ana.status.state, "PENDING");
  await app.answer(links["Ana/Beta"]);
  assert.equal(ana.status.state, "APPROVED");
});

test("Time that moves to another client needs the approval of that client", async (t) => {
  const app = await start(t, BEN_ACME);
  const ben = await app.submit(BEN);
  assert.deepEqual(Object.keys(await app.links()), ["Ben/Acme"]);
  await app.change(BEN, "PUT", "/time-entries/" + entryId(1), {
    start: "2026-12-08T09:00:00Z",
    end: "2026-12-08T12:30:00Z",
    projectId: APP,
    description: "Ben draws",
    billable: true,
  });
  const links = await app.links();
  assert.deepEqual(Object.keys(links).sort(), ["Ben/Acme", "Ben/Beta"]);
  assert.match((await app.open(links["Ben/Acme"])).text, /Total: 2:00/);
  assert.match((await app.open(links["Ben/Beta"])).text, /Total: 3:30/);
  await app.answer(links["Ben/Acme"]);
  assert.equal(ben.status.state, "PENDING");
  await app.answer(links["Ben/Beta"]);
  assert.equal(ben.status.state, "APPROVED");
});

test("A newer submission ends the older links, and a repeated or late webhook changes nothing", async (t) => {
  const app = await start(t, BEN_WEEK);
  const older = await app.submit(BEN);
  const first = await app.links();
  await app.answer(first["Ben/Acme"]);
  // Ben withdraws the submission. No webhook arrives, and the link stops anyway.
  older.status = {
    state: "WITHDRAWN_SUBMISSION",
    updatedAt: "2026-12-14T09:00:00Z",
  };
  assert.equal((await app.open(first["Ben/Beta"])).status, 401);
  await app.clock.advance(2 * HOUR);
  const newer = await app.submit(BEN);
  const second = await app.links();
  assert.deepEqual(Object.keys(second).sort(), ["Ben/Acme", "Ben/Beta"]);
  const before = words(await app.tab());
  await app.deliver("NEW_APPROVAL_REQUEST", newer);
  await app.deliver("APPROVAL_REQUEST_STATUS_UPDATED", older);
  await app.deliver("NEW_APPROVAL_REQUEST", {
    ...older,
    status: { state: "PENDING", updatedAt: "2026-12-14T08:00:00Z" },
  });
  assert.equal(words(await app.tab()), before);
  for (const link of Object.values(first))
    assert.equal((await app.open(link)).status, 401);
  await app.answer(second["Ben/Beta"]);
  assert.equal(newer.status.state, "PENDING", "the old Acme approval is gone");
  await app.answer(second["Ben/Acme"]);
  assert.deepEqual(
    app.patches.map(({ id }) => id),
    [newer.id],
  );
});

test("A link ends after 7 days, a manager renews it, and removal of the add-on ends every link", async (t) => {
  const app = await start(t, WEEK);
  await app.submit(BEN);
  const old = (await app.links())["Ben/Acme"] ?? "";
  // The credential is in the fragment only, which a browser does not send.
  assert.equal(new URL(old).search, "");
  await app.clock.advance(7 * DAY - HOUR);
  assert.equal((await app.open(old)).status, 200);
  await app.clock.advance(2 * HOUR);
  assert.equal((await app.open(old)).status, 401);
  assert.equal((await app.decide(old)).status, 401);
  assert.equal((await app.post("/actions/renew")).status, 200);
  const renewed = (await app.links())["Ben/Acme"];
  assert.match((await app.open(renewed)).text, /Total: 5:30/);
  assert.equal((await app.open(old)).status, 401);
  assert.ok((await app.clock.sendLifecycle("DELETED")).ok);
  assert.equal((await app.open(renewed)).status, 401);
  assert.equal((await app.decide(renewed)).status, 401);
  assert.deepEqual(app.patches, []);
});

test("Only workspace admins see the tab and the settings, name approvers and renew links", async (t) => {
  const app = await start(t, WEEK);
  await app.submit(BEN);
  for (const role of ["member", "team_manager", "project_manager"] as const) {
    for (const path of ["/components/reviews", "/settings"]) {
      const page = await app.clock.sendComponent(path, { role });
      assert.equal(page.status, 403, role + " " + path);
      assert.doesNotMatch(await page.text(), /Jane|Ben/);
    }
    const save = { ["client-" + ACME]: "Mallory" };
    assert.equal((await app.post("/actions/save", save, { role })).status, 403);
    assert.equal((await app.post("/actions/renew", {}, { role })).status, 403);
  }
  const admin = { role: "admin" } as const;
  const page = await app.clock.sendComponent("/settings", admin);
  assert.match(await page.text(), /value="Jane"/);
});

test("When Clockify refuses or does not confirm the status change, the tab says so and the add-on does not repeat it", async (t) => {
  const app = await start(t, WEEK);
  const ben = await app.submit(BEN);
  const ana = await app.submit(ANA);
  const links = await app.links();
  app.fail(403);
  await app.answer(links["Ben/Acme"]);
  await app.answer(links["Ben/Beta"]);
  assert.match(
    await app.status("Ben", "Beta"),
    /Decision recorded, not applied.*permission/i,
  );
  app.fail(500);
  await app.answer(links["Ana/Beta"], "Reject", "Wrong day");
  assert.match(
    await app.status("Ana", "Beta"),
    /Decision recorded, not applied.*confirm/i,
  );
  assert.equal((await app.open(links["Ana/Acme"])).status, 401);
  app.fail(undefined);
  await app.deliver("APPROVAL_REQUEST_STATUS_UPDATED", ben);
  await app.deliver("NEW_APPROVAL_REQUEST", ana);
  await app.tab();
  assert.equal(app.patches.length, 2);

  // The answer is lost, but Clockify did approve: the decision counts as applied.
  const other = await start(t, WEEK);
  const request = await other.submit(BEN);
  const own = await other.links();
  await other.answer(own["Ben/Acme"]);
  other.fail("lost");
  await other.answer(own["Ben/Beta"]);
  assert.equal(request.status.state, "APPROVED");
  assert.doesNotMatch(await other.tab(), /Decision recorded, not applied/);
  assert.equal(other.patches.length, 1);
});

test("A client whose time all moves away is not waited for, before and after its approval", async (t) => {
  // Acme has the first entry only, 2:00, and Beta has 1:00.
  const seeds = [...BEN_WEEK.slice(0, 1), ...BEN_WEEK.slice(2)];
  for (const approved of [false, true]) {
    const app = await start(t, seeds);
    const ben = await app.submit(BEN);
    const old = (await app.links())["Ben/Acme"];
    if (approved) await app.answer(old);
    await app.move(0, APP);
    const links = await app.links();
    assert.deepEqual(Object.keys(links), ["Ben/Beta"]);
    assert.equal((await app.open(old)).status, 401);
    assert.match(words(await app.tab()), /no time for this client/);
    assert.match((await app.open(links["Ben/Beta"])).text, /Total: 3:00/);
    await app.answer(links["Ben/Beta"]);
    assert.equal(ben.status.state, "APPROVED");
    assert.equal(app.patches.length, 1);
  }
});

test("When the last client that a request waited for has no time left, the add-on approves the request once", async (t) => {
  const app = await start(t, BEN_WEEK);
  const ben = await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  assert.equal(ben.status.state, "PENDING");
  // Ben deletes the only entry for Beta. Acme approved all the time that is left.
  await app.change(ANA, "DELETE", "/time-entries/" + entryId(2));
  await app.tab();
  assert.equal(ben.status.state, "APPROVED");
  await app.deliver("APPROVAL_REQUEST_STATUS_UPDATED", ben);
  assert.deepEqual(
    app.patches.map(({ id, state }) => [id, state]),
    [[ben.id, "APPROVED"]],
  );
});

test("When the time that no approver checks is deleted, the approval of the rest is applied", async (t) => {
  const app = await start(t, [
    ...BEN_ACME,
    [BEN, INTERNAL, "2026-12-09T09:00:00Z", "2026-12-09T10:00:00Z", "Admin"],
  ]);
  const ben = await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  assert.equal(ben.status.state, "PENDING");
  await app.change(ANA, "DELETE", "/time-entries/" + entryId(2));
  await app.tab();
  assert.equal(ben.status.state, "APPROVED");
  assert.equal(app.patches.length, 1);
});

test("A client whose time comes back gets a new link, also when no client was left", async (t) => {
  const app = await start(t, BEN_WEEK.slice(0, 1));
  const ben = await app.submit(BEN);
  const first = (await app.links())["Ben/Acme"];
  await app.move(0, INTERNAL);
  assert.deepEqual(await app.links(), {});
  await app.move(0, STUDIO);
  const again = (await app.links())["Ben/Acme"];
  assert.notEqual(again, first);
  assert.equal((await app.open(first)).status, 401);
  assert.match((await app.open(again)).text, /Studio Ben plans 2:00/);
  // The time goes away for 8 days, longer than a link works, and the settings name another approver.
  await app.move(0, INTERNAL);
  await app.clock.advance(8 * DAY);
  const saved = await app.post("/actions/save", { ["client-" + ACME]: "Joan" });
  assert.equal(saved.status, 200, await saved.text());
  await app.move(0, SITE);
  assert.match(await app.status("Ben", "Acme"), /^Waiting for Joan/);
  const last = (await app.links())["Ben/Acme"];
  assert.match((await app.open(last)).text, /Joan, check .* Total: 2:00/);
  await app.answer(last);
  assert.equal(ben.status.state, "APPROVED");
});

test("After a rejection that Clockify did not take, time for another client opens no link", async (t) => {
  const app = await start(t, BEN_ACME);
  const ben = await app.submit(BEN);
  app.fail(500);
  await app.answer((await app.links())["Ben/Acme"], "Reject", "Too much");
  app.fail(undefined);
  await app.move(1, APP);
  assert.deepEqual(await app.links(), {});
  assert.match(await app.status("Ben", "Acme"), /^Rejected by Jane/);
  assert.equal(ben.status.state, "PENDING");
});

test("The same change after a new submission counts again", async (t) => {
  const app = await start(t, BEN_ACME);
  const older = await app.submit(BEN);
  await app.move(1, APP);
  older.status = {
    state: "WITHDRAWN_SUBMISSION",
    updatedAt: "2026-12-14T09:00:00Z",
  };
  await app.move(1, STUDIO);
  await app.clock.advance(2 * HOUR);
  await app.submit(BEN);
  assert.deepEqual(Object.keys(await app.links()), ["Ben/Acme"]);
  await app.move(1, APP);
  assert.deepEqual(Object.keys(await app.links()).sort(), [
    "Ben/Acme",
    "Ben/Beta",
  ]);
});

test("The tab shows a change to a value that the entry had before", async (t) => {
  const app = await start(t, BEN_WEEK);
  await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  await app.move(0, SITE, "Other work");
  await app.move(0, SITE, "Ben plans");
  assert.equal((await app.post("/actions/renew")).status, 200);
  await app.answer((await app.links())["Ben/Acme"]);
  assert.doesNotMatch(await app.status("Ben", "Acme"), /changed/);
  await app.move(0, SITE, "Other work");
  assert.match(await app.status("Ben", "Acme"), /entries changed after that/);
});

test("An entry that is split after the approval shows as a change", async (t) => {
  const app = await start(t, BEN_WEEK);
  await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  await app.clock.act("timeEntries.split", {
    timeEntryId: entryId(1),
    splitTime: "2026-12-08T10:00:00Z",
  });
  assert.match(await app.status("Ben", "Acme"), /entries changed after that/);
});

test("A webhook that read an older timesheet than an overlapping one leaves the newer state", async (t) => {
  const app = await start(t, BEN_WEEK.slice(0, 1));
  const ben = await app.submit(BEN);
  const first = await app.links();
  // The entry goes to Beta. While that webhook reads the timesheet, the entry comes back to Acme.
  app.overlapping(ben, () => app.put(0, SITE));
  await app.move(0, APP);
  assert.deepEqual(Object.keys(await app.links()), ["Ben/Acme"]);
  assert.equal((await app.open(first["Ben/Acme"])).status, 200);
  // Now the entry comes back only while the webhook reads the timesheet for the second time.
  app.meanwhile(async () => app.overlapping(ben, () => app.put(0, SITE)));
  await app.move(0, APP);
  const links = await app.links();
  assert.deepEqual(Object.keys(links), ["Ben/Acme"]);
  await app.answer(links["Ben/Acme"]);
  assert.equal(ben.status.state, "APPROVED");
});

test("A webhook that read an older timesheet keeps an approval of the time that is there", async (t) => {
  // Acme has 2:00 and Beta has 1:00. The 2:00 move to Beta or get another description, and are then as they were.
  for (const change of ["move", "edit"]) {
    const app = await start(t, [...BEN_WEEK.slice(0, 1), ...BEN_WEEK.slice(2)]);
    const ben = await app.submit(BEN);
    const links = await app.links();
    app.meanwhile(async () => {
      const entry = app.state.entries.find(({ id }) => id === entryId(0));
      assert.ok(entry);
      Object.assign(entry, { projectId: SITE, description: "Ben plans" });
      await app.answer(links["Ben/Acme"]);
    });
    await (change === "move"
      ? app.move(0, APP)
      : app.move(0, SITE, "Other work"));
    assert.match(await app.status("Ben", "Acme"), /Approved by 1 of 2 clients/);
    await app.answer(links["Ben/Beta"]);
    assert.equal(ben.status.state, "APPROVED", change);
  }
});

test("A webhook that read an older timesheet approves no time that no approver checks", async (t) => {
  const app = await start(t, [
    ...BEN_ACME,
    [BEN, INTERNAL, "2026-12-09T09:00:00Z", "2026-12-09T10:00:00Z", "Admin"],
  ]);
  const ben = await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  // Ben deletes the hour without a client. While that webhook reads the timesheet, the hour comes back.
  const admin = app.state.entries.find(({ id }) => id === entryId(2));
  assert.ok(admin);
  app.overlapping(ben, () => app.state.entries.push(admin));
  await app.change(ANA, "DELETE", "/time-entries/" + entryId(2));
  assert.match(
    await app.status("Ben", "Acme"),
    /Decision recorded, not applied.*time that no approver checks/i,
  );
  assert.equal(ben.status.state, "PENDING");
  assert.deepEqual(app.patches, []);
});

test("When the last open client has no time left, time that no approver checks still needs a manager", async (t) => {
  const app = await start(t, [
    ...BEN_WEEK,
    [BEN, INTERNAL, "2026-12-10T09:00:00Z", "2026-12-10T10:00:00Z", "Admin"],
  ]);
  const ben = await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  await app.change(ANA, "DELETE", "/time-entries/" + entryId(2));
  assert.match(
    await app.status("Ben", "Acme"),
    /Decision recorded, not applied.*time that no approver checks/i,
  );
  assert.equal(ben.status.state, "PENDING");
  assert.deepEqual(app.patches, []);
});

test("When Clockify does not confirm an approval after a change to the entries, later events do not repeat it", async (t) => {
  const app = await start(t, BEN_WEEK);
  await app.submit(BEN);
  await app.answer((await app.links())["Ben/Acme"]);
  app.fail(500);
  await app.change(ANA, "DELETE", "/time-entries/" + entryId(2));
  assert.equal(app.patches.length, 1);
  assert.match(
    await app.status("Ben", "Acme"),
    /Decision recorded, not applied.*confirm/i,
  );
  // The time for Beta comes back and goes away again, and an event comes that changes nothing.
  await app.clock.act("timeEntries.restore", { timeEntryId: entryId(2) });
  assert.deepEqual(Object.keys(await app.links()), ["Ben/Beta"]);
  await app.change(ANA, "DELETE", "/time-entries/" + entryId(2));
  await app.move(0, SITE);
  assert.deepEqual(await app.links(), {});
  assert.equal(app.patches.length, 1);
});

test("An entry event reads the pending list once, and not at all for an entry outside every open period", async (t) => {
  const app = await start(t, [
    ...BEN_WEEK,
    [BEN, SITE, "2026-11-30T09:00:00Z", "2026-11-30T10:00:00Z", "Earlier"],
    [BEN, APP, "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", "Earlier app"],
    [BEN, SITE, "2026-12-14T06:00:00Z", "2026-12-14T07:00:00Z", "Today"],
  ]);
  await app.submit(BEN, "2026-11-30T00:00:00Z");
  await app.submit(BEN);
  assert.equal(await app.reads(() => app.move(5, STUDIO)), 0);
  assert.equal(await app.reads(() => app.move(1, SITE)), 1);
  // Both requests wait for Beta or a manager after Acme approved: one read serves both, for any entry.
  for (const [, link] of (await app.tab()).matchAll(/value="(http[^"]+)"/g))
    if ((await app.open(link)).text.includes("tracked for Acme"))
      await app.answer(link);
  assert.equal(await app.reads(() => app.move(5, SITE)), 1);
});

test("An approval ends each time its time changes, also when the same change comes again", async (t) => {
  const app = await start(t, WEEK);
  await app.submit(BEN);
  /** Approve the time as it is now, make a change, and see the approval end. */
  const ends = async (total: string, change: () => Promise<unknown>) => {
    assert.equal((await app.post("/actions/renew")).status, 200);
    const link = (await app.links())["Ben/Acme"];
    assert.match((await app.open(link)).text, new RegExp(`Total: ${total}`));
    await app.answer(link);
    assert.doesNotMatch(await app.status("Ben", "Acme"), /changed/i);
    await change();
    assert.match(await app.status("Ben", "Acme"), /changed/i, total);
  };
  const until = (end: string) => () =>
    app.change(BEN, "PUT", "/time-entries/" + entryId(1), {
      start: "2026-12-08T09:00:00Z",
      end: `2026-12-08T${end}:00Z`,
      projectId: STUDIO,
      description: "Ben draws",
      billable: true,
    });
  // 2:00 + 3:30, then 2:00 + 4:30 and back, twice.
  for (let round = 0; round < 2; round++) {
    await ends("5:30", until("13:30"));
    await ends("6:30", until("12:30"));
  }
  // Ana, the owner, deletes the entry of 3:30 and restores it, twice.
  for (let round = 0; round < 2; round++) {
    await ends("5:30", () =>
      app.change(ANA, "DELETE", "/time-entries/" + entryId(1)),
    );
    await ends("2:00", () =>
      app.clock.act("timeEntries.restore", { timeEntryId: entryId(1) }),
    );
  }
});
