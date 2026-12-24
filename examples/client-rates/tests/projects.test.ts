import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  FOUND,
  HAND,
  LOG,
  MISSING,
  RATES,
  leaves,
  startLab,
  type Member,
} from "./lab.js";

const PRIVATE =
  "The person reaches this private project only through a user group. Add the person to the project in Clockify to give them their own rate.";
const ACTIVE = { membershipStatus: "ACTIVE" };
const cost = { amount: 3100, currency: "USD" };

test("a person with a rate becomes a member of a public project, the rest of it stays, and the page says so", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const id = await lab.project(acme, { isPublic: true, name: "Open" });
  const [group] = lab.state.groups;
  const project = lab.state.projects.find((row) => row.id === id)!;
  Object.assign(project, {
    color: "#FF5722",
    note: "Keep me",
    costRate: cost,
    memberships: [
      { userId: lab.owner, ...ACTIVE, hourlyRate: null, costRate: cost },
      { userId: group!.id, ...ACTIVE, hourlyRate: null, costRate: null },
    ],
  });
  const before = structuredClone(project);
  await lab.save(acme, 60);
  await lab.save(acme, 75, lab.other);
  const after = lab.state.projects.find((row) => row.id === id)!;
  const members = (rows: Member[] = []) =>
    new Map(rows.map((row) => [row.userId, row.costRate ?? null]));
  assert.deepEqual(
    members(after.memberships),
    new Map([...members(before.memberships), [lab.other, null]]),
  );
  for (const field of [
    "name",
    "public",
    "billable",
    "color",
    "note",
    "costRate",
    "clientId",
    "archived",
  ])
    assert.deepEqual(after[field], before[field], field);
  assert.equal(lab.rate(id, lab.other), 7500);
  assert.deepEqual(
    (await lab.rows(LOG)).map((row) => row.slice(1, 5)),
    [
      ["Open", "Other User", "none", "75.00 USD"],
      ["Open", "Other User (is now a member of the project)", "none", "none"],
      ["Open", "Everybody", "none", "60.00 USD"],
    ],
  );
});

test("the rate of a new member goes out by itself with the typed day, in the same comparison", async (t) => {
  const sent: unknown[] = [];
  const lab = await startLab(t, {
    transport: async (request, next) => {
      const last = new URL(request.url).pathname.split("/").at(-1);
      if (request.method !== "GET")
        sent.push([last, await request.clone().json()]);
      else if (last === "projects") sent.push("a comparison begins");
      return next(request);
    },
  });
  const acme = await lab.client("Acme");
  await lab.project(acme, { isPublic: true });
  sent.length = 0;
  await lab.save(acme, 75, lab.other, "2026-12-01");
  // The event of the first write starts another comparison, which would add a rate that this one forgot.
  assert.deepEqual(sent.slice(0, 3), [
    "a comparison begins",
    ["memberships", { userIds: [lab.other], remove: false }],
    ["hourly-rate", { amount: 7500, since: "2026-12-01T00:00:00Z" }],
  ]);
  assert.ok(sent.slice(3).every((what) => what === "a comparison begins"));
});

for (const [status, reason] of [
  [403, "Clockify refused it"],
  [500, "Clockify did not confirm it"],
] as const)
  test(`the log names a new member also when Clockify answers the rate with ${status}`, async (t) => {
    let fails = true;
    const lab = await startLab(t, {
      transport: async (request, next) =>
        fails && request.url.endsWith("/hourly-rate")
          ? Response.json({ code: 501, message: "Access Denied" }, { status })
          : next(request),
    });
    const acme = await lab.client("Acme");
    const id = await lab.project(acme, { isPublic: true, name: "Open" });
    await lab.save(acme, 75, lab.other);
    const [missing] = await lab.rows(MISSING);
    assert.deepEqual(missing?.slice(0, 2), ["Open", "Other User"]);
    assert.ok(missing?.[2]?.startsWith(reason), missing?.[2]);
    fails = false;
    await lab.hour();
    assert.equal(lab.rate(id, lab.other), 7500);
    assert.deepEqual(
      (await lab.rows(LOG)).map((row) => row.slice(2, 5)),
      [
        ["Other User", "none", "75.00 USD"],
        ["Other User (is now a member of the project)", "none", "none"],
      ],
    );
  });

for (const arrives of [true, false])
  test(`the log names a new member once when the answer gets lost and the request ${arrives ? "arrived" : "did not arrive"}`, async (t) => {
    let fault = true;
    let down = false;
    const lab = await startLab(t, {
      transport: async (request, next) => {
        const adds = request.url.endsWith("/memberships");
        if (!down && !(fault && adds)) return next(request);
        if (fault && adds) {
          fault = false;
          down = arrives;
          if (arrives) await next(request);
        }
        return Response.json({ code: 500 }, { status: 500 });
      },
    });
    const acme = await lab.client("Acme");
    const id = await lab.project(acme, { isPublic: true, name: "Open" });
    await lab.save(acme, 75, lab.other);
    down = false;
    assert.equal(lab.rate(id, lab.other), 0);
    await lab.hour();
    assert.equal(lab.rate(id, lab.other), 7500);
    assert.deepEqual(
      (await lab.rows(LOG)).map((row) => row.slice(2, 5)),
      [
        ["Other User", "none", "75.00 USD"],
        ["Other User (is now a member of the project)", "none", "none"],
      ],
    );
  });

test("a person who reaches a private project through a group gets no membership, and the page says that the rate is missing", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const reached = await lab.project(acme, { name: "Reached" });
  const closed = await lab.project(acme, { name: "Closed" });
  const [group] = lab.state.groups;
  group!.userIds = [lab.other];
  await lab.user("POST", `/projects/${reached}/memberships`, {
    userIds: [],
    userGroups: { ids: [group!.id], contains: "CONTAINS", status: "ALL" },
    remove: false,
  });
  await lab.save(acme, 75, lab.other);
  for (const id of [reached, closed])
    assert.equal(
      lab.state.projects
        .find((row) => row.id === id)!
        .memberships!.some(({ userId }) => userId === lab.other),
      false,
    );
  assert.deepEqual(await lab.rows(MISSING), [
    ["Reached", "Other User", PRIVATE, "Acme"],
  ]);
  await lab.user("POST", `/projects/${reached}/memberships`, {
    userIds: [lab.other],
    remove: false,
  });
  await lab.hour();
  assert.equal(lab.rate(reached, lab.other), 7500);
  assert.deepEqual(await lab.rows(MISSING), []);
});

test("a project that Clockify does not answer for stops no other one, and the page names it", async (t) => {
  for (const [status, reason] of [
    [
      500,
      "Clockify did not confirm it. The add-on tries again within an hour.",
    ],
    [400, "Clockify refused it. The add-on tries again within an hour."],
    [403, "Clockify refused it. The add-on tries again within an hour."],
  ] as const) {
    let broken = "";
    const lab = await startLab(t, {
      transport: async (request, next) =>
        broken && request.url.includes(`/projects/${broken}`)
          ? Response.json({ code: 501, message: "Access Denied" }, { status })
          : next(request),
    });
    const acme = await lab.client("Acme");
    const ids: string[] = [];
    for (const name of ["First", "Second", "Third"])
      ids.push(await lab.project(acme, { name }));
    broken = ids[0]!;
    await lab.save(acme, 60);
    assert.deepEqual(
      ids.map((id) => lab.rate(id)),
      [0, 6000, 6000],
    );
    assert.deepEqual(await lab.rows(MISSING), [
      ["First", "Everybody", reason, "Acme"],
    ]);
    const page = await lab.clock.sendComponent("/components/rates");
    assert.match(await page.text(), /It did not reach every project\./);
    broken = "";
    await lab.hour();
    assert.equal(lab.rate(ids[0]!), 6000);
    assert.deepEqual(await lab.rows(MISSING), []);
  }
});

test("amounts have the currency of the client", async (t) => {
  const lab = await startLab(t);
  lab.clock.configure({
    currencies: [{ code: "USD", isDefault: true }, { code: "EUR" }],
  });
  const acme = await lab.client("Acme");
  const berlin = await lab.client("Berlin");
  const { currencies } = lab.clock.environment();
  lab.state.clients.find(({ id }) => id === berlin)!.currencyId =
    currencies.find(({ code }) => code === "EUR")!.id;
  const project = await lab.project(berlin);
  await lab.save(acme, 50);
  await lab.save(berlin, 60);
  await lab.edit(project, { clientId: acme });
  assert.deepEqual(
    (await lab.rows(LOG)).map((row) => row.slice(3, 5)),
    [
      ["60.00 EUR", "50.00 USD"],
      ["none", "60.00 EUR"],
    ],
  );
  await lab.edit(project, { clientId: berlin });
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  assert.deepEqual((await lab.rows(HAND))[0]?.slice(3, 5), [
    "70.00 EUR",
    "60.00 EUR",
  ]);
  assert.deepEqual(
    (await lab.rows(RATES)).map((row) => row[2]),
    ["50.00 USD", "60.00 EUR"],
  );
});

test("after a new installation the add-on's old rates are its own again", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.save(acme, 75, lab.owner);
  await lab.clock.sendLifecycle("DELETED");
  await lab.clock.sendLifecycle("INSTALLED");
  assert.deepEqual(await lab.rows(RATES), []);
  await lab.save(acme, 60);
  await lab.save(acme, 75, lab.owner);
  assert.deepEqual(await lab.rows(HAND), []);
  await lab.save(acme, 65);
  await lab.save(acme, 80, lab.owner);
  assert.deepEqual(
    [lab.rate(project), lab.rate(project, lab.owner)],
    [6500, 8000],
  );
  assert.deepEqual(await lab.rows(HAND), []);
});

test("after a new installation an old rate that differs from the client's is not listed as set by hand", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme, { name: "Old" });
  const typed = await lab.project(acme, { name: "Typed" });
  await lab.save(acme, 60);
  await lab.clock.sendLifecycle("DELETED");
  await lab.clock.sendLifecycle("INSTALLED");
  await lab.save(acme, 65);
  await lab.edit(typed, { hourlyRate: { amount: 7000 } });
  assert.equal(lab.rate(project), 6000);
  const row = ["60.00 USD", "65.00 USD", "Use the client's rate"];
  assert.deepEqual(await lab.rows(FOUND), [
    ["Old", "Acme", "Everybody", ...row],
  ]);
  assert.deepEqual(
    (await lab.rows(HAND)).map(([name]) => name),
    ["Typed"],
  );
  await (await lab.use("use-all")).press();
  assert.deepEqual([lab.rate(project), lab.rate(typed)], [6500, 6500]);
  const page = await lab.clock.sendComponent("/components/rates");
  const empty = (await page.text()).match(/No rate that a person set differs/g);
  assert.equal(empty?.length, 1, "only the list of hand-made rates says so");
});

test("a rate that stood on the project before counts as a person's, while it differs from the client's", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme, { hourlyRate: { amount: 9000 } });
  await lab.save(acme, 60);
  assert.equal(lab.rate(project), 9000);
  assert.equal((await lab.rows(FOUND)).length, 1);
  await lab.save(acme, 90);
  await lab.save(acme, 95);
  assert.equal(lab.rate(project), 9500);
});

test("a person who left is made a member of no project", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  await lab.save(acme, 75, lab.other);
  leaves(lab.state.users, lab.other);
  const project = await lab.project(acme, { isPublic: true });
  assert.equal(lab.rate(project, lab.other), 0);
  assert.deepEqual(await lab.rows(MISSING), []);
});

test("a removed rate comes off also for a person who left", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme, { isPublic: true });
  await lab.save(acme, 75, lab.other);
  assert.equal(lab.rate(project, lab.other), 7500);
  leaves(lab.state.users, lab.other);
  await lab.press("/actions/remove", { client: acme, person: lab.other });
  assert.equal(lab.rate(project, lab.other), 0);
});

test("the hourly run reads one list of projects, and no project where nothing is to do", async (t) => {
  const read: string[] = [];
  const lab = await startLab(t, {
    transport: async (request, next) => {
      const { pathname } = new URL(request.url);
      if (pathname.includes("/projects")) read.push(pathname);
      return next(request);
    },
  });
  const acme = await lab.client("Acme");
  await lab.project(acme);
  await lab.save(acme, 60);
  read.length = 0;
  await lab.hour();
  assert.equal(read.length, 1);
  assert.match(read[0]!, /\/projects$/);
});

test("a deleted project or client leaves the page, and a project that a list misses stays", async (t) => {
  let missed = "";
  const lab = await startLab(t, {
    transport: async (request, next) => {
      const answer = await next(request);
      if (!missed || !/\/projects\?/.test(request.url)) return answer;
      const rows = (await answer.json()) as { id: string }[];
      return Response.json(
        rows.filter(({ id }) => id !== missed),
        { headers: answer.headers },
      );
    },
  });
  const acme = await lab.client("Acme");
  const gone = await lab.project(acme, { name: "Gone" });
  const kept = await lab.project(acme, { name: "Kept" });
  await lab.save(acme, 60);
  for (const id of [gone, kept])
    await lab.edit(id, { hourlyRate: { amount: 7000 } });
  await lab.user("PUT", `/projects/${gone}`, {
    name: "Gone",
    isPublic: false,
    archived: true,
  });
  await lab.done();
  assert.equal((await lab.user("DELETE", `/projects/${gone}`)).status, 200);
  await lab.done();
  const known = await lab.db!.run(sql("SELECT name FROM known_projects"));
  assert.ok(!known.some(({ name }) => name === "Gone"));
  assert.deepEqual(
    (await lab.rows(HAND)).map(([name]) => name),
    ["Kept"],
  );
  missed = kept;
  await lab.hour();
  assert.equal((await lab.rows(HAND)).length, 1);
  missed = "";
  await lab.edit(kept, { clientId: "" });
  await lab.user("PUT", `/clients/${acme}`, { name: "Acme", archived: true });
  assert.equal((await lab.user("DELETE", `/clients/${acme}`)).status, 200);
  await lab.done();
  assert.deepEqual(await lab.rows(RATES), []);
});

test("the page shows no ID for a client that is deleted and a person who is gone, before the next comparison", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  await lab.save(acme, 60, lab.other);
  const { clients, users } = lab.state;
  clients.splice(
    clients.findIndex(({ id }) => id === acme),
    1,
  );
  users.splice(
    users.findIndex(({ id }) => id === lab.other),
    1,
  );
  assert.deepEqual(
    (await lab.rows(RATES)).map((cells) => cells.slice(0, 2)),
    [["A deleted client", "Someone who left the workspace"]],
  );
});

test("every project of a long list gets the rate, and the page shows each one in parts", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const model = lab.state.projects.find(({ id }) => id !== "")!;
  for (let index = 0; index < 230; index++)
    lab.state.projects.push({
      ...structuredClone(model),
      id: `6${String(index).padStart(23, "0")}`,
      name: `Long ${String(index).padStart(3, "0")}`,
      clientId: acme,
      archived: false,
      hourlyRate: index < 30 ? { amount: 9000, currency: "USD" } : null,
      memberships: [],
    });
  await lab.save(acme, 60);
  const amounts = lab.state.projects
    .filter(({ name }) => name.startsWith("Long"))
    .map(({ hourlyRate }) => hourlyRate?.amount);
  assert.equal(amounts.filter((amount) => amount === 6000).length, 200);
  assert.equal((await lab.rows(FOUND)).length, 25);
  const page = await lab.clock.sendComponent("/components/rates?found=2");
  const html = await page.text();
  assert.match(html, /Long 029/);
  assert.match(html, /Page 2 of 2, 30 rows/);
  assert.match(html, /Use the client&#39;s rate for all 30/);
  await (await lab.use("use-all")).press();
  assert.ok(
    lab.state.projects
      .filter(({ name }) => name.startsWith("Long"))
      .every(({ hourlyRate }) => hourlyRate?.amount === 6000),
  );
});

test("names are text on the page", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme, { hourlyRate: { amount: 7000 } });
  // Clockify refuses such a name in a create and in an update, so the records have it already.
  lab.state.clients.find(({ id }) => id === acme)!.name = '<b>Acme</b> & "Co"';
  lab.state.projects.find(({ id }) => id === project)!.name = "<img src=x>";
  await lab.save(acme, 60);
  const page = await lab.clock.sendComponent("/components/rates");
  const html = await page.text();
  assert.ok(!html.includes("<img") && !html.includes("<b>Acme"));
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /&lt;b&gt;Acme&lt;\/b&gt;/);
});

test("a removal leaves no row, and the rates stay in Clockify", async (t) => {
  let refuse = false;
  const lab = await startLab(t, {
    transport: async (request, next) =>
      refuse && request.method !== "GET"
        ? Response.json({ message: "Access Denied" }, { status: 403 })
        : next(request),
  });
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  refuse = true;
  await lab.save(acme, 75, lab.owner);
  const count = async (name: string) =>
    (await lab.db!.run(sql(`SELECT * FROM ${name}`))).length;
  const tables = [
    "client_rates",
    "known_projects",
    "fields",
    "changes",
    "gaps",
    "runs",
  ];
  for (const name of tables) assert.ok(await count(name), name);
  await lab.clock.sendLifecycle("DELETED");
  for (const name of tables) assert.equal(await count(name), 0, name);
  assert.equal(lab.rate(project), 7000);
});

test("a project that gets its first client gives the typed day also to its earlier hours", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  await lab.save(acme, 60, undefined, "2026-12-01");
  const late = await lab.project("");
  const left = await lab.project(other);
  await lab.edit(left, { clientId: "" });
  await lab.clock.advance(3_600_000);
  await lab.edit(late, { clientId: acme });
  await lab.edit(left, { clientId: acme });
  /** The day of the last write to each project. */
  const days = async () =>
    Object.fromEntries(
      (await lab.rows(LOG)).reverse().map((row) => [row[1], row[5]] as const),
    );
  const names = [late, left].map(
    (id) => lab.state.projects.find((project) => project.id === id)!.name,
  );
  const [first, second] = names as [string, string];
  assert.deepEqual(await days(), {
    [first]: "2026-12-01",
    // The hours before the project left the other client stay that client's.
    [second]: "2026-12-16",
  });
  await lab.save(acme, 70, undefined, "2026-12-02");
  assert.deepEqual(await days(), {
    [first]: "2026-12-02",
    [second]: "2026-12-16",
  });
});

test("an allowed rate of a person who left waits, and the page and the answer say so", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const id = await lab.project(acme, { name: "Open", isPublic: true });
  await lab.save(acme, 80, lab.other);
  await lab.setRate(id, lab.other, 9000);
  await lab.hour();
  leaves(lab.state.users, lab.other);
  const button = await lab.use(`use-${id}-${lab.other}`);
  assert.equal(
    (await button.press()).body.message,
    "The client's rate replaces this rate. The add-on writes to the projects now. For a person who left, it waits until they are active again.",
  );
  await lab.hour();
  assert.equal(lab.rate(id, lab.other), 9000);
  assert.equal(
    (await lab.rows(HAND))[0]?.[5],
    "The client's rate waits until the person is active again.",
  );
});

test("the log and the missing rates tell projects with the same name of two clients apart", async (t) => {
  let refused = "";
  const lab = await startLab(t, {
    transport: async (request, next) =>
      refused && request.method === "PUT" && request.url.includes(refused)
        ? Response.json({ message: "No.", code: 501 }, { status: 400 })
        : next(request),
  });
  const acme = await lab.client("Acme");
  const beta = await lab.client("Beta");
  const site = await lab.project(acme, { name: "Website" });
  refused = await lab.project(beta, { name: "Website" });
  await lab.save(acme, 60);
  await lab.save(beta, 90);
  assert.deepEqual(
    (await lab.rows(MISSING)).map(([name, , , client]) => [name, client]),
    [["Website", "Beta"]],
  );
  refused = "";
  await lab.hour();
  const clients = async () =>
    (await lab.rows(LOG)).map((row) => [row[1], row[4], row[6]]);
  assert.deepEqual(await clients(), [
    ["Website", "90.00 USD", "Beta"],
    ["Website", "60.00 USD", "Acme"],
  ]);
  await lab.edit(site, { clientId: "" });
  assert.deepEqual((await clients())[0], ["Website", "none", "none"]);
});
