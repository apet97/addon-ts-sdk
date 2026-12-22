import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startTwin } from "./twin.js";

/*
 * Tests of what the README and the spec promise, written without a look at the add-on's code. They press the buttons of
 * the page by their names, and read the rates in Clockify itself. Clockify counts a rate in hundredths, so 60 is 6000.
 */
type Row = Record<string, unknown>;
const MINUTE = 60_000;

const ENTITIES: Row = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** The text that a person reads. */
const plain = (html: string) =>
  html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
      String(ENTITIES[name]),
    )
    .replace(/\s+/g, " ")
    .trim();
const attribute = (tag: string, name: string) => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return found === undefined ? undefined : plain(found);
};

interface Reply {
  readonly status: number;
  /** What the page then says to the person. */
  readonly text: string;
}
/** A page as a person has it open. It stays as it was drawn, also when the calendar or Clockify changes later. */
class Page {
  readonly text: string;
  constructor(
    readonly html: string,
    private readonly send: (path: string, body: Row) => Promise<Reply>,
  ) {
    this.text = plain(html);
  }
  /** The lines of the tables that have all these words. */
  lines(...words: readonly string[]) {
    return [...this.html.matchAll(/<tr\b[\s\S]*?<\/tr>/g)]
      .map(([html]) => ({ html, text: plain(html) }))
      .filter(({ text }) => words.every((word) => text.includes(word)));
  }
  /** One list of the page, by its title. It is empty when the page does not show it. */
  list(title: string) {
    const from = this.html.indexOf(title);
    const html =
      from < 0
        ? ""
        : this.html.slice(
            from,
            this.html.indexOf("</table>", from) + "</table>".length,
          );
    return new Page(html, this.send);
  }
  /** The text of the one line with these words. */
  line(...words: readonly string[]) {
    const found = this.lines(...words);
    assert.equal(
      found.length,
      1,
      `One line has ${words.join(", ")}:\n${this.text}`,
    );
    return found[0]!.text;
  }
  /** Whether the page, or this part of it, has a button whose name starts so. */
  has(button: string, html = this.html) {
    return formsIn(html).some(({ name }) => name.startsWith(button));
  }
  /** Press the button whose name starts so, on the page or on the line with these words. */
  async press(button: string, line: readonly string[] = [], typed: Row = {}) {
    const html = line.length
      ? this.lines(...line)
          .map((row) => row.html)
          .join("")
      : this.html;
    const forms = formsIn(html).filter(({ name }) => name.startsWith(button));
    assert.equal(
      forms.length,
      1,
      `One button "${button}" ${line.join(", ")}:\n${this.text}`,
    );
    const { action, body } = forms[0]!;
    return this.send(action, { ...body, ...typed });
  }
}
/** The forms that act. The page's script sends each field as a list of its values. */
const formsIn = (html: string) =>
  [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].flatMap(
    ([, head = "", inside = ""]) => {
      const action = attribute(head, "action");
      if (!action) return [];
      const body: Record<string, string[]> = {};
      for (const [tag] of inside.matchAll(/<input\b[^>]*>/g)) {
        const name = attribute(tag, "name");
        const box = /type="(checkbox|radio)"/.test(tag);
        if (name && (!box || /\schecked/.test(tag)))
          (body[name] ??= []).push(attribute(tag, "value") ?? "");
      }
      const [, name = ""] =
        /<button type="submit">([\s\S]*?)<\/button>/.exec(inside) ?? [];
      return [{ action, body, name: plain(name) }];
    },
  );

/** The value behind an option that a form shows under this name. */
function option(html: string, field: string, label: string) {
  const list =
    new RegExp(
      `<select\\b[^>]*name="${field}"[^>]*>([\\s\\S]*?)</select>`,
    ).exec(html)?.[1] ?? "";
  const found = [
    ...[
      ...html.matchAll(/<input\b([^>]*)><label\b[^>]*>([\s\S]*?)<\/label>/g),
    ].filter(([, tag = ""]) => attribute(tag, "name") === field),
    ...list.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g),
  ].filter(([, , text = ""]) =>
    plain(text).toLowerCase().startsWith(label.toLowerCase()),
  );
  return found.length ? attribute(found[0]![1]!, "value") : undefined;
}

interface Write {
  readonly path: string;
  readonly body: Row;
}

/** An office with the owner, a member and two clients, Acme and Bolt, that have no project yet. */
async function office(t: TestContext, now = "2026-12-09T10:00:00Z") {
  const net: {
    pass?: (
      request: Request,
      next: (request: Request) => Promise<Response>,
    ) => Promise<Response>;
  } = {};
  /** What the add-on sent to change something in Clockify. */
  const writes: Write[] = [];
  const twin = await startTwin(t, {
    now,
    transport: async (request, next) => {
      if (request.method !== "GET")
        writes.push({
          path: new URL(request.url).pathname,
          body: JSON.parse((await request.clone().text()) || "{}") as Row,
        });
      return (await net.pass?.(request, next)) ?? next(request);
    },
  });
  const { state } = twin.clock;
  const users = state.users as unknown as Row[];
  const [owner, member] = users.map(({ id }) => id as string) as [
    string,
    string,
  ];
  users[0]!.settings = {
    ...(users[0]!.settings as Row),
    timeZone: "Europe/Belgrade",
  };

  /** A person makes or changes something in Clockify, which then tells the add-on. */
  async function clockify(method: string, path: string, body?: Row) {
    const reply = await twin.user(method, path, body);
    assert.ok(
      reply.status < 300,
      `${method} ${path}: ${JSON.stringify(reply.body)}`,
    );
    await settle();
    return reply.body as Row;
  }
  /** Let the add-on finish what it began. */
  const settle = () => twin.advance(2 * MINUTE);
  const client = async (name: string) =>
    (await clockify("POST", "/clients", { name })).id as string;
  const acme = await client("Acme"),
    bolt = await client("Bolt");
  const project = async (
    name: string,
    clientId: string | undefined,
    more: Row = {},
  ) =>
    (
      await clockify("POST", "/projects", {
        name,
        ...(clientId && { clientId }),
        isPublic: true,
        billable: true,
        ...more,
      })
    ).id as string;
  const read = (id: string) =>
    (state.projects as unknown as Row[]).find((row) => row.id === id)!;
  /** A person changes a project in Clockify and leaves the rest of it as it is. */
  async function change(id: string, more: Row) {
    const {
      name,
      clientId,
      billable,
      color,
      note,
      public: isPublic,
      hourlyRate,
    } = read(id);
    await clockify("PUT", `/projects/${id}`, {
      name,
      clientId,
      billable,
      color,
      note,
      isPublic,
      ...(hourlyRate
        ? { hourlyRate: { amount: (hourlyRate as Row).amount } }
        : {}),
      ...more,
    });
  }
  /** The rate that Clockify has for everybody on a project. It reads 0 as no rate. */
  const rate = (id: string) =>
    ((read(id).hourlyRate as Row | null)?.amount as number | undefined) || 0;
  const membership = (id: string, user: string) =>
    (read(id).memberships as Row[]).find(({ userId }) => userId === user);
  /** The rate of one person on a project, 0 for a member without one, and undefined for somebody who is no member. */
  const personal = (id: string, user: string) => {
    const row = membership(id, user);
    return (
      row &&
      (((row.hourlyRate as Row | null)?.amount as number | undefined) || 0)
    );
  };

  /** The rates that the add-on sent since the last look: each amount with the moment from which it counts. */
  function sent() {
    const found: [amount: number, since: string][] = [];
    JSON.stringify(
      writes.splice(0).map(({ body }) => body),
      (_, value: Row | null) => {
        if (typeof value?.amount === "number")
          found.push([value.amount, String(value.since ?? "at once")]);
        return value;
      },
    );
    return found;
  }

  async function send(path: string, body: Row, user = owner): Promise<Reply> {
    const reply = await twin.call(path, { method: "POST", user, body });
    const answer = reply.body as
      { message?: string; error?: unknown; errors?: Row } | undefined;
    await settle();
    return {
      status: reply.status,
      text: [
        answer?.message,
        answer?.error,
        ...Object.values(answer?.errors ?? {}),
      ]
        .filter((part) => typeof part === "string")
        .join(" "),
    };
  }
  async function open(user = owner) {
    const page = await twin.call("/components/rates", { user });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    return new Page(String(page.body), (path, body) => send(path, body, user));
  }
  /** Fill in the form: a client, everybody or a person, an amount and the day from which it counts. */
  async function save(
    who: string,
    rate: string,
    { client = "Acme", since = "2026-12-09", by = owner } = {},
  ) {
    const { html } = await open(by);
    return send(
      "/actions/save",
      {
        client: [option(html, "client", client) ?? client],
        person: [option(html, "person", who) ?? who],
        rate: [rate],
        since: [since],
      },
      by,
    );
  }
  async function saved(...given: Parameters<typeof save>) {
    const { status, text } = await save(...given);
    assert.equal(status, 200, text);
  }
  async function hour() {
    for (const { status, error } of await twin.runSchedules())
      assert.equal(status, "succeeded", error);
    await settle();
  }
  return {
    twin,
    net,
    writes,
    users,
    owner,
    member,
    acme,
    bolt,
    clockify,
    settle,
    client,
    project,
    read,
    change,
    rate,
    membership,
    personal,
    sent,
    send,
    open,
    save,
    saved,
    hour,
  };
}

const EVERYBODY = "Everybody";
const MEMBER = "Other User";

test("The rates of a client stand on each of its projects, for everybody and for one person, and nothing else of a project changes.", async (t) => {
  const o = await office(t);
  const { acme, bolt, owner, member } = o;
  const site = await o.project("Site", acme, {
    billable: false,
    color: "#FF5722",
    note: "Keep me",
  });
  const shop = await o.project("Shop", acme, { isPublic: false });
  const other = await o.project("Else", bolt);
  await o.clockify("PATCH", `/projects/${shop}/memberships`, {
    memberships: [{ userId: owner }, { userId: member }],
  });
  await o.clockify("PUT", `/projects/${shop}/users/${member}/cost-rate`, {
    amount: 2500,
  });
  // The owner has rates of their own on Site, and a user group works there too.
  const group = (await o.clockify("POST", "/user-groups", { name: "Team" }))
    .id as string;
  await o.clockify("PATCH", `/projects/${site}/memberships`, {
    memberships: [{ userId: owner }],
    userGroups: { contains: "CONTAINS", ids: [group], status: "ALL" },
  });
  await o.clockify("PUT", `/projects/${site}/users/${owner}/hourly-rate`, {
    amount: 4400,
  });
  await o.clockify("PUT", `/projects/${site}/users/${owner}/cost-rate`, {
    amount: 2000,
  });
  // The group has a rate too.
  Object.assign(
    (o.read(site).memberships as Row[]).find(
      ({ userId }) => userId === group,
    ) ?? {},
    { hourlyRate: { amount: 5200, currency: "USD" } },
  );
  /** Everything that Clockify answers about a project, but the two rates that the add-on may change. */
  const kept = async (id: string) => {
    const { status, body } = await o.twin.user("GET", `/projects/${id}`);
    assert.equal(status, 200);
    const { hourlyRate, memberships, ...rest } = body as Row;
    void hourlyRate;
    const others = (memberships as Row[]).filter(
      ({ userId }) => userId !== member,
    );
    return { rest, others };
  };
  const before = await Promise.all([site, shop, other].map(kept));
  assert.equal(before[0]!.rest.note, "Keep me");
  assert.match(
    JSON.stringify(before[0]!.others),
    /5200/,
    "The rate of the group is among it.",
  );
  o.sent();

  // The day begins at midnight on the clock of the admin in Belgrade: 23:00 of the day before in UTC.
  await o.saved(EVERYBODY, "60", { since: "2026-12-01" });
  assert.deepEqual(o.sent(), Array(2).fill([6000, "2026-11-30T23:00:00Z"]));
  assert.deepEqual([site, shop, other].map(o.rate), [6000, 6000, 0]);
  await o.saved(MEMBER, "80.5", { since: "2026-12-09" });
  assert.deepEqual(o.sent(), Array(2).fill([8050, "2026-12-08T23:00:00Z"]));
  assert.deepEqual([site, shop, other].map(o.rate), [6000, 6000, 0]);
  // A person's rate needs a membership, and everybody can log time on the public project anyway.
  assert.deepEqual(
    [
      o.personal(site, member),
      o.personal(shop, member),
      o.personal(other, member),
    ],
    [8050, 8050, undefined],
  );
  assert.deepEqual(
    [o.personal(site, owner), o.personal(shop, owner)],
    [4400, 0],
    "Nobody else gets another rate.",
  );

  // A new day with the same amount goes to Clockify too.
  await o.saved(EVERYBODY, "60", { since: "2026-12-05" });
  assert.deepEqual(o.sent(), Array(2).fill([6000, "2026-12-04T23:00:00Z"]));
  assert.deepEqual([site, shop, other].map(o.rate), [6000, 6000, 0]);

  assert.deepEqual(
    await Promise.all([site, shop, other].map(kept)),
    before,
    "Everything else is as it was.",
  );
  assert.equal((o.membership(shop, member)?.costRate as Row).amount, 2500);
  // The log has the membership and the rate in lines of their own.
  const log = (await o.open())
    .list("What the add-on changed in Clockify")
    .lines("Site", MEMBER);
  const joined = "(is now a member of the project)";
  assert.equal(log.filter(({ text }) => text.includes(joined)).length, 1);
  assert.ok(
    log.some(
      ({ text }) => !text.includes(joined) && /none.*\b80\.50?\b/.test(text),
    ),
    log.map(({ text }) => text).join("\n"),
  );
});

test("A new project and one that comes from another client get the client's rate, and one that leaves loses it.", async (t) => {
  const o = await office(t);
  const { acme, bolt, member } = o;
  // Bolt pays in euros, and Acme in the currency of the workspace.
  o.twin.clock.configure({
    currencies: [
      { code: "USD", isDefault: true },
      { code: "EUR", isDefault: false },
    ],
  } as never);
  const { currencies } = (await o.twin.user("GET", "")).body as {
    currencies: Row[];
  };
  await o.clockify("PUT", `/clients/${bolt}`, {
    name: "Bolt",
    currencyId: currencies.find(({ code }) => code === "EUR")!.id,
  });
  const site = await o.project("Site", acme),
    shop = await o.project("Shop", acme),
    other = await o.project("Else", bolt);
  await o.saved(EVERYBODY, "60");
  await o.saved(MEMBER, "80");
  await o.saved(EVERYBODY, "40", { client: "Bolt" });
  assert.deepEqual([site, shop, other].map(o.rate), [6000, 6000, 4000]);
  const clients = (await o.open()).list("Rates of the clients");
  assert.match(clients.line("Acme", EVERYBODY), /\b60\b.*USD|USD.*\b60\b/);
  assert.match(clients.line("Bolt", EVERYBODY), /\b40\b.*EUR|EUR.*\b40\b/);

  const fresh = await o.project("New", acme);
  assert.deepEqual([o.rate(fresh), o.personal(fresh, member)], [6000, 8000]);
  const hand = await o.project("Hand", acme);
  await o.change(hand, { hourlyRate: { amount: 9900 } });
  // Clockify tells the add-on about each move. The rates count from then on, and not from the day of the form.
  const moved = o.twin.now();
  o.sent();
  await o.change(site, { clientId: bolt });
  await o.change(other, { clientId: acme });
  await o.change(shop, { clientId: "" });
  await o.change(hand, { clientId: bolt });
  assert.deepEqual(
    [site, shop, other, hand].map(o.rate),
    [4000, 0, 6000, 9900],
  );
  assert.match(
    (await o.open()).list("Rates set by hand").line("Hand"),
    /\b99\b.*\b40\b|\b40\b.*\b99\b/,
  );
  assert.deepEqual(
    [site, shop, other].map((id) => o.personal(id, member) || 0),
    [0, 0, 8000],
  );
  // Clockify takes whole seconds.
  const since = o.sent().map(([, at]) => Date.parse(at));
  assert.ok(
    since.length &&
      since.every((at) => at > moved - 1000 && at <= o.twin.now()),
    JSON.stringify(since),
  );

  // The clock of the server can be ahead of Clockify's. No rate counts from later than the time of Clockify's last
  // answer. When the answers have no time, it counts from one minute before the server's own clock.
  for (const [behind, dated] of [
    [5 * MINUTE, true],
    [MINUTE, false],
  ] as const) {
    /** How long before its own request each rate counts. */
    const lead: number[] = [];
    o.net.pass = async (request, next) => {
      if (request.method !== "GET")
        JSON.parse(await request.clone().text(), (key, value: unknown) => {
          if (key === "since")
            lead.push(o.twin.now() - Date.parse(String(value)));
          return value;
        });
      const answer = await next(request);
      const headers = new Headers(answer.headers);
      headers.delete("date");
      if (dated)
        headers.set("date", new Date(o.twin.now() - behind).toUTCString());
      return new Response(answer.body, { status: answer.status, headers });
    };
    await o.change(fresh, { clientId: bolt });
    await o.change(fresh, { clientId: acme });
    assert.deepEqual([o.rate(fresh), o.personal(fresh, member)], [6000, 8000]);
    // A few seconds more are fine: the add-on works, and Clockify takes whole seconds.
    assert.ok(
      lead.length &&
        lead.every((time) => time >= behind && time < behind + 10_000),
      `${dated ? "with" : "without"} a time: ${JSON.stringify(lead)}`,
    );
  }
});

test("A rate that a person set stays, whatever comes before or after it, and the page shows it beside the client's rate.", async (t) => {
  const o = await office(t);
  const { acme, member } = o;
  // These rates stood there before the first comparison. One of them is what the client pays later.
  const early = await o.project("Early", acme, {
    hourlyRate: { amount: 9900 },
  });
  const equal = await o.project("Equal", acme, {
    hourlyRate: { amount: 7000 },
  });
  const after = await o.project("After", acme),
    same = await o.project("Same", acme),
    follows = await o.project("Follows", acme);
  await o.saved(EVERYBODY, "60");
  await o.saved(MEMBER, "80");
  assert.deepEqual(
    [early, after, same, follows].map(o.rate),
    [9900, 6000, 6000, 6000],
  );

  await o.change(after, { hourlyRate: { amount: 5000 } });
  // A person sets another rate and then the same one again. It is theirs, although it looks like the client's.
  await o.change(same, { hourlyRate: { amount: 7500 } });
  await o.change(same, { hourlyRate: { amount: 6000 } });
  await o.clockify("PUT", `/projects/${follows}/users/${member}/hourly-rate`, {
    amount: 8800,
  });
  await o.hour();
  assert.deepEqual(
    [early, after, same, follows].map(o.rate),
    [9900, 5000, 6000, 6000],
  );
  assert.equal(o.personal(follows, member), 8800);

  // Somebody creates a project with a rate that equals the client's.
  const born = await o.project("Born", acme, { hourlyRate: { amount: 6000 } });
  await o.hour();

  // The client's rates change, for everybody and for the person, and each event of the past comes again.
  await o.saved(EVERYBODY, "70");
  await o.saved(MEMBER, "85");
  for (const { eventType, requestBody } of [...o.twin.clock.events])
    await o.twin.clock.sendWebhook(eventType, JSON.parse(requestBody));
  await o.settle();
  await o.hour();
  assert.deepEqual(
    [early, after, same, follows].map(o.rate),
    [9900, 5000, 6000, 7000],
  );
  assert.deepEqual(
    [early, after, same, follows].map((id) => o.personal(id, member)),
    [8500, 8500, 8500, 8800],
  );
  // The found rate became the client's when the client's rate became the same.
  assert.equal(o.rate(equal), 7000);
  const page = await o.open();
  const found = "Rates from before the first comparison",
    hand = "Rates set by hand";
  const expected = [
    [found, "Early", "99", "70"],
    [hand, "After", "50", "70"],
    [hand, "Same", "60", "70"],
    [hand, "Born", "60", "70"],
    [hand, "Follows", "88", "85"],
  ];
  for (const [list, name, theirs, ours] of expected as [
    string,
    string,
    string,
    string,
  ][]) {
    const line = page.list(list).line(name);
    assert.match(
      line,
      new RegExp(
        `\\b${theirs}\\b.*\\b${ours}\\b|\\b${ours}\\b.*\\b${theirs}\\b`,
      ),
      list,
    );
  }
  await o.saved(EVERYBODY, "72");
  assert.deepEqual(
    [early, after, same, follows, equal, born].map(o.rate),
    [9900, 5000, 6000, 7200, 7200, 6000],
  );

  // Another workspace has no project yet when an admin saves the first rate.
  const empty = await office(t);
  empty.twin.clock.state.projects.length = 0;
  await empty.saved(EVERYBODY, "60");
  const only = await empty.project("Only", empty.acme, {
    hourlyRate: { amount: 6000 },
  });
  await empty.saved(EVERYBODY, "70");
  assert.equal(empty.rate(only), 6000);
  assert.match(
    (await empty.open()).list(hand).line("Only"),
    /\b60\b.*\b70\b|\b70\b.*\b60\b/,
  );
});

test("An admin gives one hand-made rate or all of them to the client, and only for the two amounts that the page showed.", async (t) => {
  const o = await office(t);
  const { acme, member } = o;
  const names = ["One", "Two", "Three", "Four"];
  const [one, two, three, four] = (await names.reduce(
    async (made, name, index) => [
      ...(await made),
      await o.project(name, acme, {
        hourlyRate: { amount: 9100 + 100 * index },
      }),
    ],
    Promise.resolve([] as string[]),
  )) as [string, string, string, string];
  // The member has no rate of their own at Acme, and somebody gave them one on the project One.
  await o.clockify("PATCH", `/projects/${one}/memberships`, {
    memberships: [{ userId: member }],
  });
  await o.clockify("PUT", `/projects/${one}/users/${member}/hourly-rate`, {
    amount: 3300,
  });
  await o.saved(EVERYBODY, "60");
  const rates = () => [one, two, three, four].map(o.rate);
  assert.deepEqual(rates(), [9100, 9200, 9300, 9400]);

  const use = "Use the client's rate";
  await (await o.open()).press(use, ["Two"]);
  assert.deepEqual(rates(), [9100, 6000, 9300, 9400]);
  const page = await o.open();
  const [newest] = page
    .list("What the add-on changed in Clockify")
    .lines()
    .filter(({ html }) => /<td\b/.test(html));
  assert.match(
    newest?.text ?? "",
    /Two.*\b92\b.*\b60\b/,
    "The log has the rate before and after.",
  );
  assert.match(page.line(MEMBER, "One"), /\(for everybody\)/);
  await page.press(use, [MEMBER, "One"]);
  assert.deepEqual(
    [rates(), o.personal(one, member)],
    [[9100, 6000, 9300, 9400], 0],
    "The person gets the rate for everybody.",
  );

  // A press on a page that is old: first the project's rate changed, then the client's.
  const stale =
    "The rates have changed since this page was drawn. Refresh the page and look again.";
  const old = await o.open();
  await o.change(three, { hourlyRate: { amount: 9800 } });
  assert.equal((await old.press(use, ["Three"])).text, stale);
  const older = await o.open();
  await o.saved(EVERYBODY, "65");
  assert.equal((await older.press(use, ["Four"])).text, stale);
  assert.deepEqual(rates(), [9100, 6500, 9800, 9400]);

  // A permission that Clockify does not take yet ends when the person changes the rate again.
  o.net.pass = async (request, next) =>
    request.method === "GET"
      ? next(request)
      : Response.json({ message: "Service Unavailable" }, { status: 503 });
  await (await o.open()).press(use, ["Four"]);
  assert.match(
    (await o.open()).text,
    /The client's rate comes within an hour\./,
  );
  o.net.pass = undefined;
  await o.change(four, { hourlyRate: { amount: 9700 } });
  await o.hour();
  assert.deepEqual(rates(), [9100, 6500, 9800, 9700]);

  // The button below the list allows all rows.
  const now = await o.open();
  const [all] = formsIn(
    now.html.replace(/<table\b[\s\S]*?<\/table>/g, ""),
  ).filter(({ name }) => /client/i.test(name) && /all/i.test(name));
  assert.ok(all, `A button allows all rows:\n${now.text}`);
  await o.send(all.action, all.body);
  assert.deepEqual(rates(), [6500, 6500, 6500, 6500]);
  await o.saved(EVERYBODY, "66");
  assert.deepEqual(
    rates(),
    [6600, 6600, 6600, 6600],
    "They follow the client now.",
  );
});

test("A change that no event reports is right within an hour: a new project, a move, a new member and a rate by hand.", async (t) => {
  const o = await office(t);
  const { acme, bolt, member } = o;
  const site = await o.project("Site", acme),
    shop = await o.project("Shop", acme),
    other = await o.project("Else", bolt);
  const inside = await o.project("Inside", acme, { isPublic: false });
  await o.saved(EVERYBODY, "60");
  await o.saved(MEMBER, "80");
  await o.saved(EVERYBODY, "40", { client: "Bolt" });
  assert.equal(
    o.personal(inside, member),
    undefined,
    "It makes nobody a member of a private project.",
  );

  // The changes stand in Clockify, and their events got lost.
  const projects = o.twin.clock.state.projects as unknown as Row[];
  const fresh = "0000000000000000000fe501";
  projects.push({
    ...structuredClone(o.read(other)),
    id: fresh,
    name: "New",
    hourlyRate: null,
  });
  Object.assign(o.read(other), { clientId: acme, clientName: "Acme" });
  Object.assign(o.read(site), { clientId: bolt, clientName: "Bolt" });
  o.read(shop).hourlyRate = { amount: 5500, currency: "USD" };
  (o.read(inside).memberships as Row[]).push({
    ...structuredClone(o.membership(other, o.owner)),
    userId: member,
    targetId: inside,
    hourlyRate: null,
  });
  await o.hour();
  assert.deepEqual(
    [fresh, other, site, shop].map(o.rate),
    [4000, 6000, 4000, 5500],
  );
  assert.equal(o.personal(inside, member), 8000);
});

test("After a lost or refused answer the add-on knows its own rates, sends again what did not arrive, and keeps what a person set meanwhile.", async (t) => {
  const o = await office(t);
  const { acme } = o;
  const [stored, missed, person] = [
    await o.project("Stored", acme),
    await o.project("Missed", acme),
    await o.project("Theirs", acme),
  ] as const;
  let trouble = 3;
  o.net.pass = async (request, next) => {
    if (request.method === "GET" || trouble === 0) return next(request);
    trouble--;
    const { pathname } = new URL(request.url);
    if (!pathname.includes(missed)) await next(request);
    // A person sets a rate before the add-on looks again.
    if (pathname.includes(person))
      o.read(person).hourlyRate = { amount: 9900, currency: "USD" };
    throw new TypeError("fetch failed");
  };
  await o.save(EVERYBODY, "60");
  o.net.pass = undefined;
  await o.hour();
  const rates = () => [stored, missed, person].map(o.rate);
  assert.deepEqual(rates(), [6000, 6000, 9900]);
  await o.saved(EVERYBODY, "70");
  assert.deepEqual(rates(), [7000, 7000, 9900]);
  const byHand = async () =>
    (await o.open())
      .list("Rates set by hand")
      .lines()
      .map(({ text }) => /Stored|Missed|Theirs/.exec(text)?.[0])
      .filter(Boolean);
  assert.deepEqual(await byHand(), ["Theirs"]);

  // The next two rates never reach the project Stored. Hours later, a person types the first one of them there.
  o.net.pass = async (request, next) => {
    if (request.method !== "GET" && request.url.includes(stored))
      throw new TypeError("fetch failed");
    return next(request);
  };
  await o.saved(EVERYBODY, "80");
  await o.saved(EVERYBODY, "90");
  for (let n = 0; n < 3; n++) await o.hour();
  assert.deepEqual(rates(), [7000, 9000, 9900]);
  o.net.pass = undefined;
  await o.change(stored, { hourlyRate: { amount: 8000 } });
  await o.hour();
  assert.deepEqual(rates(), [8000, 9000, 9900], "It is the rate of a person.");
  assert.deepEqual((await byHand()).sort(), ["Stored", "Theirs"]);

  await t.test("the rate limit, and two admins at once", async (t) => {
    const o = await office(t);
    const { acme } = o;
    const site = await o.project("Site", acme),
      shop = await o.project("Shop", acme);
    await o.saved(EVERYBODY, "60");
    // Clockify refuses the next write for its rate limit. Before the add-on sends it again, a person types a rate.
    let refused = 0;
    o.net.pass = async (request, next) => {
      if (request.method === "GET" || refused || !request.url.includes(site))
        return next(request);
      refused++;
      o.read(site).hourlyRate = { amount: 9900, currency: "USD" };
      return Response.json(
        { message: "Too many requests" },
        { status: 429, headers: { "retry-after": "1" } },
      );
    };
    await o.saved(EVERYBODY, "70");
    await o.hour();
    assert.deepEqual([refused, o.rate(site), o.rate(shop)], [1, 9900, 7000]);

    // Two admins save at the same moment. Clockify then has the rate that the page shows.
    o.net.pass = undefined;
    await Promise.all([o.saved(EVERYBODY, "75"), o.saved(EVERYBODY, "85")]);
    await o.hour();
    const shown = Number(
      /\b(75|85)\b/.exec(
        (await o.open()).list("Rates of the clients").line("Acme"),
      )?.[1],
    );
    assert.deepEqual([o.rate(site), o.rate(shop)], [9900, 100 * shown]);
  });
});

test("A project that Clockify refuses stops no other one: the page names it, and the next run tries again.", async (t) => {
  const o = await office(t);
  const { acme, member } = o;
  const site = await o.project("Site", acme),
    shop = await o.project("Shop", acme),
    last = await o.project("Kiosk", acme);
  o.net.pass = async (request, next) => {
    if (request.method === "GET") return next(request);
    if (request.url.includes(site))
      return Response.json(
        { message: "Access Denied", code: 403 },
        { status: 403 },
      );
    if (request.url.includes(shop))
      return Response.json(
        { message: "Internal Server Error", code: 500 },
        { status: 500 },
      );
    return next(request);
  };
  await o.saved(EVERYBODY, "60");
  await o.settle();
  assert.deepEqual([site, shop, last].map(o.rate), [0, 0, 6000]);
  const missing = async () =>
    (await o.open()).list("Rates that are missing on a project").text;
  assert.match(await missing(), /Shop.*Site|Site.*Shop/);
  assert.doesNotMatch(await missing(), /Kiosk/);
  o.net.pass = undefined;
  await o.hour();
  assert.deepEqual([site, shop, last].map(o.rate), [6000, 6000, 6000]);
  assert.doesNotMatch(await missing(), /Shop|Site/);

  // Clockify makes the person a member of Kiosk, and refuses the rate.
  o.net.pass = async (request, next) =>
    request.method !== "GET" &&
    request.url.includes(`${last}/users/${member}/hourly-rate`)
      ? Response.json(
          { message: "Internal Server Error", code: 500 },
          { status: 500 },
        )
      : next(request);
  await o.saved(MEMBER, "80");
  assert.deepEqual(
    [o.personal(site, member), o.personal(last, member)],
    [8000, 0],
  );
  assert.match(await missing(), /Kiosk/);
  const log = (await o.open())
    .list("What the add-on changed in Clockify")
    .lines("Kiosk", MEMBER);
  assert.equal(
    log.filter(({ text }) => /\(is now a member of the project\)/.test(text))
      .length,
    1,
    "The person stays a member.",
  );
  o.net.pass = undefined;
  await o.hour();
  assert.equal(o.personal(last, member), 8000);
});

test("Only the owner and the admins open the page and change a rate.", async (t) => {
  const o = await office(t);
  const { acme, member } = o;
  const site = await o.project("Site", acme, { hourlyRate: { amount: 9900 } }),
    shop = await o.project("Shop", acme);
  const admin = o.twin.clock.asRole("admin").userId;
  await o.saved(EVERYBODY, "60");
  const page = await o.open();
  assert.equal(
    (await o.twin.call("/components/rates", { user: member })).status,
    403,
  );
  assert.equal((await o.twin.anonymous("/components/rates")).status, 401);
  const forms = formsIn(page.html);
  assert.deepEqual(
    new Set(forms.map(({ action }) => action)),
    new Set(["/actions/save", "/actions/remove", "/actions/use"]),
  );
  for (const { action, body } of forms)
    assert.equal(
      (
        await o.send(
          action,
          { ...body, client: [acme], rate: ["1"], since: ["2026-12-09"] },
          member,
        )
      ).status,
      403,
      action,
    );
  await o.hour();
  assert.deepEqual([site, shop].map(o.rate), [9900, 6000]);
  // An admin in New York: the day begins there at 5:00 in UTC.
  const user = o.users.find(({ id }) => id === admin)!;
  user.settings = { ...(user.settings as Row), timeZone: "America/New_York" };
  o.sent();
  await o.saved(EVERYBODY, "61", { by: admin, since: "2026-12-08" });
  assert.deepEqual([site, shop].map(o.rate), [9900, 6100]);
  assert.deepEqual(o.sent(), [[6100, "2026-12-08T05:00:00Z"]]);
});

test("Removing a rate takes only the add-on's own rates off, and after a new installation the same rates are its own again.", async (t) => {
  const o = await office(t);
  const { acme, bolt, member } = o;
  const site = await o.project("Site", acme),
    hand = await o.project("Hand", acme, { hourlyRate: { amount: 9900 } });
  const other = await o.project("Else", bolt);
  await o.saved(EVERYBODY, "60");
  await o.saved(MEMBER, "80");
  await o.saved(EVERYBODY, "40", { client: "Bolt" });
  // Clockify reads 0 as no rate, so the add-on fills it.
  await o.change(site, { hourlyRate: { amount: 0 } });
  assert.deepEqual([site, hand].map(o.rate), [6000, 9900]);
  await (await o.open()).press("Remove", ["Acme", EVERYBODY]);
  assert.deepEqual(
    [o.rate(site), o.rate(hand), o.personal(site, member)],
    [0, 9900, 8000],
  );
  await (await o.open()).press("Remove", ["Acme", MEMBER]);
  assert.deepEqual(
    [o.rate(site), o.rate(hand), o.personal(site, member)],
    [0, 9900, 0],
  );

  await o.saved(MEMBER, "80");
  await o.saved(EVERYBODY, "60");
  assert.ok((await o.twin.clock.sendLifecycle("DELETED")).ok);
  await o.settle();
  assert.deepEqual(
    [o.rate(site), o.rate(hand), o.personal(site, member)],
    [6000, 9900, 8000],
    "The rates stay in Clockify.",
  );
  assert.ok((await o.twin.clock.sendLifecycle("INSTALLED")).ok);
  assert.doesNotMatch(
    (await o.open()).text,
    /\b60\b/,
    "The add-on knows nothing of before.",
  );
  o.sent();
  await o.saved(EVERYBODY, "60", { since: "2026-12-07" });
  assert.deepEqual(
    o.sent(),
    [[6000, "2026-12-06T23:00:00Z"]],
    "The day goes to Clockify.",
  );
  await o.saved(MEMBER, "80");
  // Another amount at the other client: the old rate stays until an admin decides.
  await o.saved(EVERYBODY, "45", { client: "Bolt" });
  assert.equal(o.rate(other), 4000);
  await (
    await o.open()
  )
    .list("Rates from before the first comparison")
    .press("Use the client's rate", ["Else"]);
  assert.equal(o.rate(other), 4500);
  await o.saved(EVERYBODY, "70");
  await o.saved(MEMBER, "75");
  assert.deepEqual(
    [o.rate(site), o.rate(hand), o.personal(site, member)],
    [7000, 9900, 7500],
  );
});

test("The form takes an active client and person, an amount with at most two decimals and a day up to today, and says what is wrong.", async (t) => {
  // In Belgrade it is already Thursday 10 December, half past midnight.
  const o = await office(t, "2026-12-09T23:30:00Z");
  const { acme } = o;
  const site = await o.project("Site", acme);
  // The form says at the day which time gets the rate.
  const day = plain(
    /<div data-field="since">[\s\S]*?<\/div>/.exec(
      (await o.open()).html,
    )?.[0] ?? "",
  );
  assert.match(day, /billable time.*invoice.*approval/);
  const gone = await o.client("Gone");
  await o.clockify("PUT", `/clients/${gone}`, { name: "Gone", archived: true });
  const inactive = o.twin.clock.asRole("team_manager").userId;
  (
    o.users.find(({ id }) => id === inactive)!.memberships as Row[]
  )[0]!.membershipStatus = "INACTIVE";
  const wrong: [string, string, { client?: string; since?: string }][] = [
    [EVERYBODY, "0", {}],
    [EVERYBODY, "-5", {}],
    [EVERYBODY, "60.001", {}],
    [EVERYBODY, "21474836.48", {}],
    [EVERYBODY, "", {}],
    [EVERYBODY, "60", { since: "2026-12-11" }],
    [EVERYBODY, "60", { client: gone }],
    [inactive, "60", {}],
  ];
  for (const [who, rate, more] of wrong) {
    const { status, text } = await o.save(who, rate, {
      since: "2026-12-10",
      ...more,
    });
    assert.ok(
      status >= 400 && status < 500 && text,
      `${who} ${rate} ${JSON.stringify(more)}: ${status} ${text}`,
    );
    assert.equal(o.rate(site), 0);
  }
  for (const [rate, cents] of [
    ["0.01", 1],
    ["0.29", 29],
    ["1.15", 115],
    ["19.99", 1999],
    ["21474836.47", 2147483647],
  ] as const) {
    await o.saved(EVERYBODY, rate, { since: "2026-12-10" });
    assert.equal(o.rate(site), cents, rate);
  }
});

test("An archived project keeps its rate until it is active again, a private one takes nobody in, and a public one gets a person back.", async (t) => {
  const o = await office(t);
  const { acme, member } = o;
  const old = await o.project("Old", acme),
    open = await o.project("Open", acme),
    inside = await o.project("Inside", acme, { isPublic: false });
  await o.change(old, { archived: true });
  // The member reaches this private project only through a user group.
  const group = (await o.clockify("POST", "/user-groups", { name: "Team" }))
    .id as string;
  await o.clockify("POST", `/user-groups/${group}/users`, { userId: member });
  const grouped = await o.project("Grouped", acme, { isPublic: false });
  await o.clockify("PATCH", `/projects/${grouped}/memberships`, {
    memberships: [{ userId: o.owner }],
    userGroups: { contains: "CONTAINS", ids: [group], status: "ALL" },
  });
  await o.saved(EVERYBODY, "60");
  await o.saved(MEMBER, "80");
  assert.deepEqual(
    [old, open, inside, grouped].map(o.rate),
    [0, 6000, 6000, 6000],
  );
  assert.deepEqual(
    [old, open, inside, grouped].map((id) => o.personal(id, member)),
    [undefined, 8000, undefined, undefined],
  );
  assert.match(
    (await o.open()).list("Rates that are missing on a project").text,
    /Grouped.*Other User|Other User.*Grouped/,
  );

  await o.change(old, { archived: false });
  assert.deepEqual([o.rate(old), o.personal(old, member)], [6000, 8000]);
  // Somebody takes the person out of the public project.
  await o.clockify("PATCH", `/projects/${open}/memberships`, {
    memberships: [{ userId: o.owner }],
  });
  await o.hour();
  assert.equal(o.personal(open, member), 8000);

  // A person who leaves the company joins no project, and their rate waits for them.
  const status = (value: string) => {
    (
      o.users.find(({ id }) => id === member)!.memberships as Row[]
    )[0]!.membershipStatus = value;
  };
  status("INACTIVE");
  const fresh = await o.project("Fresh", acme);
  await o.hour();
  assert.deepEqual(
    [o.rate(fresh), o.personal(fresh, member)],
    [6000, undefined],
  );
  status("ACTIVE");
  await o.hour();
  assert.equal(o.personal(fresh, member), 8000);
});

test("Each of 230 projects gets the rate, the page shows the hand-made ones 25 at a time, and one button allows them all.", async (t) => {
  const o = await office(t);
  const { acme } = o;
  const first = await o.project("Project 1", acme);
  const projects = o.twin.clock.state.projects as unknown as Row[];
  // Each eighth one has a rate already.
  for (let n = 2; n <= 230; n++)
    projects.push({
      ...structuredClone(o.read(first)),
      id: `0000000000000000000f${String(n).padStart(4, "0")}`,
      name: `Project ${n}`,
      hourlyRate: n % 8 ? null : { amount: 9900, currency: "USD" },
    });
  const ours = projects
    .filter(({ clientId }) => clientId === acme)
    .map(({ id }) => id as string);
  assert.equal(ours.length, 230);
  await o.saved(EVERYBODY, "60");
  await o.hour();
  const count = (amount: number) =>
    ours.filter((id) => o.rate(id) === amount).length;
  assert.deepEqual([count(6000), count(9900)], [202, 28]);
  const page = await o.open();
  const rows = page
    .list("Rates from before the first comparison")
    .lines()
    .filter(({ html }) => page.has("Use the client", html));
  assert.equal(rows.length, 25);
  const [all] = formsIn(
    page.html.replace(/<table\b[\s\S]*?<\/table>/g, ""),
  ).filter(({ name }) => /client/i.test(name) && /all/i.test(name));
  assert.ok(all, page.text);
  await o.send(all.action, all.body);
  await o.hour();
  assert.deepEqual([count(6000), count(9900)], [230, 0]);
});
