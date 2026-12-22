# Take a request to a verified add-on

Use this workflow when someone describes an add-on in plain language. It turns the request into a spec, invariants and a plan of API effects for a person to approve. Then it generates, completes, verifies, audits and packages the add-on. Each step is one command. `create-clockify-addon <dir> --workflow run` runs the steps in order, stops at the first step that is not done and prints the next command. Add `--json` to any step for a machine-readable report. No step contacts Clockify or deploys.

| Step     | Command                                                                                                    | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| start    | `create-clockify-addon <dir> --workflow start --request "<text>"` (or `--request @file`)                   | `workflow/request.md` holds the request word for word, with a starter `addon.spec.json` and `workflow/invariants.ts`. You read the list of shapes that it prints, and started from the one that fits, or without one.                                                                                                                                                                                                                                                                    |
| propose  | `create-clockify-addon <dir> --workflow propose`                                                           | `workflow/PROPOSAL.md` shows the request, the open questions with their answers, the spec, the plan of API effects, the invariants and the risks. No question is open, and nothing is found that a later step refuses. After an approval it also lists what changed since then.                                                                                                                                                                                                          |
| approve  | The reviewer runs `create-clockify-addon <dir> --workflow approve --by "<reviewer>"` in their own terminal | `workflow/approval.json` binds the reviewer to the digest of the request, spec, invariants and proposal, with `mode: "attended"` after they typed the one-time code it showed.                                                                                                                                                                                                                                                                                                           |
| generate | `create-clockify-addon <dir> --workflow generate`, then `npm install`                                      | The project, `manifest.json`, the handler stubs and `tests/invariants.test.ts` exist.                                                                                                                                                                                                                                                                                                                                                                                                    |
| complete | Write the handlers it lists                                                                                | No handler that calls Clockify, or handles a webhook, job, action, view, link or projection, is still the generated stub.                                                                                                                                                                                                                                                                                                                                                                |
| verify   | `create-clockify-addon <dir> --workflow verify`                                                            | `package.json` keeps the generated verify scripts, `npm run verify` passes (types, spec, scope declarations, lint, format and the project's tests), a test notices each planted bug, the approved `workflow/invariants.ts` holds against the twin with faults when the workflow runs it itself, and the local host installs, opens and screenshots each page, uninstalls and finds no data left, offline. The `twin` check fails when the twin refused a request of the add-on with 501. |
| audit    | `create-clockify-addon <dir> --workflow audit`                                                             | The readiness audit (`--ready`) has no failed check, including the static scope check and the project's invariants. Its `approval` check warns when the approval was recorded unattended.                                                                                                                                                                                                                                                                                                |
| preview  | `create-clockify-addon <dir> --workflow preview --dry-run`                                                 | Verify and the audit have passed for the approved files and the current code; `dist/preview` holds the bundle and `preview.json` with the exact deploy commands; the dry run started the bundle offline and it served the generated manifest.                                                                                                                                                                                                                                            |

## 1. Write the spec

Read `spec.md`. Map each sentence of the request to the spec:

| Question                                                        | Spec field                                                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who sees the result?                                            | A component and its `accessLevel`                                                                                                                                                                       |
| Which Clockify changes feed it?                                 | Webhook `events`: every event that reports the change. `propose` names the ones that are missing. Leave `mode` out, and let the handler read the record again.                                          |
| Does it need many time entries often?                           | `projections` keeps a copy of them. See `projection.md`.                                                                                                                                                |
| What does it store besides?                                     | `migrations`. Give each table a `workspace_id` column, so that uninstall removes the rows, and choose the rows of each query by it: one database holds the rows of every workspace (`E_ROWS_UNSCOPED`). |
| What does an admin set?                                         | `settings`                                                                                                                                                                                              |
| What runs in the background?                                    | `jobs`                                                                                                                                                                                                  |
| What must the add-on do in Clockify when it is installed?       | A job, named in `start` of `lifecycle.installed`                                                                                                                                                        |
| Does it say where the add-on runs?                              | `runtime` and `store`: `worker` with `d1` for Cloudflare, `node` with `sqlite` or `postgres` for a server                                                                                               |
| Does it name another service, such as mail, chat or a calendar? | `outside`, with what the add-on sends or reads there                                                                                                                                                    |

In the `uses` list of each handler, put exactly the Clockify operations that it calls, by their names in `@apet97/clockify115-sdk/operations`. Set `description`. Set `key` to the Developer Portal key when you know it. Every operation in `uses` becomes a scope, so build the smallest add-on that meets the request.

## 2. Write the invariants

`workflow/invariants.ts` exports `invariants = defineInvariants({ invariants, steps, faults, settled, upgrade })` from `@apet97/clockify-addon-sdk/testing`. Write one invariant for each promise in the request. An invariant checks the twin records (`world.clock.state`, for example `entries` and `users`) and the add-on tables (`world.db`). It returns a message when the rule is broken. It says how many records it looked at with `world.compared(count, "the record that the rule needs")`: a rule that never had one fails the run, and `propose` refuses a rule that never says it. Do not read the add-on code or its stored settings to decide what is correct. Keep what the steps did in a `WeakMap` keyed by `world.clock`.

Steps act as users and Clockify do:

| Call                                                          | Does                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `world.people()`                                              | The IDs of the people who can log time now.                                                                                                                                                                                                                                            |
| `world.userFetch(userId)`                                     | Calls the twin as a person. The twin delivers the matching webhooks. It throws when the twin has no measured answer, so the run names the request. Round the start and the end of an entry down to the second: the clock can stand between two seconds, and the twin takes whole ones. |
| `world.clock.sendLifecycle("SETTINGS_UPDATED", { settings })` | Changes a setting. Draw 0 for a number too: an emptied field arrives as 0.                                                                                                                                                                                                             |
| `world.runSchedules()`                                        | Moves the twin clock, which is also `ctx.now()`, an hour ahead and runs the jobs that are due.                                                                                                                                                                                         |
| `world.now()`                                                 | The time a handler reads from `ctx.now()`. Date the records of a step and a rule about "today" from it.                                                                                                                                                                                |
| `world.action(path)`                                          | Presses a page button.                                                                                                                                                                                                                                                                 |
| `world.finished(subjectId)`                                   | Waits until a job has ended and gives its last state. A button that starts a job answers before the job ends, so call it at the end of that step.                                                                                                                                      |

The harness adds the records of an ordinary workspace, and steps and faults that follow from the spec. `offline-test.md` lists them. Let your steps change only the records that they made. Leave a default out only with a reason in `defaults`, which the reviewer reads in the proposal.

The harness also injects the faults that you list, between steps: `clockify-429`, `proxy-429`, `repeat-page`, `skip-page`, `webhook-repeat` and the others in `offline-test.md`. A twin fault hits only the add-on's own requests, never the `world.userFetch` or `world.clock.fetch` calls of a step. So a step can treat any error as a broken test. To aim a fault at people too, set `caller: "user"` or `"any"` on it. The generated `tests/invariants.test.ts` passes the token codec, so the file needs no setup. `offline-test.md` describes the world.

The twin starts with a small seeded workspace, which `offline-test.md` lists. To add the records that a rule needs, such as projects with budgets or entries with rates, add `emulator: { seed: { projects, entries, clients }, now }` to `defineInvariants`. Seeded IDs must not repeat the default IDs.

`checkInvariants` runs the twin with `decisions: "model"` by default. A request that no recording covers gets a "synthetic" reply from the observed outcomes in the behaviour model for the role and plan, not a local 501. To allow only recorded answers, set `emulator: { decisions: "recorded" }`.

The twin answers a report only when each entry of its period has:

- a start and an end in whole seconds
- when the report shows amounts, a whole number as `hourlyRate` and as `costRate`, in the currency of the workspace

The two entries of the default workspace, on the day before the start of the clock, have no rates. Seed your entries on other days, or let the report hide its amounts.

One virtual second passes before each step, so the per-second rate limit of the twin applies to each step. A page, view or action sends a read answered 429 again at most twice. Its transport never sends a write again; `writeOnce` sends a write again only after Clockify's own refusal (`clockify-429`), never after a `proxy-429`. So a page under repeated `clockify-429` faults, or a page whose write gets a `proxy-429`, answers an error unless it handles it.

The approved invariants of the short-entries example in the SDK repository:

```ts
import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DEFAULT_MINIMUM = 5;

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
}

/** What the steps did in one run: the minimum the admin set, the entries users saved, and those from before. */
const runs = new WeakMap<
  object,
  { minimum: number; touched: Set<string>; before: Set<string> }
>();
function run(world: InvariantWorld) {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = {
        minimum: DEFAULT_MINIMUM,
        touched: new Set(),
        before: new Set(),
      }),
    );
  return state;
}

const secondsOf = ({ timeInterval: { start, end } }: TwinEntry) =>
  Math.max(0, Math.round((Date.parse(end!) - Date.parse(start)) / 1000));

/** The minimum in whole seconds: 8.3 * 60 is 498.00000000000006. */
const limit = (world: InvariantWorld) => Math.round(run(world).minimum * 60);

function twin(world: InvariantWorld): Map<string, TwinEntry> {
  return new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter((entry) => entry.workspaceId === world.workspaceId)
      .map((entry) => [entry.id, entry]),
  );
}

/** The entries that the add-on keeps and that are shorter than the minimum the admin last set. */
async function listed(world: InvariantWorld) {
  const rows = await world.db.run(
    sql(
      "SELECT entry_id, seconds FROM entry_lengths WHERE workspace_id = ? AND seconds < ?",
      [world.workspaceId, limit(world)],
    ),
  );
  return rows.map((row) => ({
    id: String(row.entry_id),
    seconds: Number(row.seconds),
  }));
}

async function send(
  world: InvariantWorld,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await world.userFetch(userId)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(`${method} ${path} returned ${response.status}.`);
  return response;
}

/** A change that people make in Clockify's own pages, where the public API has no request for it. Returns the record. */
async function act(
  world: InvariantWorld,
  change: "timeEntries.restore" | "timeEntries.split",
  timeEntryId: string,
) {
  const clock = world.clock as unknown as {
    act(
      change: string,
      input: { timeEntryId: string },
    ): Promise<{ record: unknown }>;
  };
  return (await clock.act(change, { timeEntryId })).record;
}

/** A user gives an entry another length. */
async function resize(world: InvariantWorld, entry: TwinEntry) {
  const { start } = entry.timeInterval;
  const length = seconds(world);
  await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
    start,
    end: new Date(Date.parse(start) + length * SECOND).toISOString(),
  });
  world.note(`${entry.id} now ${length} s`);
}

/**
 * A length, most often at the minimum in force. An entry of exactly the minimum is not short, and one that is a second
 * shorter is, so a minimum that is rounded shows. Every entry has a length, also with a minimum of 0.
 */
function seconds(world: InvariantWorld) {
  const at = Math.max(limit(world), 2);
  return world.random.pick([at - 1, at, 5400])!;
}

function finishedTouched(world: InvariantWorld) {
  const entries = twin(world);
  return [...run(world).touched]
    .map((id) => entries.get(id))
    .filter((entry): entry is TwinEntry => Boolean(entry?.timeInterval.end));
}

/** The finished entries that somebody saved since the installation, in a step of this file or of the harness. */
function finishedSaved(world: InvariantWorld) {
  const { before, touched } = run(world);
  return [...twin(world).values()].filter(
    ({ id, timeInterval }) =>
      timeInterval.end &&
      (touched.has(id) || (world.everyday(id) && !before.has(id))),
  );
}

export const invariants = defineInvariants({
  setup(world) {
    run(world).before = new Set(twin(world).keys());
  },
  invariants: [
    {
      name: "only entries shorter than the minimum are listed",
      description:
        "Every listed entry still exists in Clockify, is finished, has the listed duration and is shorter than the current minimum.",
      async check(world) {
        const entries = twin(world);
        const rows = await listed(world);
        world.compared(rows.length, "an entry on the list");
        for (const row of rows) {
          const entry = entries.get(row.id);
          if (!entry)
            return `Entry ${row.id} is listed but was deleted in Clockify.`;
          if (!entry.timeInterval.end)
            return `Entry ${row.id} is listed while its timer runs.`;
          if (secondsOf(entry) !== row.seconds)
            return `Entry ${row.id} is listed with ${row.seconds} s, but Clockify has ${secondsOf(entry)} s.`;
          if (row.seconds >= limit(world))
            return `Entry ${row.id} (${row.seconds} s) is not shorter than the minimum of ${limit(world)} s.`;
        }
      },
    },
    {
      name: "every short entry a user saved is listed",
      description:
        "A finished entry saved during the run and shorter than the minimum appears on the page, once.",
      async check(world) {
        const ids = new Set((await listed(world)).map(({ id }) => id));
        const short = finishedSaved(world).filter(
          (entry) => secondsOf(entry) < limit(world),
        );
        world.compared(
          short.length,
          "a saved entry that is shorter than the minimum",
        );
        const missing = short.filter((entry) => !ids.has(entry.id));
        if (missing.length)
          return `${missing.length} short entries are missing from the list, such as ${missing[0]!.id}.`;
      },
    },
    {
      name: "the admin page shows the short entries",
      description:
        "The page names the minimum that the admin last set. It lists exactly the finished entries that users saved during the run and that are shorter, each with its person and its length, the shortest first.",
      async check(world) {
        const response = await world.clock.sendComponent("/components/review");
        if (!response.ok) return `The page answered ${response.status}.`;
        const texts = (await response.text())
          .split(/<[^>]+>/)
          .map((text) => text.replace(/\s+/g, " ").trim());
        const { minimum } = run(world);
        const named = /entries shorter than (\S+) minutes/.exec(
          texts.join(" "),
        )?.[1];
        if (Number(named) !== minimum)
          return `The page names a minimum of ${named} min, not ${minimum} min.`;
        const shown = texts.filter((text) => / · \d+ min \d+ s$/.test(text));
        const people = world.clock.state.users as {
          id: string;
          name: string;
        }[];
        const expected = finishedSaved(world)
          .map((entry) => ({ ...entry, length: secondsOf(entry) }))
          .filter(({ length }) => length < limit(world))
          .sort((a, b) => a.length - b.length)
          .map(({ userId, length }) => {
            const person = people.find(({ id }) => id === userId)?.name;
            return `${person} · ${Math.floor(length / 60)} min ${length % 60} s`;
          });
        world.compared(expected.length, "a short entry on the page");
        // Entries of the same length have no order among them.
        const lengths = (rows: string[]) =>
          rows.map((row) => row.split("·")[1]);
        if (
          [...shown].sort().join() !== [...expected].sort().join() ||
          lengths(shown).join() !== lengths(expected).join()
        )
          return `With a minimum of ${minimum} min the page shows [${shown.join("; ")}], but the short entries are [${expected.join("; ")}].`;
      },
    },
  ],
  steps: [
    {
      name: "a user saves a finished entry",
      weight: 4,
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const start = Date.UTC(
          2026,
          0,
          1 + world.random.int(28),
          8 + world.random.int(8),
        );
        const length = seconds(world);
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + length * SECOND).toISOString(),
          description: "Invariant step",
        });
        const created = (await response.json()) as TwinEntry;
        run(world).touched.add(created.id);
        world.note(`${userId} saved ${created.id} (${length} s)`);
      },
    },
    {
      name: "a user changes the length of an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (entry) await resize(world, entry);
      },
    },
    {
      name: "a user deletes an entry",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (!entry) return;
        await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
        run(world).touched.delete(entry.id);
        world.note(`deleted ${entry.id}`);
      },
    },
    {
      name: "a user starts a timer and stops it",
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const length = seconds(world);
        const end = Math.floor(world.now() / MINUTE) * MINUTE;
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(end - length * SECOND).toISOString(),
          description: "Invariant step",
        });
        const started = (await response.json()) as TwinEntry;
        await send(world, userId, "PATCH", `/user/${userId}/time-entries`, {
          end: new Date(end).toISOString(),
        });
        run(world).touched.add(started.id);
        world.note(`${userId} stopped ${started.id} after ${length} s`);
      },
    },
    {
      name: "a user deletes an entry and restores it",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (!entry) return;
        await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
        await act(world, "timeEntries.restore", entry.id);
        world.note(`deleted and restored ${entry.id}`);
      },
    },
    {
      name: "a user splits an entry in half and changes the new half",
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        // The page counts whole seconds, so each half gets whole seconds.
        if (!entry || !secondsOf(entry) || secondsOf(entry) % 2) return;
        const parts = await act(world, "timeEntries.split", entry.id);
        world.note(`split ${entry.id}`);
        const half = (parts as TwinEntry[])[1]!;
        await resize(world, half);
        run(world).touched.add(half.id);
      },
    },
    {
      name: "a delivery arrives twice",
      async run(world) {
        world.repeatWebhooks();
        world.note("the next delivery repeats");
      },
    },
    {
      name: "an admin changes the minimum",
      async run(world) {
        // The setting takes fractions. Clockify stores an emptied field as 0.
        const value = world.random.pick([0, 2.5, 8.3, 60])!;
        const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
          settings: [
            {
              id: "minimumMinutes",
              name: "Shortest real entry, in minutes",
              value,
            },
          ],
        });
        if (!response.ok)
          throw new Error(`SETTINGS_UPDATED returned ${response.status}.`);
        run(world).minimum = value;
        world.note(`minimum ${value} min`);
      },
    },
  ],
  faults: [{ kind: "webhook-repeat" }],
});
```

## 3. Answer the open questions

A request such as "Show managers who logged under their expected hours last week" has more than one valid reading. Whose time zone? Which day starts the week? Do running timers count? Who is a manager? Whose hours? What if somebody logs time for last week tomorrow? An add-on built on the wrong reading passes its own tests. Run `--workflow propose` as soon as the spec names its operations. It prints the open questions, also before you write the invariants, and the proposal shows each one with example data and with what each option does to it.

1. Look for the answer in the request. If the request states it, record it as `answered` and give the words of the request as the `reason`.
2. The proposal offers a usual value for `period.runningTimers`, `period.entryTypes`, `period.rounding`, `records.deletedEntries` and `limits.budget`. When the request says nothing about one of them, you may take that value: record it as `defaulted` with its `reason`. Ask the person every other question, in one message. Copy the example and the options from the proposal.
3. Record what they say as `answered`. Some choices, such as `custom`, need a `reason` that states the rule. When they tell you to choose, or nobody can answer, record your choice as `defaulted` with a `reason`. The proposal shows the reviewer which answers are yours. Never record a guess as `answered`.
4. Read "Not asked" in the proposal. Only a word in the request is missing for those questions. `propose` prints them too. The words are English, so read this list with care for a request in another language. Record an answer when the add-on does one of those things.
5. Look for words that need a figure, such as "far below", "forgotten" or "a normal working day". `request.measure` asks about the common ones when no number setting of the spec gives the figure. Ask about each other one yourself.

Write the answers in `addon.spec.json`:

```json
{
  "decisions": {
    "period.timeZone": { "choice": "viewer", "by": "answered" },
    "period.runningTimers": {
      "choice": "skipped",
      "by": "defaulted",
      "reason": "Last week is over, and a timer that still runs has no length."
    }
  }
}
```

The approval refuses with `E_WORKFLOW_UNDECIDED` while a question has no entry. An answer is part of the spec, so a changed answer needs a new approval. The generator writes the choices to `src/generated/decisions.ts`. Read them there (`decisions["period.timeZone"]`) and do not write a choice again. `npm run spec:check` reports `E_DECISION_CONTRADICTED` when the code shows another answer. It compares:

- `period.timeZone` with the time zone of `ctx.days`, `dayWindow`, `startOfDayIn`, `localPeriod` and a report request. For the choice `user` it also accepts the viewer's time zone, which is right only when the viewer reads their own entries.
- `period.weekStart` with `weekStart` of `localPeriod` (without it, Monday) and of a report request.
- `period.runningTimers` with the timers that the code reads, and with the clock in place of the end that a timer lacks.
- `period.entryTypes` with the `types` of `timeEntriesIn`. For `work`, code that reads the rows of a detailed report must look at their `type`.
- `period.rounding` and `records.archivedProjects` with `rounding` and `archived` of a report request.

It judges what the code writes out, and not a value that the code gets later. It cannot check the other answers, so write an invariant for each one that changes a result. Its steps need the record that tells the answers apart: an entry that still runs for `period.runningTimers`, an archived project for `records.archivedProjects`, an entry for a period that has ended for `period.lateTime`, new settings while a message waits for `settings.change`. `propose` prints each answer that no rule and no step tries, with the record that is missing. `npm run ready` warns while no test has it either.

## 4. Propose, then stop for approval

Run `--workflow propose` again. It formats the invariants, checks the spec and writes `workflow/PROPOSAL.md`. The plan of API effects lists each operation with its request, its effect (read, create, update, delete or action), its retry safety from the behaviour model with the evidence label, and the scope it needs. An operation that names no record, such as the stop of a timer, says so in place of a retry safety. The risks list each operation that deletes or overwrites a record, with who can start it, each write that a retry could apply twice, each operation without evidence of add-on access, and the fields that need a higher plan than `minimalSubscriptionPlan`, such as `billable: true` on FREE. When the add-on sends such a field, raise the plan. Fix what the risks show, then propose again.

`propose` refuses with `E_WORKFLOW_FINDINGS` what a later step would refuse: an operation above the lowest plan, a webhook or job that adds or changes other people's time on FREE, memory storage, the placeholder key, a migration that fails, a type error or a wrong option in the invariants, and a step that calls an action, view, page, webhook or setting that the spec does not have. It lists every finding with its advice and writes no proposal. Correct all of them, then propose again. `approve` checks the files again. `propose` also runs `setup()` of the invariants in each seeded world, up to the point where it needs the add-on. It runs no step and no rule, because no handler exists yet. The invariants can import packages, types and `src/generated/*`, also before `generate` runs. Put all other code into `workflow/invariants.ts` itself: the approval covers no other file. Set `CLOCKIFY_TEST_POSTGRES_URL` for a PostgreSQL add-on, or its migrations do not run here.

Then stop. Show `workflow/PROPOSAL.md` to the person. Ask them to run `create-clockify-addon <dir> --workflow approve --by "<their name>"` in their own terminal. The command shows the proposal digest and the questions that were not asked, and asks for a one-time code. It refuses without an interactive terminal. It also refuses when an agent or CI variable is set, such as `CLAUDECODE`, `CODEX_SANDBOX`, `OPENCODE`, `AI_AGENT` or `CI`. An agent never approves its own proposal.

`--unattended` records an approval without a person and marks it `mode: "unattended"`. Use it only when the person explicitly tells you to record their approval for them. Say so in your report. The audit warns about an unattended approval, and the preview lists it as a blocker.

The terminal check stops an agent that follows these steps from recording a person's approval. It is not a security boundary against a process that fakes a terminal or writes `approval.json` itself. A team that needs proof keeps `approval.json` under review in version control.

The approval covers exactly the reviewed files. If the request, the spec or the invariants change after it, `generate`, `verify`, `audit` and `preview` refuse with `E_WORKFLOW_UNAPPROVED` until the person approves the new proposal.

## 5. Generate and complete

`--workflow generate` runs the generator and adds `tests/invariants.test.ts`. The generator owns `src/generated/`, `manifest.json` and the skill copies. It refuses a directory that holds anything other than `workflow/`, the spec and `node_modules`, so write `src/lib/` after it. Run `npm install` once, unless `node_modules` is a link to an SDK checkout. The step prints the handlers that still hold the generated stub. Write them with the recipes: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`, `outside-service.md` for a service outside Clockify, and `local-time.md` for days, weeks and months in the user's time zone. Put shared code in `src/lib/`. Make each write safe to repeat. Then run `npm run format`.

## 6. Verify, audit and package

`--workflow verify` does these steps in order:

1. It checks that `package.json` still holds the generated verify scripts.
2. It runs `npm run verify`. Its last step, `npm run planted -- --within 60`, changes one thing in a copy of the project and runs the tests on it: the period one week early, the last entry lost, a length that is always 0. A bug that no test notices fails the `planted` check of the workflow, which tries the bugs that the time limit left out. Write the check that the message names, with expected values that the test works out itself. Do not weaken a test. List bugs of your own in `tests/planted.json` as `{ bug, file, from, to }`.
3. It runs the approved `workflow/invariants.ts` from a runner that it writes from the generator template. So an edited `tests/invariants.test.ts` cannot hide a broken rule. The hash of the file must still match the approval.
4. It runs the local host with `--offline`.

In an outer sandbox where `sandbox-exec` cannot nest (`sandbox_apply: Operation not permitted`), add `--no-offline`. When an invariant fails, the report shows the steps, faults and seed that broke it. Fix the code. If the invariant itself is wrong, change it and get a new approval. Never weaken an approved invariant to make a run pass.

`--workflow audit` runs the readiness audit. Fix each `fail` line (see `readiness.md`). A passing verify records `workflow/verified.json`, and a passing audit after it adds to the file.

`--workflow preview --dry-run` builds `dist/preview`. It holds a self-contained Node bundle with a Dockerfile, or a Worker bundle with its `wrangler.toml`. It also holds `preview.json`, with the approval digest, the bundle hash, the deploy commands and the blockers. Blockers include a placeholder key or D1 ID, an unattended approval, and code that has not passed `--workflow verify` and then `--workflow audit` since the approval. The preview fails until verify and the audit pass for the current code. The dry run starts a Node bundle offline with throwaway settings and compares the manifest that it serves with `manifest.json`. The workflow never deploys. A person runs the deploy commands, then installs the preview from `<preview-url>/manifest` in a developer workspace.

| It stops at | Because                                                                      | Do this                                                                                                                                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| proposal    | A file is missing, or the invariants name no rule or no step                 | Write the file the message names, then propose.                                                                                                                                                                                                                |
| proposal    | A question has no answer (`E_WORKFLOW_UNDECIDED`)                            | Ask the person, write the answers in `decisions`, then propose.                                                                                                                                                                                                |
| proposal    | A later step would refuse the spec or the invariants (`E_WORKFLOW_FINDINGS`) | Correct each finding in the list, then propose.                                                                                                                                                                                                                |
| approval    | No approval, or the files changed since it                                   | Show `workflow/PROPOSAL.md` to the person and wait for their approval.                                                                                                                                                                                         |
| install     | The SDK, client or testkit does not load                                     | `npm install`.                                                                                                                                                                                                                                                 |
| complete    | A handler is still the generated stub                                        | Write it.                                                                                                                                                                                                                                                      |
| verify      | `npm run verify`, the approved invariants or the local host failed           | Fix the code; the message has the output. Never edit the invariants test or the verify scripts to pass.                                                                                                                                                        |
| verify      | `planted`: no test notices a planted bug                                     | Write the check that the message names. An invariant that you change needs a new approval.                                                                                                                                                                     |
| verify      | `scripts`: package.json changes the generated verify scripts                 | Restore the scripts the message names.                                                                                                                                                                                                                         |
| verify      | The host says `sandbox-exec could not apply the offline profile`             | Run again with `--no-offline`.                                                                                                                                                                                                                                 |
| verify      | The trace says `twin has no recording for <operation>`                       | Neither a recording nor the behaviour model decides that request (or the invariants set `decisions: "recorded"`). Use a request the twin answers if one does the job; otherwise keep the invariant, test that path with a wrapped `fetch`, and report the gap. |
| audit       | A readiness check failed                                                     | Fix each failed check.                                                                                                                                                                                                                                         |
| preview     | The bundle did not build or serve its manifest                               | Fix the build or the startup error it shows.                                                                                                                                                                                                                   |
| preview     | Verify or the audit has not passed for the current code                      | Run `--workflow verify`, then `--workflow audit`.                                                                                                                                                                                                              |

## Change an approved add-on

Edit the spec, the invariants or the request, then run `--workflow propose` again. "Changes since the approval" in `workflow/PROPOSAL.md` lists each new, dropped and changed scope, operation, webhook, handler, job state, migration, invariant, decision and spec field. Show this list to the person first. `Migration needed` marks stored data that the change would break: write that migration, then propose again. The old approval does not cover the new proposal, so stop for a new approval. When nothing changed, the command prints one line that starts with `Nothing changed since`, and the approval stays valid.

When Clockify changes an operation, find the code that uses it: `create-clockify-addon <dir> --impact projects.create`, or `--impact @drift-report.json` for the drifted operations of a drift report. `<dir>` is one project or a folder of projects. It prints each handler, what runs it, and the file and line of each call, also when a helper such as `timeEntriesIn` makes the call. When a line says that no call was found, read that handler: the command does not see a call on a client typed as `any`. Add `--json` for a tool.
