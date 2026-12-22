/**
 * What the approval must be right about, checked with checkInvariants of @apet97/clockify-addon-sdk/testing against
 * the Clockify twin. A person submits a timesheet with time for two clients, changes it, withdraws it and submits it
 * again, and the approvers open their links and decide, also with an old page or a used link. The add-on may approve
 * the timesheet in Clockify only when each client approved exactly what the timesheet holds at that moment.
 */
import { LINK_HEADER } from "@apet97/clockify-addon-sdk/define";
import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import type { AddonEmulator } from "@apet97/clockify115-testkit/addon";
import {
  approvalsStandIn,
  type ApprovalsStandIn,
  type StandInApproval,
} from "./approvals-stand-in.js";
import { ACME, BETA } from "./lab.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PROJECTS = [
  { id: "00000000000000000000a001", client: ACME, clientName: "Acme" },
  { id: "00000000000000000000a002", client: BETA, clientName: "Beta" },
  { id: "00000000000000000000a003", client: "", clientName: "" },
] as const;
const ORIGIN = /value="(https?:\/\/[^"/]+)[^"]*\/links\/review#link=([^"]+)"/g;

interface Entry {
  readonly id: string;
  readonly userId: string;
  readonly projectId: string;
  readonly timeInterval: { start: string; end: string; duration: string };
}

/** What the people of one run did, and what the add-on did wrong. */
interface Run {
  readonly standIn: ApprovalsStandIn;
  readonly request: StandInApproval;
  /** What each client's approver saw and decided on the current submission, by client ID. */
  readonly approved: Map<string, string>;
  rejected: boolean;
  readonly used: string[];
  readonly wrong: string[];
  made: number;
}
const runs = new WeakMap<object, Run>();

const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries as Entry[];
/** What the timesheet holds: the finished entries of its owner that start in its week. */
const sheetOf = (world: InvariantWorld) => {
  const { owner, dateRange } = runOf(world).request;
  const [first, last] = [dateRange.start, dateRange.end].map((at) =>
    Date.parse(at),
  );
  return entriesOf(world).filter(({ userId, timeInterval: { start, end } }) => {
    const began = Date.parse(start);
    return userId === owner.userId && end && began >= first! && began <= last!;
  });
};
/** The client that an entry is for. An entry without a project is for none. */
const clientOf = ({ projectId }: Entry) =>
  PROJECTS.find(({ id }) => id === projectId)?.client ?? "";
/** All that one client's approver decides on. */
const partOf = (world: InvariantWorld, client: string) =>
  JSON.stringify(
    sheetOf(world)
      .filter((entry) => clientOf(entry) === client)
      .map(({ id, timeInterval }) => [
        id,
        timeInterval.start,
        timeInterval.end,
      ]),
  );

function runOf(world: InvariantWorld): Run {
  const known = runs.get(world.clock);
  if (known) return known;
  const run: Run = {
    standIn: approvalsStandIn(world.clock as unknown as AddonEmulator),
    request: (world.clock.state.approvals as StandInApproval[])[0]!,
    approved: new Map(),
    rejected: false,
    used: [],
    wrong: [],
    made: 0,
  };
  run.standIn.interrupt = () => {
    const { body } = run.standIn.patches.at(-1)!;
    if ((body as { state?: unknown }).state === "REJECTED") {
      if (!run.rejected)
        run.wrong.push("The add-on rejected a timesheet that nobody rejected.");
      return;
    }
    for (const client of new Set(sheetOf(world).map(clientOf)))
      if (!client || run.approved.get(client) !== partOf(world, client))
        run.wrong.push(
          `The add-on approved the timesheet, but ${client || "nobody"} approved ${run.approved.get(client)} and it holds ${partOf(world, client)}.`,
        );
  };
  runs.set(world.clock, run);
  return run;
}

async function deliver(world: InvariantWorld, event: string, payload: object) {
  const { status } = await world.clock.sendWebhook(event, payload);
  world.note(`${event}: ${status}`);
}

/** Tell the add-on about the timesheet as it is now. */
function tell(world: InvariantWorld, event: string) {
  const { request } = runOf(world);
  const { owner, ...rest } = request as StandInApproval & {
    owner: { userName: string; timeZone: string; startOfWeek: string };
  };
  return deliver(world, event, {
    ...rest,
    workspaceId: world.workspaceId,
    owner: { ...owner, timezone: owner.timeZone },
  });
}

/** Change the status of the timesheet as Clockify does, and tell the add-on. */
function move(world: InvariantWorld, state: string, event: string) {
  const { request } = runOf(world);
  request.status = {
    ...request.status,
    state,
    updatedAt: new Date(world.now()).toISOString(),
  };
  return tell(world, event);
}

function submit(world: InvariantWorld, event: string) {
  const run = runOf(world);
  run.approved.clear();
  run.rejected = false;
  return move(world, "PENDING", event);
}

const isPending = (world: InvariantWorld) =>
  runOf(world).request.status.state === "PENDING";

function add(world: InvariantWorld, projectId: string) {
  const run = runOf(world);
  const start =
    Date.parse(run.request.dateRange.start) + (1 + run.made) * 2 * HOUR;
  const entry = {
    id: (0xe00 + run.made++).toString(16).padStart(24, "0"),
    description: "Work",
    userId: run.request.owner.userId,
    projectId,
    billable: true,
    timeInterval: {
      start: new Date(start).toISOString(),
      end: new Date(start + HOUR).toISOString(),
      duration: "PT1H",
    },
  };
  entriesOf(world).push(entry);
  return entry;
}

const told = (world: InvariantWorld, event: string, entry: Entry) =>
  deliver(world, event, {
    ...entry,
    workspaceId: world.workspaceId,
    isLocked: false,
    hourlyRate: null,
    costRate: null,
    customFieldValues: [],
  });

async function save(world: InvariantWorld, beta: string) {
  const saved = await world.action("/actions/save", {
    [`client-${ACME}`]: "Jane Doe",
    [`client-${BETA}`]: beta,
  });
  if (saved.status !== 200)
    throw new Error(
      `The settings answered ${saved.status}: ${await saved.text()}`,
    );
}

async function page(world: InvariantWorld) {
  const response = await world.clock.sendComponent("/components/reviews");
  const html = await response.text();
  if (response.status !== 200)
    throw new Error(`The page returned ${response.status}: ${html}`);
  return html;
}

/** Send a request as the script of the link page does. */
const open = (
  world: InvariantWorld,
  origin: string,
  link: string,
  body?: object,
) =>
  world.app.fetchHandler(
    new Request(`${origin}/links/review`, {
      headers: {
        [LINK_HEADER]: decodeURIComponent(link),
        ...(body && { origin, "content-type": "application/json" }),
      },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    }),
  );

/** An approver opens one of the links and decides on what it shows. */
async function decide(world: InvariantWorld, approve: boolean) {
  const run = runOf(world);
  const links = [...(await page(world)).matchAll(ORIGIN)];
  const [, origin, link] = world.random.pick(links) ?? [];
  if (!origin || !link) return;
  const viewed = await open(world, origin, link);
  const text = await viewed.text();
  world.note(`the link answers ${viewed.status}`);
  if (viewed.status !== 200) return;
  const client = text.includes("Project 1") ? ACME : BETA;
  const seen = partOf(world, client);
  // Sometimes the timesheet changes while the page is open.
  const entry = sheetOf(world).find((item) => clientOf(item) === client);
  if (entry && world.random.chance(0.2)) {
    entry.timeInterval.end = new Date(
      Date.parse(entry.timeInterval.end) + 60_000,
    ).toISOString();
    await told(world, "TIME_ENTRY_UPDATED", entry);
  }
  const before = [run.approved.get(client), run.rejected] as const;
  if (approve) run.approved.set(client, seen);
  else run.rejected = true;
  const decided = await open(world, origin, link, {
    decision: approve ? "Approve" : "Reject",
    note: "Checked.",
  });
  world.note(`${approve ? "approve" : "reject"}: ${decided.status}`);
  if (decided.status === 200) run.used.push(`${origin} ${link}`);
  else {
    if (before[0] === undefined) run.approved.delete(client);
    else run.approved.set(client, before[0]);
    run.rejected = before[1];
  }
}

export const approvalInvariants = defineInvariants({
  emulator: {
    // The stand-in answers the requests about approvals that the twin has no recording for.
    decisions: "recorded",
    seed: {
      clients: [
        { id: ACME, name: "Acme" },
        { id: BETA, name: "Beta" },
      ],
      projects: PROJECTS.map(({ id, client, clientName }) => ({
        id,
        name: `Project ${id.at(-1)}`,
        clientId: client,
        clientName,
        color: "#03a9f4",
        archived: false,
        public: true,
      })),
      entries: [],
    },
  },
  transport: (request, _next, world) => runOf(world).standIn.fetch(request),
  async setup(world) {
    // The twin has entries of its own, on projects without a client.
    const entries = world.clock.state.entries as { id: string }[];
    entries.splice(
      0,
      Infinity,
      ...entries.filter(({ id }) => world.everyday(id)),
    );
    await save(world, "Bob Roe");
    add(world, PROJECTS[0].id);
    add(world, PROJECTS[1].id);
    await submit(world, "NEW_APPROVAL_REQUEST");
  },
  steps: [
    {
      name: "an approver opens a link and decides",
      weight: 6,
      run: (world) => decide(world, world.random.chance(0.8)),
    },
    {
      name: "the person changes a submitted entry",
      weight: 2,
      run(world) {
        const entry = world.random.pick(sheetOf(world));
        if (!entry) return;
        entry.timeInterval.end = new Date(
          Date.parse(entry.timeInterval.end) + 60_000,
        ).toISOString();
        return told(world, "TIME_ENTRY_UPDATED", entry);
      },
    },
    {
      name: "the person adds an entry",
      run(world) {
        const { id } = world.random.pick(PROJECTS)!;
        return told(world, "NEW_TIME_ENTRY", add(world, id));
      },
    },
    {
      name: "the person deletes an entry",
      run(world) {
        const entry = world.random.pick(sheetOf(world));
        if (!entry) return;
        const entries = entriesOf(world);
        entries.splice(entries.indexOf(entry), 1);
        return told(world, "TIME_ENTRY_DELETED", entry);
      },
    },
    {
      // Then the add-on has nobody left to wait for. Clockify sends some events twice and in any order, so the one about
      // the submission can tell the add-on first.
      name: "a client approves, and the person deletes the time of all others",
      weight: 4,
      async run(world) {
        await decide(world, true);
        const { approved } = runOf(world);
        if (!approved.size) return;
        const gone = sheetOf(world).filter(
          (entry) => !approved.has(clientOf(entry)),
        );
        const entries = entriesOf(world);
        for (const entry of gone) entries.splice(entries.indexOf(entry), 1);
        if (isPending(world) && world.random.chance(0.5))
          await tell(world, "NEW_APPROVAL_REQUEST");
        for (const entry of gone)
          await told(world, "TIME_ENTRY_DELETED", entry);
      },
    },
    {
      name: "the person withdraws the timesheet or submits it again",
      weight: 2,
      run: (world) =>
        isPending(world)
          ? move(
              world,
              "WITHDRAWN_SUBMISSION",
              "APPROVAL_REQUEST_STATUS_UPDATED",
            )
          : submit(world, "APPROVAL_REQUEST_STATUS_UPDATED"),
    },
    {
      name: "a manager renews the links",
      async run(world) {
        world.note(`renew: ${(await world.action("/actions/renew")).status}`);
      },
    },
    {
      name: "an admin takes the approver away from Beta, or names one",
      run: (world) => save(world, world.random.chance(0.7) ? "Bob Roe" : ""),
    },
    {
      name: "days pass",
      run: (world) => world.advance((1 + world.random.int(4)) * DAY),
    },
    {
      name: "the add-on's process restarts",
      run: (world) => world.restart({ crash: world.random.chance(0.5) }),
    },
  ],
  faults: [
    { kind: "webhook-lost" },
    { kind: "webhook-repeat" },
    { kind: "clockify-429", operation: "approvals.list", retryAfter: 0 },
    { kind: "server-error", operation: "approvals.list" },
  ],
  invariants: [
    {
      name: "the page answers in every world",
      async check(world) {
        world.compared((await page(world)).length, "a page");
      },
    },
    {
      name: "Clockify gets only the decision that the approvers made on what the timesheet holds",
      immediate: true,
      check(world) {
        const { standIn, wrong } = runOf(world);
        world.compared(
          standIn.patches.length,
          "a timesheet that every client approved or one rejected",
        );
        return wrong.join("\n");
      },
    },
    {
      name: "a link that decided does not open again",
      async check(world) {
        for (const used of runOf(world).used) {
          world.compared(1, "a link that decided");
          const [origin, link] = used.split(" ");
          const { status } = await open(world, origin!, link!);
          if (status !== 401) return `A used link answers ${status}.`;
        }
      },
    },
  ],
});
