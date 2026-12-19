# Take a request to a verified add-on

Use this workflow when someone describes an add-on in plain language. It turns the request into a spec, invariants and a plan of API effects that a person approves, then generates, completes, verifies, audits and packages the add-on. Each step is one command. `create-clockify-addon <dir> --workflow run` runs the steps in order, stops at the first one that is not done and prints the next command. Add `--json` to any step for a report a tool can read. Nothing in the workflow contacts Clockify or deploys.

| Step     | Command                                                                                                    | Done when                                                                                                                                                                                                                                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| start    | `create-clockify-addon <dir> --workflow start --request "<text>"` (or `--request @file`)                   | `workflow/request.md` holds the request word for word, with a starter `addon.spec.json` and `workflow/invariants.ts`.                                                                                                                                                                                                                                                    |
| propose  | `create-clockify-addon <dir> --workflow propose`                                                           | `workflow/PROPOSAL.md` shows the request, the spec, the plan of API effects, the invariants and the risks.                                                                                                                                                                                                                                                               |
| approve  | The reviewer runs `create-clockify-addon <dir> --workflow approve --by "<reviewer>"` in their own terminal | `workflow/approval.json` binds the reviewer to the digest of the request, spec, invariants and proposal, with `mode: "attended"` after they typed the one-time code it showed.                                                                                                                                                                                           |
| generate | `create-clockify-addon <dir> --workflow generate`, then `npm install`                                      | The project, `manifest.json`, the handler stubs and `tests/invariants.test.ts` exist.                                                                                                                                                                                                                                                                                    |
| complete | Write the handlers it lists                                                                                | No handler that calls Clockify, or handles a webhook, job or action, is still the generated stub.                                                                                                                                                                                                                                                                        |
| verify   | `create-clockify-addon <dir> --workflow verify`                                                            | `package.json` keeps the generated verify scripts, `npm run verify` passes (types, spec, scope declarations, lint, format and the project's tests), the approved `workflow/invariants.ts` holds against the twin with faults when the workflow runs it itself, and the local host installs, opens and screenshots each page, uninstalls and finds no data left, offline. |
| audit    | `create-clockify-addon <dir> --workflow audit`                                                             | The readiness audit (`--ready`) has no failed check, including the static scope check. Its `approval` check warns when the approval was recorded unattended.                                                                                                                                                                                                             |
| preview  | `create-clockify-addon <dir> --workflow preview --dry-run`                                                 | Verify and the audit have passed for the approved files and the current code; `dist/preview` holds the bundle and `preview.json` with the exact deploy commands; the dry run started the bundle offline and it served the generated manifest.                                                                                                                            |

## 1. Write the spec

Read `spec.md`. Map each sentence of the request to the spec: who sees the result (a component and its `accessLevel`), which Clockify changes feed it (webhook `events`; `mode: "once"` when the payload is enough, `reconcile` when the handler reads the current state), what it stores (`migrations`; give each table a `workspace_id` column so uninstall removes the rows), what an admin sets (`settings`), and what runs in the background (`jobs`). Put in each handler's `uses` exactly the Clockify operations it will call, by their names in `@apet97/clockify115-sdk/operations`. Set `description`, and set `key` to the Developer Portal key when it is known. Prefer the smallest add-on that meets the request: every operation in `uses` becomes a scope.

## 2. Write the invariants

`workflow/invariants.ts` exports `invariants = defineInvariants({ invariants, steps, faults, settled, upgrade })` from `@apet97/clockify-addon-sdk/testing`. Write one invariant for each promise the request makes, as a check over the twin's records (`world.clock.state`, for example `entries` and `users`) and the add-on's tables (`world.db`). A check returns a message when the rule is broken. Do not read the add-on's own code or stored settings to decide what is right; keep what the steps did in a `WeakMap` keyed by `world.clock`. Steps act as users and Clockify do: `world.userFetch(userId)` calls the twin as a person and the twin delivers the matching webhooks, `world.clock.sendLifecycle("SETTINGS_UPDATED", { settings })` changes a setting, `world.runSchedules()` runs due jobs and `world.action(path)` presses a page button. Faults are injected between steps: `clockify-429`, `proxy-429`, `repeat-page`, `skip-page`, `webhook-repeat` and the others in `offline-test.md`. A twin fault hits only the add-on's own requests, never a step's `world.userFetch` or `world.clock.fetch` calls, so a step may treat any error as a broken test; set `caller: "user"` or `"any"` on a fault to aim it at people too. The generated `tests/invariants.test.ts` passes the token codec, so the file needs no setup. `offline-test.md` describes the world.

The twin starts with a small seeded workspace. To give it the records a rule needs, such as projects with budgets or entries with rates, add `emulator: { seed: { projects, entries, clients }, now }` to `defineInvariants`; seeded IDs must not repeat the default ones. `checkInvariants` runs the twin with `decisions: "model"` by default: a request that no recording covers, such as adding a tag to an untagged entry, is answered from the behaviour model's observed outcomes for the role and plan (a "synthetic" reply) instead of a local 501. Set `emulator: { decisions: "recorded" }` to allow only recorded answers. Reports are answered from recordings, so seed them the way they were recorded: one default USD currency, entries with a `userId`, whole-second starts that differ, integer USD `hourlyRate` and `costRate` (0 when not billable), and no entry that crosses the report range. One virtual second passes before each step, so the twin's per-second rate limit applies to each step. A page, view or action resends a read answered 429 at most twice and never a write, so a page under repeated `clockify-429` faults, or one whose write meets one, answers an error unless it handles it.

The approved invariants of the short-entries example in the SDK repository:

```ts
import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";

const MINUTE = 60_000;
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

/** What the steps did in one run: the minimum the admin set and the entries users saved. */
const runs = new WeakMap<object, { minimum: number; touched: Set<string> }>();
function run(world: InvariantWorld) {
  let state = runs.get(world.clock);
  if (!state)
    runs.set(
      world.clock,
      (state = { minimum: DEFAULT_MINIMUM, touched: new Set() }),
    );
  return state;
}

const secondsOf = ({ timeInterval: { start, end } }: TwinEntry) =>
  Math.max(0, Math.round((Date.parse(end!) - Date.parse(start)) / 1000));

function twin(world: InvariantWorld): Map<string, TwinEntry> {
  return new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter((entry) => entry.workspaceId === world.workspaceId)
      .map((entry) => [entry.id, entry]),
  );
}

/** The entries the page lists for the minimum the admin last set. */
async function listed(world: InvariantWorld) {
  const rows = await world.db.run(
    sql(
      "SELECT entry_id, seconds FROM entry_lengths WHERE workspace_id = ? AND seconds < ?",
      [world.workspaceId, run(world).minimum * 60],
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

/** Durations around the minimum, so both sides of the boundary come up often. */
function minutes(world: InvariantWorld) {
  return world.random.pick([1, 2, 4, 5, 6, 10, 30, 90])!;
}

function finishedTouched(world: InvariantWorld) {
  const entries = twin(world);
  return [...run(world).touched]
    .map((id) => entries.get(id))
    .filter((entry): entry is TwinEntry => Boolean(entry?.timeInterval.end));
}

export const invariants = defineInvariants({
  invariants: [
    {
      name: "only entries shorter than the minimum are listed",
      description:
        "Every listed entry still exists in Clockify, is finished, has the listed duration and is shorter than the current minimum.",
      async check(world) {
        const entries = twin(world);
        const limit = run(world).minimum * 60;
        for (const row of await listed(world)) {
          const entry = entries.get(row.id);
          if (!entry)
            return `Entry ${row.id} is listed but was deleted in Clockify.`;
          if (!entry.timeInterval.end)
            return `Entry ${row.id} is listed while its timer runs.`;
          if (secondsOf(entry) !== row.seconds)
            return `Entry ${row.id} is listed with ${row.seconds} s, but Clockify has ${secondsOf(entry)} s.`;
          if (row.seconds >= limit)
            return `Entry ${row.id} (${row.seconds} s) is not shorter than the minimum of ${limit} s.`;
        }
      },
    },
    {
      name: "every short entry a user saved is listed",
      description:
        "A finished entry saved during the run and shorter than the minimum appears on the page, once.",
      async check(world) {
        const limit = run(world).minimum * 60;
        const ids = new Set((await listed(world)).map(({ id }) => id));
        const missing = finishedTouched(world).filter(
          (entry) => secondsOf(entry) < limit && !ids.has(entry.id),
        );
        if (missing.length)
          return `${missing.length} short entries are missing from the list, such as ${missing[0]!.id}.`;
      },
    },
  ],
  steps: [
    {
      name: "a user saves a finished entry",
      weight: 4,
      async run(world) {
        const userId = world.random.pick(
          (world.clock.state.users as { id: string }[]).map(({ id }) => id),
        )!;
        const start = Date.UTC(
          2026,
          0,
          1 + world.random.int(28),
          8 + world.random.int(8),
        );
        const length = minutes(world);
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + length * MINUTE).toISOString(),
          description: "Invariant step",
        });
        const created = (await response.json()) as TwinEntry;
        run(world).touched.add(created.id);
        world.note(`${userId} saved ${created.id} (${length} min)`);
      },
    },
    {
      name: "a user changes the length of an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(finishedTouched(world));
        if (!entry) return;
        const length = minutes(world);
        await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
          start: entry.timeInterval.start,
          end: new Date(
            Date.parse(entry.timeInterval.start) + length * MINUTE,
          ).toISOString(),
        });
        world.note(`${entry.id} now ${length} min`);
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
      name: "a delivery arrives twice",
      async run(world) {
        world.repeatWebhooks();
        world.note("the next delivery repeats");
      },
    },
    {
      name: "an admin changes the minimum",
      async run(world) {
        const value = world.random.pick([1, 5, 10, 60])!;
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

## 3. Propose, then stop for approval

Run `--workflow propose`. It formats the invariants, checks the spec, and writes `workflow/PROPOSAL.md`. The plan of API effects lists each operation with its request, its effect (read, create, update, delete or action) and its retry safety from the behaviour model, each with its evidence label, and the scope it needs. The risks list each write that a retry could apply twice and each operation without evidence of add-on access. Fix what the risks show, then propose again.

Then stop. Show the person `workflow/PROPOSAL.md` and ask them to run `create-clockify-addon <dir> --workflow approve --by "<their name>"` in their own terminal. It shows the proposal digest and asks them to type a one-time code, and it refuses without an interactive terminal or when an agent or CI variable (`CLAUDECODE`, `CODEX_SANDBOX`, `OPENCODE`, `AI_AGENT`, `CI` and similar) is set; an agent never approves its own proposal. `--unattended` records an approval without a person and marks it `mode: "unattended"`: use it only when the person explicitly tells you to record their approval for them, and say so in your report. The audit warns about an unattended approval and the preview lists it as a blocker. The terminal check stops an agent that follows these steps from recording a person's approval; it is not a security boundary against a process that fakes a terminal or writes `approval.json` itself, so a team that needs proof keeps `approval.json` under review in version control. The approval covers exactly the reviewed files. If the request, the spec or the invariants change afterwards, `generate`, `verify`, `audit` and `preview` refuse with `E_WORKFLOW_UNAPPROVED` until the person approves the new proposal.

## 4. Generate and complete

`--workflow generate` runs the generator, which owns `src/generated/`, `manifest.json` and the skill copies, and adds `tests/invariants.test.ts`. It refuses a directory that holds anything but `workflow/`, the spec and `node_modules`, so write `src/lib/` after it. Run `npm install` once, unless `node_modules` is a link to an SDK checkout. It prints the handlers that still hold the generated stub. Write them with the recipes (`webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`, and `local-time.md` for days, weeks and months in the user's time zone), shared code in `src/lib/`. Make each write safe to repeat.

## 5. Verify, audit and package

`--workflow verify` checks that `package.json` still holds the generated verify scripts, runs `npm run verify`, then runs the approved `workflow/invariants.ts` itself from a runner it writes from the generator's template (so an edited `tests/invariants.test.ts` cannot hide a broken rule; the file's hash must still match the approval), then the local host with `--offline`. Inside an outer sandbox where `sandbox-exec` cannot nest (`sandbox_apply: Operation not permitted`), add `--no-offline`. When an invariant fails, the report shows the steps, faults and seed that broke it: fix the code. If the invariant itself is wrong, change it and get a new approval; never weaken an approved invariant to make a run pass. `--workflow audit` runs the readiness audit; fix each `fail` line (see `readiness.md`). A passing audit after a passing verify is recorded in `workflow/verified.json`.

`--workflow preview --dry-run` builds `dist/preview`: a self-contained Node bundle with a Dockerfile, or a Worker bundle with its `wrangler.toml`, and `preview.json` with the approval digest, the bundle hash, the deploy commands and the blockers (such as a placeholder key or D1 ID, an unattended approval, or code that `--workflow verify` and then `--workflow audit` have not passed since the approval; a passing verify records `workflow/verified.json` and a passing audit adds to it). The preview fails until verify and the audit have passed for the current code. The dry run starts a Node bundle offline with throwaway settings and compares the manifest it serves with `manifest.json`. The workflow never deploys: a person runs the deploy commands, then installs the preview from `<preview-url>/manifest` in a developer workspace.

| It stops at | Because                                                            | Do this                                                                                                                                                                                                                                                        |
| ----------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| proposal    | A file is missing, or the invariants name no rule or no step       | Write the file the message names, then propose.                                                                                                                                                                                                                |
| approval    | No approval, or the files changed since it                         | Show `workflow/PROPOSAL.md` to the person and wait for their approval.                                                                                                                                                                                         |
| install     | The SDK, client or testkit does not load                           | `npm install`.                                                                                                                                                                                                                                                 |
| complete    | A handler is still the generated stub                              | Write it.                                                                                                                                                                                                                                                      |
| verify      | `npm run verify`, the approved invariants or the local host failed | Fix the code; the message has the output. Never edit the invariants test or the verify scripts to pass.                                                                                                                                                        |
| verify      | `scripts`: package.json changes the generated verify scripts       | Restore the scripts the message names.                                                                                                                                                                                                                         |
| verify      | The host says `sandbox-exec could not apply the offline profile`   | Run again with `--no-offline`.                                                                                                                                                                                                                                 |
| verify      | The trace says `twin has no recording for <operation>`             | Neither a recording nor the behaviour model decides that request (or the invariants set `decisions: "recorded"`). Use a request the twin answers if one does the job; otherwise keep the invariant, test that path with a wrapped `fetch`, and report the gap. |
| audit       | A readiness check failed                                           | Fix each failed check.                                                                                                                                                                                                                                         |
| preview     | The bundle did not build or serve its manifest                     | Fix the build or the startup error it shows.                                                                                                                                                                                                                   |
| preview     | Verify or the audit has not passed for the current code            | Run `--workflow verify`, then `--workflow audit`.                                                                                                                                                                                                              |
