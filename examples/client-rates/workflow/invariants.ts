import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

const DAY = 86_400_000;
const EVERYBODY = "everybody";
const HAND = "Rates set by hand";
const LOG = "What the add-on changed in Clockify";

interface Rate {
  readonly amount: number;
}
interface Member {
  readonly userId: string;
  readonly hourlyRate?: Rate | null;
  readonly costRate?: Rate | null;
}
interface Project {
  readonly id: string;
  readonly name: string;
  readonly clientId?: string;
  readonly public: boolean;
  readonly billable: boolean;
  readonly archived: boolean;
  readonly hourlyRate?: Rate | null;
  readonly costRate?: Rate | null;
  readonly memberships?: readonly Member[];
}
interface Named {
  readonly id: string;
  readonly name: string;
}

const id = (kind: string, index: number) =>
  `7${kind}`.padEnd(22, "0") + String(index).padStart(2, "0");
const CLIENTS = [id("a", 1), id("a", 2)];
const PEOPLE = [id("b", 1), id("b", 2), id("b", 3)];
/** This person reaches the private project only through the group. */
const IN_GROUP = PEOPLE[2]!;
const GROUP = id("c", 1);
const PRIVATE = id("d", 1);
const PUBLIC = id("d", 2);
const LOOSE = id("d", 3);
const COST = 3_100;

/**
 * What people did in one run: the rates that an admin saved for each client, the rates that somebody set by hand in
 * Clockify, and each project as the last person left it.
 */
interface Run {
  readonly rates: Map<string, number>;
  readonly byHand: Map<string, number>;
  readonly left: Map<string, Project>;
  readonly projects: string[];
  made: number;
}
const runs = new WeakMap<object, Run>();
function run(world: InvariantWorld): Run {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        rates: new Map(),
        byHand: new Map(),
        left: new Map(),
        projects: [PRIVATE, PUBLIC, LOOSE],
        made: 0,
      }),
    );
  return state;
}

const projects = (world: InvariantWorld) =>
  (world.clock.state.projects as Project[]).filter((project) =>
    run(world).projects.includes(project.id),
  );
const project = (world: InvariantWorld, projectId: string) =>
  projects(world).find((row) => row.id === projectId)!;
const memberOf = ({ memberships = [] }: Project, person: string) =>
  memberships.find(({ userId }) => userId === person);
const amountOf = (row: Project, person: string) =>
  (person === EVERYBODY ? row : memberOf(row, person))?.hourlyRate?.amount ?? 0;
const key = (...parts: string[]) => parts.join(" ");
const saved = (world: InvariantWorld, client: string, person: string) =>
  run(world).rates.get(key(client, person)) ?? 0;

/** Remember the project as a person has just left it. */
const leave = (world: InvariantWorld, row: Project) =>
  run(world).left.set(row.id, structuredClone(row));

async function asUser(
  world: InvariantWorld,
  method: string,
  path: string,
  body: unknown,
) {
  const response = await world.userFetch()(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  if (!response.ok)
    throw new Error(
      `${method} ${path} returned ${response.status}: ${await response.text()}`,
    );
  return (await response.json()) as Project;
}

/** A person changes the project in Clockify and keeps the rest of it. */
async function edit(
  world: InvariantWorld,
  projectId: string,
  changes: Record<string, unknown>,
) {
  const { name, public: isPublic, billable } = project(world, projectId);
  const after = await asUser(world, "PUT", `/projects/${projectId}`, {
    name,
    isPublic,
    billable,
    ...changes,
  });
  leave(world, after);
}

/** A press on a button of the page. A page that a fault broke, or an old page, refuses the press. */
async function press(
  world: InvariantWorld,
  path: string,
  body: Record<string, unknown>,
) {
  const response = await world.action(path, body);
  await world.finished("sync");
  return response;
}

async function save(
  world: InvariantWorld,
  client: string,
  person: string,
  amount: number,
) {
  const response = await press(world, "/actions/save", {
    client,
    person,
    rate: amount / 100,
    since: new Date(world.now() - 2 * DAY).toISOString().slice(0, 10),
  });
  if (response.ok) run(world).rates.set(key(client, person), amount);
  world.note(`${client} ${person} ${amount}: ${response.status}`);
}

const pageOf = async (world: InvariantWorld, query = "") => {
  const response = await world.clock.sendComponent(`/components/rates${query}`);
  return { status: response.status, html: await response.text() };
};

/** The rows of one table of the page, cell by cell. */
const rowsOf = (html: string, caption: string) => {
  const table = html
    .split("<table")
    .find((part) => part.includes(`<caption>${caption}</caption>`));
  return [...(table ?? "").matchAll(/<tr>(.*?)<\/tr>/gs)]
    .slice(1)
    .map(([, row]) =>
      [...row!.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(([, cell]) =>
        cell!.replace(/<[^>]+>/g, "").trim(),
      ),
    );
};

/** A person of the suite, by the name on the page. */
const nameOf = (world: InvariantWorld, person: string) =>
  person === EVERYBODY
    ? "Everybody"
    : (world.clock.state.users as Named[]).find((user) => user.id === person)!
        .name;
const money = (world: InvariantWorld, amount: number) =>
  `${(amount / 100).toFixed(2)} ${world.setting.currency}`;

/** The rates that somebody set by hand and that differ from the client's, as the page must list them. */
function toDecide(world: InvariantWorld) {
  return [...run(world).byHand].flatMap(([place, amount]) => {
    const [projectId, person] = place.split(" ") as [string, string];
    const row = project(world, projectId);
    const client = row.clientId ?? "";
    const own = saved(world, client, person);
    const rate = own || saved(world, client, EVERYBODY);
    if (row.archived || !rate || rate === amount) return [];
    const shared = person !== EVERYBODY && !own ? " (for everybody)" : "";
    return [
      [
        row.name,
        nameOf(world, person),
        money(world, amount),
        money(world, rate) + shared,
      ].join(" | "),
    ];
  });
}

/** The client's rate that belongs in a place, or 0. A person who is no member can get none on a private project. */
function belongs(world: InvariantWorld, row: Project, person: string) {
  if (person !== EVERYBODY && !row.public && !memberOf(row, person)) return 0;
  return saved(world, row.clientId ?? "", person);
}

const PLACES = [EVERYBODY, ...PEOPLE];
const pickProject = (world: InvariantWorld) =>
  world.random.pick(projects(world).filter(({ archived }) => !archived))!;
/** An amount that nobody used in this run. */
const amount = (world: InvariantWorld) => 5_000 + 25 * ++run(world).made;

export const invariants = defineInvariants({
  emulator: (_seed, { plan, currency }) => {
    const paid = ["PRO", "ENTERPRISE"].includes(plan);
    const costRate = paid ? { amount: COST, currency } : null;
    const member = (userId: string): Member => ({
      userId,
      hourlyRate: null,
      costRate,
    });
    // In every recording, a user group is a member without rates.
    const group: Member = { userId: GROUP, hourlyRate: null, costRate: null };
    const row = (projectId: string, more: object) => ({
      id: projectId,
      name: `Suite project ${projectId.at(-1)}`,
      clientId: "",
      billable: true,
      public: false,
      archived: false,
      template: false,
      color: "#03A9F4",
      hourlyRate: { amount: 0, currency },
      costRate,
      memberships: [],
      ...more,
    });
    return {
      seed: {
        clients: CLIENTS.map((clientId, index) => ({
          id: clientId,
          name: `Suite client ${index + 1}`,
          archived: false,
        })),
        users: PEOPLE.map((userId, index) => ({
          id: userId,
          name: `Suite person ${index + 1}`,
          email: `suite${index + 1}@example.com`,
          status: "ACTIVE",
          roles: [],
          settings: { weekStart: "MONDAY", timeZone: "UTC" },
          memberships: [
            {
              userId,
              targetId: "000000000000000000000001",
              membershipType: "WORKSPACE",
              membershipStatus: "ACTIVE",
            },
          ],
        })),
        groups: [{ id: GROUP, name: "Suite group", userIds: [IN_GROUP] }],
        projects: [
          row(PRIVATE, {
            clientId: CLIENTS[0],
            memberships: [member(PEOPLE[0]!), group],
          }),
          row(PUBLIC, {
            clientId: CLIENTS[0],
            public: true,
            memberships: [member(PEOPLE[1]!), group],
          }),
          row(LOOSE, { memberships: [member(PEOPLE[0]!)] }),
        ],
      },
    };
  },
  async setup(world) {
    for (const row of projects(world)) leave(world, row);
    await save(world, CLIENTS[0]!, EVERYBODY, amount(world));
  },
  invariants: [
    {
      name: "a rate that somebody set by hand stays until an admin decides",
      description:
        "Each rate that a person set in Clockify still stands there, unless an admin pressed the button for it.",
      immediate: true,
      check(world) {
        const { byHand } = run(world);
        world.compared(byHand.size, "a rate that a person set by hand");
        for (const [place, value] of byHand) {
          const [projectId, person] = place.split(" ") as [string, string];
          const now = amountOf(project(world, projectId), person);
          if (now !== value)
            return `The rate ${value} for ${person} on ${projectId} is now ${now}, and no admin allowed that.`;
        }
      },
    },
    {
      name: "a write of the add-on keeps the rest of the project",
      description:
        "The visibility, the billable flag, the client and every member with their cost rate are as the last person left them. Nobody joins a private project.",
      immediate: true,
      check(world) {
        const { left } = run(world);
        world.compared(left.size, "a project");
        for (const row of projects(world)) {
          const before = left.get(row.id)!;
          for (const field of [
            "name",
            "public",
            "billable",
            "archived",
            "clientId",
          ] as const)
            if (row[field] !== before[field])
              return `${field} of ${row.id} changed from ${String(before[field])} to ${String(row[field])}.`;
          if (row.costRate?.amount !== before.costRate?.amount)
            return `The cost rate of ${row.id} changed.`;
          for (const { userId, costRate } of before.memberships ?? []) {
            const member = memberOf(row, userId);
            if (!member) return `${userId} is out of ${row.id}.`;
            if (member.costRate?.amount !== costRate?.amount)
              return `The cost rate of ${userId} on ${row.id} changed.`;
          }
          const joined = (row.memberships ?? []).find(
            ({ userId }) => !memberOf(before, userId),
          );
          if (joined && !row.public)
            return `${joined.userId} is now a member of the private project ${row.id}.`;
        }
      },
    },
  ],
  settled: [
    {
      name: "every project has the rates of its client, and no other one",
      description:
        "On each active project, the rates of the present client stand for everybody and for single people. Where the client has no rate, none of the add-on's rates is left. Rates set by hand are left out.",
      check(world) {
        const { byHand } = run(world);
        let compared = 0;
        for (const row of projects(world)) {
          if (row.archived) continue;
          for (const person of PLACES) {
            if (byHand.has(key(row.id, person))) continue;
            const expected = belongs(world, row, person);
            const now = amountOf(row, person);
            if (expected) compared++;
            if (now !== expected)
              return `${person} on ${row.id} has ${now}, and the client's rate is ${expected}.`;
          }
        }
        world.compared(
          compared,
          "a rate of a client that belongs on a project",
        );
      },
    },
    {
      name: "the page lists each rate set by hand with both amounts",
      description:
        "The list holds exactly the rates that people set and that differ from the client's rate, each with the client's rate that counts for this person.",
      async check(world) {
        const expected = toDecide(world).sort();
        world.compared(expected.length, "a rate set by hand under a client");
        const { status, html } = await pageOf(world);
        if (status !== 200) return `The page answered ${status}.`;
        const shown = rowsOf(html, HAND)
          .filter(([name]) => name!.startsWith("Suite"))
          .map(([name, , person, now, rate]) =>
            [name, person, now, rate].join(" | "),
          )
          .sort();
        if (shown.join() !== expected.join())
          return `The page lists [${shown.join("; ")}], and people set [${expected.join("; ")}].`;
      },
    },
    {
      name: "the page names everybody whom the add-on made a member",
      description:
        "The log says so for each person who is a member of a project only because the add-on put a rate there.",
      async check(world) {
        const joined = projects(world).flatMap((row) =>
          (row.memberships ?? [])
            .filter(
              ({ userId }) => !memberOf(run(world).left.get(row.id)!, userId),
            )
            .map(
              ({ userId }) =>
                `${row.name} | ${nameOf(world, userId)} (is now a member of the project)`,
            ),
        );
        world.compared(joined.length, "a person whom the add-on made a member");
        const shown = new Set<string>();
        for (let part = 1, last = false; !last; part++) {
          const { status, html } = await pageOf(world, `?log=${part}`);
          if (status !== 200) return `The page answered ${status}.`;
          const rows = rowsOf(html, LOG);
          for (const [, name, person] of rows) shown.add(`${name} | ${person}`);
          last = !rows.length;
        }
        const missing = joined.find((line) => !shown.has(line));
        if (missing) return `The log does not say: ${missing}.`;
      },
    },
  ],
  /** The hourly job repairs what no event reported. */
  async settle(world) {
    for (let run = 0; run < 3; run++) await world.runSchedules();
  },
  steps: [
    {
      name: "an admin saves a rate for everybody or for one person",
      weight: 4,
      async run(world) {
        await save(
          world,
          world.random.pick(CLIENTS)!,
          world.random.pick(PLACES)!,
          amount(world),
        );
      },
    },
    {
      name: "a client's rate passes through the amount that a person set",
      weight: 2,
      async run(world) {
        const place = world.random.pick([...run(world).byHand.keys()]);
        if (!place) return;
        const [projectId, person] = place.split(" ") as [string, string];
        const client = project(world, projectId).clientId;
        if (!client) return;
        await save(world, client, person, run(world).byHand.get(place)!);
        await save(world, client, person, amount(world));
      },
    },
    {
      name: "an admin removes a rate",
      async run(world) {
        const place = world.random.pick([...run(world).rates.keys()]);
        if (!place) return;
        const [client, person] = place.split(" ");
        const response = await press(world, "/actions/remove", {
          client,
          person,
        });
        if (response.ok) run(world).rates.delete(place);
        world.note(`removed ${place}: ${response.status}`);
      },
    },
    {
      name: "a person sets a rate by hand on a project",
      weight: 4,
      async run(world) {
        const { id: projectId, memberships = [] } = pickProject(world);
        const person = world.random.pick([
          EVERYBODY,
          ...memberships
            .map(({ userId }) => userId)
            .filter((userId) => PEOPLE.includes(userId)),
        ])!;
        const value = amount(world);
        run(world).byHand.set(key(projectId, person), value);
        if (person === EVERYBODY)
          await edit(world, projectId, { hourlyRate: { amount: value } });
        else {
          const after = await asUser(
            world,
            "PUT",
            `/projects/${projectId}/users/${person}/hourly-rate`,
            { amount: value },
          );
          leave(world, after);
        }
        world.note(`${person} on ${projectId} by hand: ${value}`);
      },
    },
    {
      name: "an admin decides for one rate or for all",
      weight: 3,
      async run(world) {
        const { html } = await pageOf(world);
        const forms = html
          .split("<form")
          .filter((part) => part.includes('action="/actions/use"'));
        const form = world.random.pick(forms);
        const choice = /value="([0-9a-f]{64})"/.exec(form ?? "")?.[1];
        if (!choice) return;
        const named = /id="use-([0-9a-f]{24})-(\w+)"/.exec(form!);
        const response = await press(world, "/actions/use", { choice });
        world.note(
          `use ${named?.slice(1).join(" ") ?? "all"}: ${response.status}`,
        );
        if (!response.ok) return;
        for (const place of named
          ? [key(named[1]!, named[2]!)]
          : [...run(world).byHand.keys()]) {
          const [projectId, person] = place.split(" ") as [string, string];
          const row = project(world, projectId);
          const client = row?.clientId ?? "";
          const rate =
            saved(world, client, person) || saved(world, client, EVERYBODY);
          if (
            row &&
            !row.archived &&
            rate &&
            rate !== run(world).byHand.get(place)
          )
            run(world).byHand.delete(place);
        }
      },
    },
    {
      name: "a person creates a project for a client, some with a rate",
      weight: 2,
      async run(world) {
        const number = ++run(world).made;
        const value = world.random.chance(0.3) ? amount(world) : 0;
        const created = await asUser(world, "POST", "/projects", {
          name: `Suite project new ${number}`,
          clientId: world.random.pick(CLIENTS),
          isPublic: world.random.chance(0.5),
          billable: true,
          ...(value && { hourlyRate: { amount: value } }),
        });
        run(world).projects.push(created.id);
        if (value) run(world).byHand.set(key(created.id, EVERYBODY), value);
        leave(world, created);
        world.note(`created ${created.id} with the rate ${value}`);
      },
    },
    {
      name: "a person moves a project to another client or to none",
      weight: 3,
      async run(world) {
        const { id: projectId } = pickProject(world);
        const clientId = world.random.pick([...CLIENTS, ""])!;
        await edit(world, projectId, { clientId });
        world.note(`${projectId} moved to ${clientId || "no client"}`);
      },
    },
    {
      name: "a person archives a project or makes it active again",
      async run(world) {
        const { id: projectId, archived } = world.random.pick(projects(world))!;
        await edit(world, projectId, { archived: !archived });
        world.note(`${projectId} archived: ${!archived}`);
      },
    },
    {
      name: "a delivery arrives twice",
      async run(world) {
        world.repeatWebhooks();
        world.note("the next delivery repeats");
      },
    },
  ],
  faults: [
    { kind: "clockify-429", retryAfter: 3 },
    { kind: "proxy-429" },
    { kind: "after-write", operation: "projects.update" },
    { kind: "after-write", operation: "projects.updateUserHourlyRate" },
    { kind: "after-write", operation: "projects.setMembers" },
    { kind: "before-write", operation: "projects.update" },
    { kind: "server-error", operation: "projects.get" },
    { kind: "repeat-page" },
    { kind: "skip-page", operation: "projects.list" },
    { kind: "webhook-lost" },
    { kind: "webhook-repeat" },
  ],
});
