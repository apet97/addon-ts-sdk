import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { TypedOutsideService } from "@apet97/clockify-addon-sdk/define";
import { validateWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import { nameOf } from "../src/lib/people.js";
import { fromForm } from "../src/lib/settings.js";
import { startTwin } from "./twin.js";

const id = (number: number) => number.toString(16).padStart(24, "0");
function person(number: number, name: string, membershipStatus = "ACTIVE") {
  return {
    id: id(number),
    name,
    email: `person${number}@example.com`,
    status: "ACTIVE",
    roles: [],
    memberships: [
      {
        userId: id(number),
        targetId: "000000000000000000000001",
        membershipType: "WORKSPACE",
        membershipStatus,
      },
    ],
    settings: { timeZone: "UTC", weekStart: "MONDAY" },
  };
}

/** The settings page of a workspace with these people, and its Save button. */
async function settings(t: TestContext, users: ReturnType<typeof person>[]) {
  const { clock } = await startTwin(t, { seed: { users } });
  const labels = async () => {
    const response = await clock.sendComponent("/settings", { role: "admin" });
    assert.equal(response.status, 200);
    const html = await response.text();
    return new Map(
      [
        ...html.matchAll(
          /<input[^>]* name="((?:manager|payroll)-[^"]+)"[^>]*>[^<]*(?:<[^>]*>)*([^<]+)/g,
        ),
      ].map(([input, name, label]) => [
        name,
        { label: label?.trim(), ticked: / checked/.test(input) },
      ]),
    );
  };
  return {
    clock,
    labels,
    /** Press Save on the page as it is, after ticking these boxes and clearing those. */
    async save({
      tick = [],
      clear = [],
    }: {
      tick?: string[];
      clear?: string[];
    }) {
      const ticked = [...(await labels())]
        .filter(([name, { ticked }]) => ticked && !clear.includes(name!))
        .map(([name]) => name!);
      const response = await clock.sendFromComponent("/actions/save", {
        method: "POST",
        role: "admin",
        body: {
          destination: [""],
          ...Object.fromEntries(
            [...ticked, ...tick].map((name) => [name, ["true"]]),
          ),
        },
      });
      return ((await response.json()) as { message: string }).message;
    },
  };
}

test("Every active person of a large workspace can get a duty, and nobody who left", async (t) => {
  const people = Array.from({ length: 250 }, (_, index) =>
    person(0xa000 + index, `Person ${index}`),
  );
  const { labels, save } = await settings(t, [
    ...people,
    person(0xb000, "Lee Leaver", "INACTIVE"),
  ]);
  const last = `manager-${people.at(-1)!.id}`;
  const listed = await labels();
  assert.equal(listed.get(last)?.label, "Person 249: manager");
  assert.equal(listed.has(`manager-${id(0xb000)}`), false);

  assert.match(await save({ tick: [last] }), /^Saved 1 managers and 0 /);
  // The next save, for another person, keeps the first duty.
  assert.match(
    await save({ tick: [`payroll-${people[0]!.id}`] }),
    /^Saved 1 managers and 1 /,
  );
});

test("A save keeps the duty of a person who was deactivated, until an admin takes it away", async (t) => {
  const { clock, labels, save } = await settings(t, [
    person(0xa001, "Pat Payroll"),
  ]);
  const duty = `payroll-${id(0xa001)}`;
  await save({ tick: [duty] });
  const pat = (clock.state.users as ReturnType<typeof person>[]).find(
    (user) => user.id === id(0xa001),
  );
  pat!.memberships[0]!.membershipStatus = "INACTIVE";
  assert.deepEqual((await labels()).get(duty), {
    label: "Pat Payroll (not active): payroll",
    ticked: true,
  });
  assert.match(await save({}), / 1 payroll officers\.$/);
  assert.match(await save({ clear: [duty] }), / 0 payroll officers\.$/);
  assert.equal((await labels()).has(duty), false);
});

test("The Payroll page names who did what, also when that person lost the duty and left the workspace", async (t) => {
  const mia = person(0xa001, "Mia Manager");
  const { clock, labels, save } = await settings(t, [mia]);
  const duty = `manager-${mia.id}`;
  await save({ tick: [duty] });
  const prepared = await clock.sendFromComponent("/actions/prepare", {
    method: "POST",
    user: mia.id,
    role: "member",
    body: { period: ["2026-11-23"] },
  });
  assert.equal(prepared.status, 200);
  // Clockify does not list her any more. The settings still name her duty, and the page what she did.
  const users = clock.state.users as ReturnType<typeof person>[];
  users.splice(
    users.findIndex(({ id }) => id === mia.id),
    1,
  );
  assert.equal(
    (await labels()).get(duty)?.label,
    "Mia Manager (not active): manager",
  );
  await save({ clear: [duty] });
  const page = await clock.sendComponent("/components/payroll", {
    role: "member",
  });
  assert.match(
    await page.text(),
    /: week 2026-11-23, prepare by Mia Manager<\/li>/,
  );
});

test("A person whose name no save found is not shown as an ID", () => {
  // Settings of an older version have no names.
  const older = { managers: [id(0xa001)], payroll: [], destination: "" };
  assert.equal(nameOf(older, id(0xa001)), "Someone without a stored name");
});

test("Two people with the same name can be told apart", async (t) => {
  const { labels } = await settings(t, [
    person(0xa001, "Ana Lee"),
    person(0xa002, "Ana Lee"),
  ]);
  const listed = await labels();
  assert.deepEqual(
    [0xa001, 0xa002].map(
      (number) => listed.get(`manager-${id(number)}`)?.label,
    ),
    [
      "Ana Lee (person40961@example.com): manager",
      "Ana Lee (person40962@example.com): manager",
    ],
  );
});

/** `ctx.outside.payroll` as the settings form uses it: the client's own rule for an address. */
const payroll: TypedOutsideService<never> = {
  variables: {},
  problem(address) {
    const checked = validateWebhookUrl(address);
    return checked.ok ? undefined : checked.reason;
  },
  fetch: () => Promise.reject(new Error("The settings form sends nothing.")),
};

test("The settings form keeps the ticked people and refuses an export address that is not https on a public host", () => {
  const read = (values: Readonly<Record<string, unknown>>) =>
    fromForm(values, payroll);
  for (const address of [
    "http://payroll.example.com/batches",
    "https://10.0.0.1/batches",
  ])
    assert.ok("error" in read({ destination: address }), address);
  assert.deepEqual(
    read({
      destination: " https://payroll.example.com/batches ",
      "manager-m": true,
      "payroll-p": true,
      "payroll-q": false,
    }),
    {
      managers: ["m"],
      payroll: ["p"],
      destination: "https://payroll.example.com/batches",
    },
  );
});
