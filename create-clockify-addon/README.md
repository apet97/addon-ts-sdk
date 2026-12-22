# create-clockify-addon

Scaffold a fail-closed Node or Fetch/Worker Clockify add-on project using
`@apet97/clockify-addon-sdk`.

## Quick start

Create the default Node project with a component, lifecycle routes, and a webhook route:

```bash quick-start=default
npm create clockify-addon@latest ./my-addon -- --key team-time
cd ./my-addon
npm install
# Configure PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN as described below, then start.
npm start
```

The default is `--runtime node --features all`. Give the key of your add-on in the Developer Portal
in place of `team-time`. Without `--key`, the manifest key is the placeholder
`replace-with-your-unique-addon-key`. Set your key before you install the add-on.

## Generate from a spec

Use a v2 spec to keep routes, settings, storage and the operations allowed in each
handler together. The compiler reads the add-on definition API from
`@apet97/clockify-addon-sdk` and the operation and event catalogs from
`@apet97/clockify115-sdk`. Install compatible builds of both beside
`create-clockify-addon`, in the project or in the directory that runs the CLI.
The original templates do not need them.

Until the versions that the generator writes to `package.json` are on npm, build
them from source as the [repository README](https://github.com/apet97/addon-ts-sdk#build-your-first-add-on)
shows (`npm run local:setup`, then `npm run build`) and start a project with `npm run local:new`.
Regeneration keeps
dependency specs that you changed. It does not add back a generated dependency
or script that you removed. `clockifyAddon.generated` in `package.json` records
the keys that the last generation wrote.

The generator owns the scripts that `npm run verify` and the Claude Stop hook
run, except `test`, and the Stop hook in `.claude/settings.json`.
`npm run spec:check` fails with `E_GENERATED_DRIFT` when one of them differs,
and regeneration restores them. It keeps your other scripts and settings, and
it adds each generated line that `.gitignore` or `.prettierignore` lacks.

Save this as `addon.spec.json`.

```json quick-start=spec:addon.spec.json
{
  "specVersion": 2,
  "key": "entry-audit",
  "name": "Entry audit",
  "runtime": "node",
  "store": "sqlite",
  "components": {
    "audit": { "type": "sidebar", "uses": ["workspaces.get"] }
  },
  "webhooks": {
    "count": {
      "events": ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"],
      "uses": ["timeEntries.get"]
    }
  },
  "settings": {
    "kind": "hosted",
    "actions": { "backfill": { "start": "backfill" } }
  },
  "jobs": {
    "backfill": { "concurrency": "one-per-workspace", "uses": ["users.list"] }
  }
}
```

```bash quick-start=spec
npx -p create-clockify-addon -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./entry-audit --spec ./addon.spec.json
cd entry-audit
npm install
npm run verify:fast
npm run studio
```

A new project passes `npm run verify:fast`. It prints a `pending` line for each
handler that lists operations in `uses` and is still the generated stub.
`npm run verify` fails on those handlers until you write them.

With no directory argument, `--spec` generates beside the input file. A spec
inside the target directory must be named `addon.spec.json`. The project
copy of `addon.spec.json` points to the installed
`create-clockify-addon/addon.spec.schema.json` for editor completion. Edit that
copy from then on. The manifest defaults to schema `1.6` and plan `FREE`.
`manifest.json` previews the compiled manifest at `https://addon.invalid`.
The running service uses your configured public origin.

### Implement handlers and regenerate

Each declaration creates a matching TypeScript file under `src/handlers/`.
For example, `src/handlers/components.audit.ts` can show the current workspace.
Pages return HTML.

```ts
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const audit: ComponentHandler<"components.audit"> = async (ctx) => {
  const workspace = await ctx.clockify.workspaces.get();
  return defineComponent({ ...page("components.audit"), body: workspace.name })(
    ctx,
  );
};
export default audit;
```

The generated signature limits `ctx.clockify` to this slot’s `uses` and binds
the workspace ID. Webhooks also get the declared events’ decoded payloads.
Managed settings infer `ctx.settings` from fields in tabs and groups. Pick
`kind: "hosted"` for a signed settings page with its own actions and views.
The SDK persists installations and removes them on deletion. Lifecycle
handlers run after those steps. The deletion hook has no Clockify client.

After you change the spec, run `npm run regenerate`, implement the new handler
files, review the files that `npm run doctor` reports as unused, run
`npm install` if `package.json` changed, then run `npm run format` and
`npm run verify`.

| Command               | Behavior                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run regenerate`  | Rebuilds `src/generated/` and `manifest.json` and creates missing handler files. It keeps existing handlers.                                         |
| `npm run doctor`      | Validates the spec and reports missing or unused handler files.                                                                                      |
| `npm run spec:check`  | Also reports missing, extra or edited generated files, verify scripts and Stop hook. Both checks are read-only.                                      |
| `npm run verify:fast` | Type-checks the project and checks generated files. The Claude Stop hook formats the project, then runs this and ESLint until they pass.             |
| `npm run verify`      | Adds ESLint, Prettier, the project's tests and up to 60 s of `npm run planted`. Fails while a handler that lists `uses` is still the generated stub. |
| `npm run planted`     | Plants bugs in copies of the project and warns for each one that no test notices. See [Planted bugs](#planted-bugs).                                 |
| `npm run format`      | Formats every file with Prettier. Run it when `npm run verify` fails on the format check.                                                            |
| `npm run dev`         | Reruns the offline test on changes using the local Clockify emulator.                                                                                |
| `npm run ready`       | Checks Marketplace readiness. See [Readiness](#readiness).                                                                                           |
| `npm run studio`      | Serves the add-on with page previews, events, state and checks at a local URL. See [Studio](#studio).                                                |
| `npm run deploy`      | Worker projects only: verifies, deploys with Wrangler and checks the deployed `/manifest`. See [Deploy](#deploy).                                    |

The generator owns `src/generated/`, `manifest.json` and the
`build-clockify-addon` skill in `.claude/skills` and `.agents/skills`. The skill
takes Claude Code and Codex from an add-on idea through the spec, handlers,
offline tests and readiness to deployment. Its task recipes are in
`node_modules/create-clockify-addon/skill/references`. Keep business logic in
handlers and shared code in `src/lib/`. After a rename, move your edits to the
new handler file and delete the old file.

### Pages, actions and jobs

`page(id)` from `src/generated/pages.js` gives each component and hosted
settings page its title, the default style `/assets/page.css` and the generated
`/assets/actions.js` script. Both come from `pageStyle` and `pageScript` in
`@apet97/clockify-addon-sdk/ui/blocks`, so the page can also use the tables,
lists and forms of that entry. The style follows the Clockify light and dark
themes, and the page CSP still allows only same-origin styles. The script adds
one button for each action that the page declares. A button posts to its action
with the viewer's token and shows a readable result: the job start or its
refusal reason, a returned string or `message` field, or the HTTP error. Nested
actions and views use the global paths `/actions/<id>` and `/views/<id>`. Set
`path` when two pages declare the same ID.

An action with `start` has no handler file. The generated handler starts the
named job and returns `{ status: "started", subjectId }` or the refusal.
Declare the operations on the job. The signed test checks that the job
starts and, on Node SQL stores, that it succeeds.

Set `every` to `hour` or `day` to start a job once per period for each active
installation, with the installation's token. A scheduled run uses the job name
as its subject ID and is skipped while the previous run is still running. Node
checks for due jobs every five minutes. Workers use the cron trigger in the
generated `wrangler.toml`. The signed test runs each scheduled job and checks
that it succeeds.

Set `icon` to an SVG file in the project. The add-on serves it at `iconPath`,
by default `/icon.svg`. Each component without its own `iconPath` uses the
add-on icon. Serve other `iconPath` values from your host. If the project does
not have the file yet, the generator copies it from beside the spec.

### Choose a runtime and store

Node projects require Node 24.15.0 or newer. For `npm start`, set
`PUBLIC_BASE_URL` and `CLOCKIFY_PARENT_ORIGIN` to exact HTTPS origins in
the host environment, `.env` on Node, or `.dev.vars` on Workers. With the
parent origin `https://developer.clockify.me`, also set `DEVELOPER_MODE=true`;
startup refuses the flag with any other parent. SQL stores
also need a stable `ADDON_KEY` containing 32 random bytes encoded as base64.
Keep it in a secret store. Offline tests use a fresh key.

| Runtime        | Store      | Configuration                                                                                                                               |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Node or Worker | `memory`   | Local development only. Jobs and migrations require SQL.                                                                                    |
| Node           | `sqlite`   | Set `DATABASE_PATH` to a file. Tests use a temporary in-memory SQLite database.                                                             |
| Node           | `postgres` | Set `DATABASE_URL` for the service. Export `CLOCKIFY_TEST_POSTGRES_URL` for tests to create and drop an isolated schema in a test database. |
| Worker         | `d1`       | `npm run deploy` creates the database and writes its ID over the placeholder in `wrangler.toml`. Miniflare supplies a local `DB` in tests.  |

The default `reconcile` webhook mode handles changes to an entity. Use `once`
when identical decoded payloads represent the same event. The generator hashes
the payload with sorted object keys. The SDK scopes the key to the installation,
path and event. For jobs, pick `parallel`, `one-per-job` or `one-per-workspace`,
or supply `initial`, `open`, `moves` and `kinds` for validation by `defineJobStates`.

### Diagnose a refusal

Errors include a code, the affected item and a reason. Leave `scopes` out to
derive the exact sorted set from all handlers. If supplied, it must match.

| Code                                               | What to check                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `E_SPEC_SCHEMA`, `E_WEBHOOK_EVENT_UNKNOWN`         | Check names, paths, route collisions and events. Only widgets take dimensions. The limits are one sidebar and 20 event subscriptions. |
| `E_STORE_RUNTIME`, `E_JOBS_MEMORY`, `E_JOB_STATES` | Check the store, state table, job name and concurrency policy.                                                                        |
| `E_OPERATION_UNKNOWN`, `E_OPERATION_UNREACHABLE`   | Choose an operation supported by the installed client and available to add-ons.                                                       |
| `E_OPERATION_UNVERIFIED`, `E_OPTIN_INVALID`        | Only unverified operations qualify for `acceptUnverifiedOperations`.                                                                  |
| `E_AUDIT_BRIDGE`, `E_HANDLER_DELETE_CLOCKIFY`      | Audit operations and Clockify calls from `lifecycle.deleted` are unavailable even with opt-in.                                        |
| `E_SCOPE_MISSING`, `E_SCOPE_UNUSED`                | Add the scope required by the named operation or remove the unused scope.                                                             |
| `E_RAW_TIME_WINDOW`                                | Read time entries with the helper the message names. Clockify reads a direct call's `start` and `end` on the caller's clock.          |
| `E_RAW_CLOCK`                                      | Read the time from `ctx.now()` and pass it to library code. The tests run the add-on on Clockify's clock, not the process's.          |
| `E_PLANTED_BUG`                                    | Write the check that the message names. See [Planted bugs](#planted-bugs).                                                            |
| `E_PLANTED_UNSTABLE`                               | Give the test fixed data. Its answers differ from run to run and hide the effect of the bug.                                          |
| `E_PLANTED_NONE`                                   | No test notices any planted bug. Compare an answer with a value that the test works out itself.                                       |
| `E_PLANTED_TEST`                                   | Do not read or change the text of `src` in a test. Use free ports and own files. List your own bug in `tests/planted.json`.           |
| `E_PLANTED`                                        | Repair the entry of `tests/planted.json` that the message names, or make the project's tests pass.                                    |
| `E_MISSING_HANDLER`                                | Run `npm run regenerate` to create the handler files.                                                                                 |
| `E_UNUSED_HANDLER`                                 | No slot uses the file. Move shared code to `src/lib/` or delete the file. Regeneration keeps it.                                      |
| `E_GENERATED_DRIFT`                                | Run `npm run regenerate` to restore the generated files, the verify scripts and the Stop hook.                                        |
| `E_SPEC_PEER`                                      | Install compatible builds of both SDK peers.                                                                                          |
| `E_SPEC_TARGET`                                    | Choose an empty directory or an existing spec project. The message names the file or folder to move.                                  |

### Deploy

`npm run deploy` runs `create-clockify-addon --deploy` in a Worker project. It
runs `npm run verify` and refuses to deploy when it fails, unless you add
`-- --force`. Then it creates the D1 database on the first deploy, applies a
`migrations/` folder if the project has one, sets `ADDON_KEY` as a Worker secret
when the Worker has none, deploys with `wrangler deploy` to the Worker named in
`wrangler.toml`, and checks that the deployed `/manifest` answers 200 and
validates. It prints the URL to install by URL in Clockify and never prints a
secret. Wrangler must be logged in (`wrangler login`). The steps, and the same
recipe for Node, are in the
[deployment guide](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md#deploy-a-workers-project).

### Planted bugs

A test that only checks "answers 200 and returns a list" passes with hours that are always 0.
`npm run planted` (`create-clockify-addon --planted`, `checkPlantedBugs()` from code) finds such
tests. It changes one thing in a copy of the project, runs the project's tests on the copy and
expects one of them to fail. Three kinds of bugs are tried, in this order:

- Bugs in the kit's helpers that the add-on calls: the period is one day or one week early, the
  time zone is ignored, the end of a list is lost, deletes are lost, a running timer counts, an entry
  exactly on a bound is wrong, or the entries belong to another user. Only the bugs that the add-on's
  code can meet are tried. For example, a period that the add-on reads in UTC on purpose gets no
  time-zone bug. Each file of `src` that imports the helper gets the bug by itself, so a test of one
  file does not hide another one.
- At most 20 bugs in the add-on's own code: `<` for `<=`, `+` for `-` in arithmetic on time, and a
  length that is always 0. Only places where the changed value differs in some test are used. A
  `note` lists the others: limits that no test has as an exact value, code that no test runs, and
  places after the first 20. They are no warnings, because some limits cannot be reached.
- The bugs that `tests/planted.json` lists. Each entry is
  `{ "bug": "a report without the last day", "file": "src/lib/report.ts", "from": "day <= last", "to": "day < last" }`,
  and `from` must occur in the file exactly once. The changed file must compile.

A test notices a bug when it fails twice with the bug, and the unchanged copy passes the same test
twice at the same time. A test that fails there needs a port, a file or much time for itself. It is not
used, with `warning E_PLANTED_TEST`.

A missed bug prints `warning E_PLANTED_BUG` with the place, what somebody would see, and what to
check. `npm run verify` still passes. `npm run ready` and `--workflow verify` fail.

`npm run verify` ends with `npm run planted -- --within 60`. After 60 s it stops and prints how many
of the bugs it tried. That is no warning. `npm run planted`, `npm run ready` and `--workflow verify`
try every bug, which can take some minutes in a project with slow tests.

A bug in the first two kinds is missed only with a reason. Either no test runs the code or
has the data that the bug needs, or the bug changes an answer of the add-on, a write to Clockify or a
write to its store, `ctx.storage` included, in two runs, while the runs without the bug agree. When
the runs without the bug differ, the bug gets `warning E_PLANTED_UNSTABLE`. A bug that changes nothing of
this is printed as a `note`, because the changed code can mean the same. A run in which no test notices any
bug gives `warning E_PLANTED_NONE`. All these warnings except `E_PLANTED_TEST` fail `npm run ready`.

All test processes start at the same time of the clock, so a shown minute is the same in each run.

The tests run on a copy of `src`. A test must not read the text of `src`: the check leaves out a
test that fails in an unchanged copy, with `warning E_PLANTED_TEST`. The planted code exists only in these
copies (`.planted-*`, deleted at the end). Neither package can switch a bug on in an add-on.

### Readiness

`npm run ready` runs `create-clockify-addon --ready`. It prints one line for
each check and exits with code 1 if a check fails. Add `--json` for a report
that a tool can read. The checks are:

- `spec`: the spec, handlers and generated files agree, as in `spec:check`.
- `source.*`: files in `src/`, except `src/generated/`, have no fixed Clockify
  hosts, tokens, private keys, fixed IDs or log calls that name a token.
- `plan`: each operation in a `uses` list is available on
  `minimalSubscriptionPlan`, from the recorded plan evidence in
  `@apet97/clockify115-sdk`.
- `storage` and `deployment`: the store keeps installations, `.gitignore`
  excludes `.env` and `.dev.vars`, and a D1 project has a real database ID, a
  cron trigger for scheduled jobs and no `ADDON_KEY` in `wrangler.toml`.
- `scopes`: the static scope check of `--check` and `checkAddonScopes()`. Each
  handler calls exactly the operations in its `uses` list, and each manifest
  scope is needed by one of them. A call of a kit or SDK helper counts as the
  operations that the package's `helper-operations.json` lists for the helper.
  A direct `timeEntries.listForUser` call that can send `start` or `end` fails
  with `E_RAW_TIME_WINDOW`, unless a `// raw-time-window: <reason>` comment
  above it accepts it; the check prints each accepted call. A read of the
  process's own clock in the code a handler reaches (`Date.now()`, `new Date()`
  without an argument, `performance.timeOrigin`) fails with `E_RAW_CLOCK`,
  unless a `// raw-clock: <reason>` comment above it accepts it: a handler
  reads the time from `ctx.now()`. It fails when it cannot run.
- `planted`: a test notices each [planted bug](#planted-bugs), all of them tried. It runs after the runtime checks.
- `key`: the manifest key is not the placeholder `replace-with-your-unique-addon-key`.
- `listing`: the manifest has a description and an icon.
- Runtime checks: the add-on runs in the local emulator. It must serve its
  manifest, send HSTS, refuse unsigned requests, requests from another
  signing key and deliveries that name another workspace, render each page with the Clockify frame policy, follow page
  access levels, accept the example deliveries, run scheduled jobs, and delete
  the installation on removal. A PostgreSQL project needs
  `CLOCKIFY_TEST_POSTGRES_URL` for these checks. A D1 project runs them in
  `miniflare`, which needs Node 22.19 or later. When they cannot start, or the
  add-on process stops first, the `runtime` check fails with the reason: a Node
  version, an SDK that does not load, or the exit code and first error lines.
- `tokens.stored`: no table of the database holds the installation token in
  plain text, read just before removal.
- `lifecycle.cleanup`: after removal, no row of any table in the database holds
  the workspace's ID in any column. The tables come from the database's own
  catalogue, not from the spec, so a table keyed by another column name fails
  too. A catalogue that cannot be read fails the check. It is skipped when the
  add-on stored no row of the workspace, other than its installation, before
  removal.
- `performance`: each page, lifecycle and webhook request answers within
  2000 ms. The Marketplace asks for fast responses without a number, so this
  budget is local.
- `logs.redacted` and `errors`: no token or key appears in the output or in an
  error report during the run.
- `dependencies`: `npm audit` finds no high or critical vulnerability in
  production dependencies. Without network access this check is a warning.

Each check has `guidance`, the Marketplace page that it enforces
(`readinessGuidance` maps check IDs to pages). `--ready` prints it under each
failed check.

`checkAddonReadiness` takes a `signal`. When it aborts, the add-on process
drops its PostgreSQL schema and stops, and the call rejects with the abort
reason. The process also drops the schema when it receives `SIGINT`, `SIGTERM`
or `SIGHUP`.

The Developer Portal also asks for descriptions, a privacy policy, screenshots
and pricing. Enter them yourself. The checker never contacts the Marketplace.

### Studio

`npm run studio` runs `create-clockify-addon --studio` and prints a local URL,
by default `http://127.0.0.1:4747/__studio`. Set another port with `--port`,
or `--port 0` for a free one. The add-on, its pages and the Clockify emulator
share that origin, so no account, tunnel or Marketplace listing is needed. The
emulator answers under `/api/v1`, `/report/v1`, `/pto`, `/locations` and
`/screenshots`, so add-on routes there cannot be reached in the Studio. It
answers only calls that carry an add-on token, and the Studio refuses requests
from other sites. The page:

- previews each component and a hosted settings page, signed for the chosen
  role and theme, with the emulator's synthetic workspace data;
- installs, deactivates, activates and deletes the add-on, and saves managed
  settings from a form built from the manifest;
- sends each webhook example, or your edited payload, and sends it again with
  the same idempotency key;
- starts due scheduled jobs, or starts them as if a period had passed;
- shows each page's answer, the Clockify API calls the add-on made and whether
  the emulator answered each from a recording, the stored installation and
  settings, the activity and the add-on's logs, including the SDK's one-line
  report of each failure, with tokens and keys masked;
- lists each operation in a `uses` list with the SDK's evidence for the chosen
  role and plan. The emulator answers from recordings made on a trial
  workspace, so a recorded response keeps its trial plan;
- shows the readiness checks, without `npm audit`.

The Studio restarts the add-on and reruns the checks after each change in
`src/`, `addon.spec.json`, `manifest.json`, `package.json`, `wrangler.toml` or
`.gitignore`. A change stops the checks still running for the previous version,
and an add-on that does not start within 60 seconds is stopped. Its store is
temporary, so each restart begins with a new installation. A PostgreSQL project
needs `CLOCKIFY_TEST_POSTGRES_URL` and gets a schema that the Studio drops when
it stops, after waiting at most 3 seconds for a running action and 3 seconds
for running jobs. A D1 project needs Node 22.19 or later.

Tools can start it from code. `onEvent` receives each restart, start failure,
unexpected stop, readiness report and watch error:

```ts
import { startAddonStudio } from "create-clockify-addon";

const studio = await startAddonStudio({ directory: "./entry-audit", port: 0 });
console.log(studio.url);
await studio.close();
```

### Request workflow

`--workflow` takes a plain-language request to a verified add-on, one command per step:
`start --request "<text>"`, `propose`, `approve --by "<reviewer>" [--unattended]`, `generate`,
`verify [--no-offline]`, `audit` and `preview [--dry-run]`. `--workflow run` runs them in order and reports the step where
it stopped and what to do next; it never approves or deploys. The request, the invariants
(`workflow/invariants.ts`), the generated proposal (`workflow/PROPOSAL.md`) and the approval
(`workflow/approval.json`) live in `workflow/`, which the generator leaves alone.

```bash
npx create-clockify-addon ./short-entries --workflow start --request "List time entries shorter than an admin-set minimum on an admin sidebar page."
# write addon.spec.json and workflow/invariants.ts, then:
npx create-clockify-addon ./short-entries --workflow propose
npx create-clockify-addon ./short-entries --workflow approve --by "Reviewer Name"
npx create-clockify-addon ./short-entries --workflow run
```

The proposal lists the spec, the plan of API effects from the behaviour model (each operation's
effect, scope and retry safety with its evidence label), the invariants and the risks. A change to
the request, spec or invariants after approval makes `generate`, `verify`, `audit` and `preview`
refuse with `E_WORKFLOW_UNAPPROVED`. `approve` shows the proposal digest and asks for a one-time
code at an interactive terminal, and refuses in agent or CI runs; `--unattended` records an
approval marked `mode: "unattended"`, which the audit reports as a warning and the preview as a
blocker. `verify` runs `npm run verify` with the generated scripts, then the approved
`workflow/invariants.ts` from its own runner, so an edited invariants test cannot hide a broken
rule. It fails when a [planted bug](#planted-bugs) goes unnoticed. `preview` writes `dist/preview/` with a self-contained bundle and `preview.json` holding the
exact deploy commands, and fails until verify and the audit have passed for the current code;
`--dry-run` starts a Node bundle offline and compares its manifest. The functions `startAddonRequest`, `proposeAddon`, `approveAddon`,
`generateApprovedAddon`, `verifyAddon`, `auditAddon`, `buildPreview` and `runWorkflow` do the same
from code. The [request guide](../docs/guides/request-to-addon.md) explains each step.

### Generate programmatically

```ts
import {
  checkAddonReadiness,
  generateFromSpec,
  checkGeneratedAddon,
  doctorAddonSpec,
} from "create-clockify-addon";

const directory = "./entry-audit";
await generateFromSpec({ directory, spec: "./addon.spec.json" });
await doctorAddonSpec({ directory });
const { manifest, handlers, scopes } = await checkGeneratedAddon({ directory });
const { ready, checks } = await checkAddonReadiness({
  directory,
  audit: false,
});
```

Pass an `AddonSpec` object or file path as `spec`. Calling `doctorAddonSpec({ spec })`
with an object and no directory validates the input before generation.
`doctorAddonSpec` also accepts an `operations` catalog to validate against
another client build. The three functions return an `AddonSpecReport`. Catch
`AddonSpecError` to read `code`, `item` and `reason`. Pass `sdkSpec`,
`clientSpec`, `testkitSpec` or `creatorSpec` to `generateFromSpec` to write
that dependency spec, for example a `file:` tarball. An explicit value
replaces the current one on regeneration.

## CLI options

Pass creator options after npm's `--` separator. Separated values work:

```bash quick-start=separated
npm create clockify-addon@latest ./my-addon -- --runtime node --features all --key team-time
```

Equals forms work too:

```bash quick-start=equals
npm create clockify-addon@latest ./my-addon -- --runtime=worker --features=minimal --key=team-time
```

| Runtime  | Features  | Generated project                                                            |
| -------- | --------- | ---------------------------------------------------------------------------- |
| `node`   | `all`     | Node HTTP bootstrap, component, `INSTALLED`/`DELETED`, and webhook routes    |
| `node`   | `minimal` | Node HTTP bootstrap, component, and readiness route                          |
| `worker` | `all`     | Fetch/Worker bootstrap, component, `INSTALLED`/`DELETED`, and webhook routes |
| `worker` | `minimal` | Fetch/Worker bootstrap and component route only                              |

Set `--schema-version` to `1.5` (default), `1.5.1`, or `1.6`. Use `--key` for the unique
manifest key, `--name` for its display name, and `--plan` for the minimum subscription plan. The CLI accepts `FREE`, `BASIC`
(default), `STANDARD`, `PRO`, or `ENTERPRISE`, case-insensitively. Keys are 2–50 characters
and display names are 1–50 characters. Both must contain a non-whitespace character.

Run `npm create clockify-addon@latest -- --help` for the complete usage. Unknown flags, missing or
unsupported option values, and missing or extra target directories exit non-zero and print usage.
The creator also refuses to overwrite a non-empty target directory.

## Generated project

The four template variants use this layout.

```text
my-addon/
├── .gitignore
├── .env.example
├── README.md
├── package.json
├── tsconfig.json
├── wrangler.toml   (worker runtime only)
└── src/
    ├── addon.ts
    └── index.ts
```

- `src/addon.ts` builds the manifest for the selected schema and registers the routes shared by both runtimes.
- `src/index.ts` starts the Node HTTP server or exports the Fetch/Worker handler.
- `wrangler.toml` (worker runtime only) sets `main`, `compatibility_date`, and the project name so
  `npm start` (`wrangler dev`) and `wrangler deploy` work without extra flags.
- `package.json` installs the published SDK and provides `typecheck` and `start` scripts.
- The generated README explains the selected runtime, request flow, and production checklist.

## Configuration

For local Node development, copy `.env.example` to `.env` once, then edit the copy. The host
can also supply the variables directly. The generated `.gitignore` excludes local environment
files. Configure the manifest key with `--key` or edit `src/addon.ts`.

| Variable                     | Purpose                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`            | Public HTTPS origin used in the generated manifest                                      |
| `CLOCKIFY_PARENT_ORIGIN`     | Exact Clockify origin that embeds the component; no wildcard or path                    |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | Allows request-derived canonical loopback origins for explicit local Worker development |
| `ALLOW_EPHEMERAL_STORAGE`    | Enables the generated in-memory all-features store for local development only           |

Use `https://developer.clockify.me` as the parent origin for a developer workspace and
`https://app.clockify.me` for the production Clockify app.

## Runtime commands

After installing dependencies and supplying the environment:

- Node projects run `npm start`, which executes `node --import tsx src/index.ts` and listens on `PORT` or `8080`.
  `PORT` must be a decimal integer from `0` through `65535`; `0` asks the OS for an available port.
- Worker projects run `npm start`, which executes `wrangler dev` using the generated `wrangler.toml`.
  Put local Worker bindings in `.dev.vars`.

Node also serves `GET /healthz` and drains active connections for up to ten seconds on
`SIGTERM` or `SIGINT`. Request `GET /manifest` at the local URL printed by the runtime before configuring Clockify.

## Programmatic usage

The ESM-only package also exposes a typed programmatic API for tooling:

```bash quick-start=programmatic
npm install create-clockify-addon
```

```ts
import { scaffoldClockifyAddon } from "create-clockify-addon";

await scaffoldClockifyAddon({
  directory: "./my-addon",
  runtime: "worker",
  features: "minimal",
  schemaVersion: "1.5.1",
  key: "team-time",
  name: "Team Time",
  plan: "BASIC",
});
```

`CreateClockifyAddonOptions` describes these inputs. `ScaffoldClockifyAddonOptions` is a type
alias for the same shape. Use uppercase plan values in programmatic calls.

Importing `create-clockify-addon` leaves the project untouched. The optional
`sdkSpec` field lets repository tooling substitute a packed SDK. Generated
templates use `^1.4.0` by default.

## Before production

The generated factory accepts `createAddon(environment, dependencies?, requestUrl?)`. To
supply dependencies at startup, use `startNodeAddon(environment, dependencies)` on Node or
`createWorker(dependencies)` on Workers. A test can inject a `signatureParser` for its test
keys. Node also accepts an optional `readinessCheck`.

For an all-features deployment, supply:

- `installationStore` backed by durable encrypted storage. The installed handler saves the
  credential, webhook tokens, payload `apiUrl`, and signed `backendUrl` together.
- `idempotencyStore` with an atomic `claimState` operation and owner-checked completion and release.
- `onWebhook(payload, claims)` to finish or durably enqueue work within the 30-second lease.
  A completed duplicate gets 204. A duplicate with work still in progress gets 503.
- Optional `onDeleted(payload, claims)` for repeatable cleanup after the installation row is deleted.

Keep `ALLOW_EPHEMERAL_STORAGE=false` in production. Set it to `true` only for local
development where restarting the process or Worker isolate can discard the records and leases.

Minimal projects do not generate lifecycle or webhook routes. Follow the same storage and
idempotency requirements if you add those routes later.

## Builder guides

The repository guides own the complete installation, UI, lifecycle, webhook, and deployment flow:

- [Getting started](https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md)
- [How a Clockify add-on works](https://github.com/apet97/addon-ts-sdk/blob/main/docs/how-an-addon-works.md)
- [Installation and storage](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/installation-and-storage.md)
- [Components and UI](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/components-and-ui.md)
- [Webhooks and idempotency](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/webhooks-and-idempotency.md)
- [Deployment and operations](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md)

## Repository development

From a repository checkout, run the creator directly with:

```bash
node ./create-clockify-addon/bin/create-clockify-addon.mjs ./my-addon
```

Repository verification packs both packages, imports the installed creator artifact, generates all
four variants, installs the packed SDK, executes the Node scaffolds and real local `workerd` routes,
and separately Wrangler-dry-runs both Worker entry points. Generated projects do not rely on
monorepo source imports.

With the built client and testkit that `npm run local:setup` links, the
same gate also packs both peers and exercises all five spec targets. The
PostgreSQL run requires a PostgreSQL 16 test database.
