import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HAND,
  LOG,
  MISSING,
  RATES,
  leaves,
  startLab,
  type Project,
} from "./lab.js";

const isWrite = (request: Request) => request.method !== "GET";
const refusal = async (status: number) =>
  Response.json({ code: 501, message: "Access Denied" }, { status });

test("a saved rate goes on every project of the client, also on later ones and on ones that move there", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  const first = await lab.project(acme);
  const elsewhere = await lab.project(other);
  const saved = await lab.save(acme, 60);
  assert.deepEqual(saved, {
    status: 200,
    body: { message: "Saved. The add-on writes to the projects now." },
  });
  assert.equal(lab.rate(first), 6000);
  assert.equal(lab.rate(elsewhere), 0);
  const later = await lab.project(acme);
  assert.equal(lab.rate(later), 6000);
  await lab.edit(elsewhere, { clientId: acme });
  assert.equal(lab.rate(elsewhere), 6000);
  await lab.save(acme, 65);
  assert.deepEqual(
    [first, elsewhere, later].map((id) => lab.rate(id)),
    [6500, 6500, 6500],
  );
});

test("the add-on takes its own rate off when the project leaves the client or an admin removes the rate", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.save(acme, 75, lab.owner);
  await lab.edit(project, { clientId: other });
  assert.deepEqual([lab.rate(project), lab.rate(project, lab.owner)], [0, 0]);
  await lab.edit(project, { clientId: acme });
  assert.deepEqual(
    [lab.rate(project), lab.rate(project, lab.owner)],
    [6000, 7500],
  );
  const removed = await lab.press("/actions/remove", {
    client: acme,
    person: lab.owner,
  });
  assert.equal(
    removed.body.message,
    "Removed. The add-on writes to the projects now.",
  );
  assert.deepEqual(
    [lab.rate(project), lab.rate(project, lab.owner)],
    [6000, 0],
  );
  const again = { client: acme, person: lab.owner };
  assert.equal((await lab.press("/actions/remove", again)).status, 404);
});

test("a rate that a person set stays, and the page shows both amounts until an admin decides", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const one = await lab.project(acme, { name: "One" });
  const two = await lab.project(acme, { name: "Two" });
  await lab.save(acme, 60);
  await lab.edit(one, { hourlyRate: { amount: 7000 } });
  await lab.setRate(two, lab.owner, 9000);
  await lab.save(acme, 61);
  await lab.hour();
  assert.deepEqual([lab.rate(one), lab.rate(two)], [7000, 6100]);
  // For a person without a rate of their own, the client's rate is the one for everybody.
  assert.deepEqual(await lab.rows(HAND), [
    [
      "One",
      "Acme",
      "Everybody",
      "70.00 USD",
      "61.00 USD",
      "Use the client's rate",
    ],
    [
      "Two",
      "Acme",
      "Mock User",
      "90.00 USD",
      "61.00 USD (for everybody)",
      "Use the client's rate",
    ],
  ]);
  assert.equal((await lab.use("use-all")).choice.length, 64);
  const { press } = await lab.use(`use-${one}`);
  assert.equal(
    (await press()).body.message,
    "The client's rate replaces this rate. The add-on writes to the projects now.",
  );
  assert.equal(lab.rate(one), 6100);
  assert.equal(lab.rate(two, lab.owner), 9000);
  // One row needs no button for all.
  await assert.rejects(lab.use("use-all"), /The page has no button use-all/);
  await lab.edit(one, { hourlyRate: { amount: 7100 } });
  await (await lab.use("use-all")).press();
  assert.deepEqual(
    [lab.rate(one), lab.rate(two), lab.rate(two, lab.owner)],
    [6100, 6100, 0],
  );
  assert.deepEqual(await lab.rows(HAND), []);
});

test("a rate that a person set stays theirs while the client's rate passes through the same amount", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  await lab.save(acme, 70);
  assert.deepEqual(await lab.rows(HAND), []);
  await lab.save(acme, 80);
  assert.equal(lab.rate(project), 7000);
  assert.equal((await lab.rows(HAND)).length, 1);
});

test("a rate that a person types into an empty place stays theirs, also after the client's rate was the same", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  const none = await lab.client("None");
  const member = await lab.project(acme, { name: "Member" });
  const whole = await lab.project(other, { name: "Whole" });
  const moved = await lab.project(none, { name: "Moved" });
  await lab.save(acme, 60);
  await lab.setRate(member, lab.owner, 7500);
  await lab.edit(whole, { hourlyRate: { amount: 7000 } });
  await lab.edit(moved, { hourlyRate: { amount: 7000 } });
  // The person creates this one together with its rate.
  const created = await lab.project(other, {
    name: "Created",
    hourlyRate: { amount: 7000 },
  });
  await lab.hour();
  await lab.save(acme, 75, lab.owner);
  await lab.save(other, 70);
  await lab.edit(moved, { clientId: other });
  assert.deepEqual(await lab.rows(HAND), []);
  await lab.save(acme, 80, lab.owner);
  await lab.save(other, 90);
  assert.deepEqual(
    [member, whole, moved, created].map((id) =>
      lab.rate(id, id === member ? lab.owner : undefined),
    ),
    [7500, 7000, 7000, 7000],
  );
  assert.deepEqual(
    (await lab.rows(HAND)).map((row) => [row[0], ...row.slice(3, 5)]),
    [
      ["Created", "70.00 USD", "90.00 USD"],
      ["Member", "75.00 USD", "80.00 USD"],
      ["Moved", "70.00 USD", "90.00 USD"],
      ["Whole", "70.00 USD", "90.00 USD"],
    ],
  );
});

test("a rate that a person types on the first project of a workspace stays theirs", async (t) => {
  const lab = await startLab(t);
  lab.state.projects.splice(0);
  const acme = await lab.client("Acme");
  await lab.save(acme, 60);
  const project = await lab.project(acme, {
    name: "First",
    hourlyRate: { amount: 7000 },
  });
  assert.deepEqual(
    (await lab.rows(HAND)).map(([name]) => name),
    ["First"],
  );
  await lab.save(acme, 70);
  await lab.save(acme, 80);
  assert.equal(lab.rate(project), 7000);
});

test("a rate from before the first comparison is not called a person's, also on an archived project or under a client without a rate", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const none = await lab.client("None");
  const archived = await lab.project(acme, { hourlyRate: { amount: 6000 } });
  const moved = await lab.project(none, { hourlyRate: { amount: 6000 } });
  await lab.edit(archived, { archived: true });
  await lab.save(acme, 60);
  await lab.edit(archived, { archived: false });
  await lab.edit(moved, { clientId: acme });
  await lab.save(acme, 65);
  assert.deepEqual([lab.rate(archived), lab.rate(moved)], [6500, 6500]);
});

test("a write that never arrived does not claim a later rate of a person, also while another project fails", async (t) => {
  let broken = "";
  let refuse = false;
  const lab = await startLab(t, {
    transport: (request, next) =>
      broken && request.url.includes(`/projects/${broken}`)
        ? refusal(403)
        : refuse && isWrite(request)
          ? refusal(500)
          : next(request),
  });
  const acme = await lab.client("Acme");
  const closed = await lab.project(acme);
  const project = await lab.project(acme);
  const archived = await lab.project(acme);
  await lab.save(acme, 60);
  broken = closed;
  refuse = true;
  await lab.save(acme, 65);
  await lab.save(acme, 60);
  await lab.edit(archived, { archived: true });
  refuse = false;
  await lab.clock.advance(2 * 3_600_000);
  await lab.hour();
  await lab.edit(archived, { archived: false, hourlyRate: { amount: 6500 } });
  await lab.edit(project, { hourlyRate: { amount: 6500 } });
  await lab.hour();
  assert.deepEqual([lab.rate(project), lab.rate(archived)], [6500, 6500]);
  assert.equal((await lab.rows(HAND)).length, 2);
});

test("a write that arrives late is the add-on's own, also when an admin went back to the old rate", async (t) => {
  let late: (() => Promise<Response>) | undefined;
  let hold = false;
  const lab = await startLab(t, {
    transport: (request, next) => {
      if (!hold || !isWrite(request)) return next(request);
      hold = false;
      const copy = request.clone();
      late = () => next(copy);
      return refusal(500);
    },
  });
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  hold = true;
  await lab.save(acme, 65);
  await lab.save(acme, 60);
  const arrived = (await (await late!()).json()) as Project;
  assert.equal(arrived.hourlyRate?.amount, 6500);
  await lab.hour();
  assert.equal(lab.rate(project), 6000);
  assert.deepEqual(await lab.rows(HAND), []);
});

test("a new day whose write got lost does not claim a later rate of a person", async (t) => {
  let refuse = false;
  const lab = await startLab(t, {
    transport: (request, next) =>
      refuse && isWrite(request) ? refusal(500) : next(request),
  });
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  refuse = true;
  await lab.save(acme, 60, undefined, "2026-12-10");
  await lab.save(acme, 60);
  refuse = false;
  await lab.clock.advance(2 * 3_600_000);
  await lab.hour();
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  await lab.edit(project, { hourlyRate: { amount: 6000 } });
  await lab.save(acme, 80);
  assert.equal(lab.rate(project), 6000);
  assert.equal((await lab.rows(HAND)).length, 1);
});

test("an old page allows nothing that it did not show", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  const one = await lab.use(`use-${project}`);
  await lab.edit(project, { hourlyRate: { amount: 7100 } });
  const { status, body } = await one.press();
  assert.equal(status, 409);
  assert.equal(
    body.error,
    "The rates have changed since this page was drawn. Refresh the page and look again.",
  );
  assert.equal(lab.rate(project), 7100);
});

test("an allowed change that fails, on a project that then moves, loses no rate of a person", async (t) => {
  let refuse = false;
  const lab = await startLab(t, {
    transport: (request, next) =>
      refuse && isWrite(request) ? refusal(403) : next(request),
  });
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.save(other, 80);
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  refuse = true;
  await (await lab.use(`use-${project}`)).press();
  assert.equal(lab.rate(project), 7000);
  assert.equal(
    (await lab.rows(MISSING))[0]?.[2],
    "Clockify refused it. The add-on tries again within an hour.",
  );
  await lab.edit(project, { clientId: other });
  refuse = false;
  await lab.hour();
  assert.equal(lab.rate(project), 7000, "still the person's rate");
  assert.deepEqual(
    (await lab.rows(HAND)).map((row) => row.slice(3)),
    [["70.00 USD", "80.00 USD", "Use the client's rate"]],
  );
  // Back at the first client, the old permission is over too.
  await lab.edit(project, { clientId: acme });
  await lab.hour();
  assert.equal(lab.rate(project), 7000);
});

test("a permission does not wait for an archived project", async (t) => {
  let refuse = false;
  const lab = await startLab(t, {
    transport: (request, next) =>
      refuse && isWrite(request) ? refusal(500) : next(request),
  });
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.edit(project, { hourlyRate: { amount: 7000 } });
  refuse = true;
  await (await lab.use(`use-${project}`)).press();
  await lab.edit(project, { archived: true });
  refuse = false;
  await lab.save(acme, 60, undefined, "2026-12-15");
  assert.deepEqual(await lab.rows(HAND), []);
  assert.deepEqual(await lab.rows(MISSING), []);
  await lab.edit(project, { archived: false });
  await lab.hour();
  assert.equal(lab.rate(project), 7000);
  assert.equal((await lab.rows(HAND)).length, 1);
});

test("an archived project keeps what it has, and gets the client's rates when it is active again", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.edit(project, { archived: true });
  await lab.save(acme, 65);
  assert.equal(lab.rate(project), 6000);
  await lab.edit(project, { archived: false });
  assert.equal(lab.rate(project), 6500);
});

test("the add-on knows its own rate after a lost answer, and after a write that never arrived", async (t) => {
  for (const kind of [
    "after-write",
    "before-write",
    "disconnect-after-write",
  ]) {
    const lab = await startLab(t);
    const acme = await lab.client("Acme");
    const project = await lab.project(acme);
    await lab.save(acme, 60);
    // The answer and each look for the write fail, so the run ends without knowing.
    lab.clock.inject({
      kind: kind as "after-write",
      operation: "projects.update",
      caller: "addon",
      remaining: 1,
    });
    await lab.save(acme, 65);
    await lab.hour();
    await lab.hour();
    assert.equal(lab.rate(project), 6500, kind);
    assert.deepEqual(await lab.rows(HAND), [], kind);
    await lab.save(acme, 66);
    assert.equal(lab.rate(project), 6600, kind);
    assert.deepEqual(
      (await lab.rows(LOG)).map((row) => row.slice(3, 5)).sort(),
      [
        ["60.00 USD", "65.00 USD"],
        ["65.00 USD", "66.00 USD"],
        ["none", "60.00 USD"],
      ],
      kind,
    );
  }
});

test("a rate that arrived while every answer got lost counts as the add-on's in the next run", async (t) => {
  let down: "no" | "next write" | "yes" = "next write";
  const lab = await startLab(t, {
    transport: async (request, next) => {
      if (down === "yes") return refusal(500);
      const answer = await next(request);
      if (down === "no" || !isWrite(request)) return answer;
      down = "yes";
      return refusal(500);
    },
  });
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  assert.equal(lab.rate(project), 6000, "the write arrived");
  down = "no";
  await lab.edit(project, { clientId: other });
  assert.equal(lab.rate(project), 0, "the add-on takes its own rate off");
  assert.deepEqual(await lab.rows(HAND), []);
  assert.deepEqual(
    (await lab.rows(LOG)).map((row) => row.slice(3, 5)),
    [
      ["60.00 USD", "none"],
      ["none", "60.00 USD"],
    ],
  );
});

test("a rate that a person sets while the add-on waits out a rate limit stays", async (t) => {
  let act: (() => Promise<unknown>) | undefined;
  const lab = await startLab(t, {
    transport: async (request, next) => {
      const answer = await next(request);
      if (answer.status === 429 && act) {
        const change = act;
        act = undefined;
        await change();
      }
      return answer;
    },
  });
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  act = () =>
    lab.user("PUT", `/projects/${project}`, {
      name: "Renamed",
      isPublic: true,
      billable: false,
      hourlyRate: { amount: 7000 },
    });
  lab.clock.inject({
    kind: "clockify-429",
    operation: "projects.update",
    caller: "addon",
    retryAfter: 20,
    remaining: 1,
  });
  await lab.save(acme, 65);
  assert.equal(act, undefined, "the rate limit met the write");
  await lab.hour();
  assert.equal(lab.rate(project), 7000);
  const held = lab.state.projects.find(({ id }) => id === project)!;
  assert.deepEqual(
    [held.name, held.public, held.billable],
    ["Renamed", true, false],
  );
  assert.equal((await lab.rows(HAND)).length, 1);
});

test("a rate that an admin saves while a run writes reaches its projects in the same run", async (t) => {
  let act: (() => Promise<unknown>) | undefined;
  const lab = await startLab(t, {
    transport: async (request, next) => {
      const change = isWrite(request) ? act : undefined;
      if (change) {
        act = undefined;
        await change();
      }
      return next(request);
    },
  });
  const acme = await lab.client("Acme");
  const two = await lab.client("Two");
  await lab.project(acme);
  const project = await lab.project(two);
  let message: unknown;
  act = async () => {
    const answer = await lab.call("/actions/save", {
      method: "POST",
      body: {
        client: two,
        person: "everybody",
        rate: 80,
        since: "2026-12-16",
      },
    });
    message = answer.body.message;
  };
  await lab.save(acme, 60);
  assert.equal(
    message,
    "Saved. A run is open and takes this in, or the next one does within an hour.",
  );
  assert.equal(lab.rate(project), 8000);
});

test("an empty rate is no rate of a person, so the client's rate goes there", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const project = await lab.project(acme);
  await lab.save(acme, 60);
  await lab.edit(project, { hourlyRate: { amount: 0 } });
  assert.equal(lab.rate(project), 6000);
});

test("the day of a rate starts at midnight of the admin who typed it, and Clockify gets it", async (t) => {
  const sent: unknown[] = [];
  const lab = await startLab(t, {
    timeZone: "Asia/Kolkata",
    transport: async (request, next) => {
      if (isWrite(request)) {
        const body = (await request.clone().json()) as Record<string, unknown>;
        sent.push(body.hourlyRate ?? body);
      }
      return next(request);
    },
  });
  const acme = await lab.client("Acme");
  const other = await lab.client("Other");
  const project = await lab.project(acme);
  await lab.save(other, 80, undefined, "2026-12-01");
  await lab.save(acme, 60, undefined, "2026-12-10");
  assert.deepEqual(sent, [{ amount: 6000, since: "2026-12-09T18:30:00Z" }]);
  assert.equal((await lab.rows(RATES))[0]?.[3], "2026-12-10");
  // A change of the day alone goes to Clockify too.
  await lab.save(acme, 60, undefined, "2026-12-12");
  assert.deepEqual(sent.at(-1), {
    amount: 6000,
    since: "2026-12-11T18:30:00Z",
  });
  // The hours before a move belong to the other client.
  await lab.clock.advance(3_600_000);
  await lab.edit(project, { clientId: other });
  const moved = sent.at(-1) as { amount: number; since: string };
  assert.equal(moved.amount, 8000);
  assert.match(moved.since, /^2026-12-16T13:00:\d\dZ$/);
  await lab.save(acme, 75, lab.owner, "2026-12-14");
  await lab.edit(project, { clientId: acme });
  assert.equal(sent.length, 5);
});

test("a rate comes off from the moment when the add-on takes it off", async (t) => {
  const sent: { amount: number; since: string }[] = [];
  const lab = await startLab(t, {
    transport: async (request, next) => {
      if (isWrite(request)) {
        const body = (await request.clone().json()) as Record<string, unknown>;
        sent.push((body.hourlyRate ?? body) as (typeof sent)[number]);
      }
      return next(request);
    },
  });
  const acme = await lab.client("Acme");
  const none = await lab.client("None");
  const project = await lab.project(acme);
  await lab.save(acme, 60, undefined, "2026-12-01");
  await lab.save(acme, 75, lab.owner, "2026-12-01");
  sent.length = 0;
  await lab.clock.advance(3_600_000);
  await lab.press("/actions/remove", { client: acme, person: lab.owner });
  await lab.clock.advance(3_600_000);
  await lab.edit(project, { clientId: none });
  assert.deepEqual(
    sent.map(({ amount, since }) => [amount, since.slice(0, 14)]),
    [
      [0, "2026-12-16T13:"],
      [0, "2026-12-16T14:"],
    ],
  );
});

for (const [ahead, dated] of [
  [240_000, true],
  [30_000, false],
] as const)
  test(`a rate comes off, and the next client's goes on, when the add-on's clock is ${ahead / 1000} s ahead and an answer has ${dated ? "a" : "no"} date`, async (t) => {
    let time = () => Infinity;
    const lab = await startLab(t, {
      transport: async (request, next) => {
        if (isWrite(request)) {
          const body = (await request.clone().json()) as Record<
            string,
            unknown
          >;
          const { since } = (body.hourlyRate ?? body) as { since?: string };
          // Clockify answers so to a rate that counts from the future.
          if (since && Date.parse(since) > time())
            return Response.json(
              { message: "You entered invalid value for field : [since]." },
              { status: 400 },
            );
        }
        const answer = await next(request);
        if (!dated) answer.headers.delete("date");
        else if (time() < Infinity)
          answer.headers.set("date", new Date(time()).toUTCString());
        return answer;
      },
    });
    time = () => lab.clock.now() - ahead;
    const acme = await lab.client("Acme");
    const other = await lab.client("Other");
    const project = await lab.project(acme);
    await lab.save(acme, 60);
    await lab.save(acme, 75, lab.owner);
    await lab.save(other, 80);
    await lab.press("/actions/remove", { client: acme, person: lab.owner });
    assert.deepEqual(
      [lab.rate(project), lab.rate(project, lab.owner)],
      [6000, 0],
    );
    await lab.edit(project, { clientId: other });
    assert.equal(lab.rate(project), 8000);
    assert.deepEqual(await lab.rows(MISSING), []);
  });

test("the typed day reaches Clockify when the amount stands there already, and again after a write that got lost", async (t) => {
  const sent: unknown[] = [];
  let refuse = false;
  const lab = await startLab(t, {
    transport: async (request, next) => {
      if (!isWrite(request)) return next(request);
      const body = (await request.clone().json()) as Record<string, unknown>;
      sent.push(body.hourlyRate);
      return refuse ? refusal(500) : next(request);
    },
  });
  const acme = await lab.client("Acme");
  await lab.project(acme, { hourlyRate: { amount: 6000 } });
  await lab.save(acme, 60, undefined, "2026-12-01");
  const first = { amount: 6000, since: "2026-12-01T00:00:00Z" };
  assert.deepEqual(sent, [first]);
  refuse = true;
  await lab.save(acme, 60, undefined, "2026-12-10");
  assert.equal(
    (await lab.rows(MISSING))[0]?.[2],
    "Clockify did not confirm it. The add-on tries again within an hour.",
  );
  refuse = false;
  sent.length = 0;
  await lab.hour();
  await lab.hour();
  assert.deepEqual(sent, [{ amount: 6000, since: "2026-12-10T00:00:00Z" }]);
  assert.deepEqual(await lab.rows(MISSING), []);
});

test("the form offers every active client and person", async (t) => {
  const lab = await startLab(t);
  const offered = async (field: string) => {
    const page = await lab.clock.sendComponent("/components/rates");
    const html = await page.text();
    assert.match(html, /also time that is on an invoice/);
    return [
      ...html.matchAll(
        new RegExp(`name="${field}" type="radio" value="([^"]+)"`, "g"),
      ),
    ]
      .map(([, value]) => value)
      .sort();
  };
  const last = await lab.client("Zeta");
  const old = await lab.client("Old");
  await lab.user("PUT", `/clients/${old}`, { name: "Old", archived: true });
  const active = lab.state.clients.map(({ id }) => id);
  assert.ok(active.includes(last));
  assert.deepEqual(
    await offered("client"),
    active.filter((id) => id !== old).sort(),
  );
  assert.deepEqual(
    await offered("person"),
    ["everybody", ...lab.state.users.map(({ id }) => id)].sort(),
  );
});

test("the form refuses what cannot be a rate, and says why", async (t) => {
  const lab = await startLab(t);
  const acme = await lab.client("Acme");
  const old = await lab.client("Old");
  await lab.user("PUT", `/clients/${old}`, { name: "Old", archived: true });
  leaves(lab.state.users, lab.other);
  const good = {
    client: acme,
    person: "everybody",
    rate: 60,
    since: "2026-12-16",
  };
  const amounts =
    "Enter an amount from 0.01 to 21474836.47 with at most two decimals.";
  for (const [field, value, message] of [
    [
      "rate",
      0,
      "Clockify reads 0 as no rate. For free work, make the project or the time not billable. To take a rate off, press Remove.",
    ],
    ["rate", -1, amounts],
    ["rate", 12.345, amounts],
    ["rate", 21_474_836.48, amounts],
    ["rate", 0.001, amounts],
    ["since", "2026-12-17", "Choose today or a day before."],
    ["client", "000000000000000000000f0f", "Choose an active client."],
    ["client", old, "Choose an active client."],
    ["person", "000000000000000000000f0f", "Choose a person who works here."],
    ["person", lab.other, "Choose a person who works here."],
  ] as const) {
    const answer = await lab.press("/actions/save", {
      ...good,
      [field]: value,
    });
    assert.ok(answer.status >= 400 && answer.status < 500, String(value));
    assert.equal(answer.body.errors?.[field], message);
  }
  assert.deepEqual(await lab.rows(RATES), []);
  for (const rate of [1.15, 0.01, 21_474_836.47]) {
    assert.equal((await lab.save(acme, rate)).status, 200);
    assert.equal((await lab.rows(RATES))[0]?.[2], `${rate} USD`);
  }
});
