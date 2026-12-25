# Quality Gates: @apet97/clockify-addon-sdk

What each repository gate proves, and which freshness checks stay manual. Builders need the focused commands of the task guides, not this inventory.

The root script `npm run ci:verify` is the canonical local gate, and the CI jobs run its parts. It runs the package checks through npm workspaces, includes each step of the package's `prepack` chain, and checks the installed packages. Its last step, `npm run verify:formal`, needs Java and the pinned TLC jar. Scaffold installs and npm audits depend on external registry state.

## Setup

The build uses the declarations of the built `@apet97/clockify115-sdk`, and integration tests use `@apet97/clockify115-testkit`. Set `CLOCKIFY_TEST_POSTGRES_URL` to an isolated PostgreSQL 16 test database whose user can create and drop schemas and databases: tests that need it fail without it. SQLite and Miniflare D1 use disposable local databases.

Both packages come from `clockify-ts-sdk`, at the commit that `.clockify-ts-sdk-ref` names.
You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later. You also need Git and Make.

```sh
npm ci
npm run local:setup
npm run build
```

`local:setup` prints its mode and the reason.

| Mode                               | When                                                                          | What `local:setup` does                                                                                                                                                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fetched                            | `CLOCKIFY_TS_SDK_DIR` is not set and there is no sibling `../clockify-ts-sdk` | Fetches exactly the pinned commit into a temporary folder under `.sdk/`, runs `npm ci`, `make sdk-wrapper-build` and the testkit build, writes `build.json` and renames the folder to `.sdk/<commit>/`. The checkout is `.sdk/<commit>/clockify-ts-sdk`. |
| Paired (work on both repositories) | Otherwise. The checkout is `CLOCKIFY_TS_SDK_DIR`, else `../clockify-ts-sdk`   | Refuses a checkout that lacks the pinned commit. Builds it only when it has no build. Ends with "Not ready" and `npm run pair:build` when no record knows the build.                                                                                     |

In the fetched mode, git ignores `.sdk/`. A later run changes nothing when the checkout is clean, at the pin and equal to its record. Otherwise it fetches and builds again. It removes every other entry of `.sdk/`: the build of an earlier pin, or a run that stopped.

In both modes, `local:setup` links `node_modules/@apet97/clockify115-sdk` and `node_modules/@apet97/clockify115-testkit` to the `wrapper` and `testkit` folders of the checkout. `npm ci` removes the links, so run `local:setup` again after it.

To verify the exact pair, run:

```sh
npm run pair:check
npm run verify:fast
npm run verify:examples
npm run pair:check
```

`pair:check` prints the mode and repairs nothing. It fails on a missing Git checkout, changed source, wrong commit, wrong link or a build that differs from its record. The record holds the commit and hashes of the generated sources and both distributions.

- Fetched mode: the checkout must be at the pin. The record is `.sdk/<commit>/build.json`. `pair:build` does what `local:setup` does.
- Paired mode: the pin must be the checkout's HEAD or an ancestor. The record is `node_modules/.clockify-pair.json`. `pair:build` rebuilds the client and testkit from the clean checkout and writes the record by renaming a unique temporary file after the checks pass. Inspect a directory or link at the record path before a rebuild. For a missing generated tree, rebuild the pair.

`npm run pair:test` reproduces these failures, and the fetched setup, safely.

### The SDK pin

`.clockify-ts-sdk-ref` is the one source of the pin: a 40-character clockify-ts-sdk commit. `npm run pin:sdk` writes it from the clean paired checkout's HEAD. In the paired mode, `pair:build`, `pair:check` and `verify:quick-start` accept a pin that is the paired HEAD or an ancestor. So a branch that did not move the pin stays valid after the SDK merges ahead of it. The fetched mode and CI use exactly the pin.

When two merged branches both moved the pin, the `clockify-ts-sdk-ref` merge driver in `.gitattributes` resolves it. It takes the newer pin when one contains the other, else to the paired SDK HEAD when that contains both (merge clockify-ts-sdk first). Otherwise it stays a conflict: run `npm run pin:sdk`. `pin:sdk` and a paired `pair:build` register the driver in the clone's Git config. The driver and `pin:sdk` need the paired mode, because a fetched checkout has no history. A `merge=ours` rule was rejected: it can keep the older commit and drop the other branch's SDK change without notice.

### The pin in CI

Each workflow job gets the SDK as a fresh clone does: `npm ci` and `npm run local:setup`. No job checks out `clockify-ts-sdk`, so CI runs in the fetched mode at exactly the pin. Around the setup, an `actions/cache/restore` step with the id `sdk-cache` restores `addon-ts-sdk/.sdk`, and an `actions/cache/save` step saves it when the key was new. The key holds the runner OS and the hash of `.clockify-ts-sdk-ref`. So the first run after a pin move builds the SDK, and later runs restore it and check it against its record. The save step follows the setup, so a job that fails later still leaves the build.

`pair:check` reads both workflow files and fails when a job differs from this. In the workflow files:

- Do not put the pin or `CLOCKIFY_TS_SDK_DIR`.
- Do not check out `clockify-ts-sdk`: a checkout beside this one switches the setup to the paired mode.
- Do not write to the environment file through `GITHUB_ENV`, `github.env` or `github['env']` before the setup.

Action names are case insensitive. The check reads the workflow declarations and cannot predict changes by external actions.

## The `ci:verify` steps

For daily SDK work, run `npm run verify:fast` from the root: type-check, generated drift, the local Clockify replay tests, build and `verify:dist`, without pack, package consumer, audit or live-schema checks.

`ci:verify` runs in this order.

1. **`npm run proofs:check`**: the proof list in `package.json` has at least one entry, and each entry names an npm script and explains its purpose. It also tests this check. `npm run proofs` lists the commands.
2. **`npm run ship:test`**: runs `scripts/ship.sh` (the push to `main` that then follows CI and names each scheduled check whose latest run is red) against a disposable remote and a stand-in for the GitHub CLI.
3. **`npm run pair:test`**: the pair check finds changed source, links and output in a disposable checkout, and `local:setup` fetches and builds the SDK in a fresh copy with no sibling.
4. **`npm run bench:agents:test`**: the statistics and scoring of the agent benchmark, that a timed-out or interrupted run leaves no process, that a run keeps its source, its server log, the result of its own verify and the emulator's refusals, and that the workspace and the tokens of the hidden tests are as Clockify's.
5. **`npm run verify:deps`**: `npm ls --workspaces --depth=0` resolves the workspace dependency tree.
6. **`npm run type-check`**: `tsc -p tsconfig.typecheck.json` compiles `src`, the generator and `snippets`. `tsc -p tsconfig.tests.json` compiles every file under `tests` as ESM, as Vitest runs it, with the probes `tests/types/*.probe.ts`. `tests/typecheck-gate.test.ts` checks the compiler's file list. A weakened handler, job, UI or bridge type must fail its negative probes.
7. **`npm run verify:generated`**: verifies schema provenance, generates into a temporary directory, compares with the committed `src/clockify/generated/**` and removes the files.
8. **`npm run verify:marketplace-docs`**: the captured Marketplace files match their provenance.
9. **`npm run verify:docs`**: active Markdown links and anchors, required builder navigation, the `@AGENTS.md` pointer in `CLAUDE.md`, stale claims and stale agent documents. Captured upstream snapshots, generated evidence, historical plans, archives and ignored local notes are outside the set.
10. **`npm run build`**: ESM and CJS output with declarations. It also writes `src/clockify/generated/**` and `helper-operations.json` again. So `verify:generated` must come first: after a build it compares new files with new files and misses a stale committed file.
11. **`npm run harness:test`**: the type check and the tests of the [development harness](#manual-checks), offline against the emulator. It imports the built SDK.
12. **`npm run live-smoke:test`**: each scenario of the [live smoke run](#live-smoke-run) against the twin, with PostgreSQL. It takes about 40 seconds, of which `migration-kit` waits 30 for its final check.
13. **`npm run test:coverage`**: the Vitest projects `node` and `workerd` with V8 coverage of SDK source, without generated files, declarations and `src/testing/`. Floors: 97% statements, 92% branches, 98% functions, 98% lines. `npm run test:minimum` builds and runs the `node` project. `npm run test:replay` is the focused Clockify replay: component auth token, installed lifecycle, stored-token webhook verification and negative token and workspace cases.
14. **`npm run lint`**: ESLint on the SDK, repository scripts, creator and Workers source. `repo/no-after-use-effect` rejects the unsupported `afterUseEffect` API. TypeScript files also fail on `@typescript-eslint/switch-exhaustiveness-check` and `@typescript-eslint/no-unnecessary-condition` (`addon-sdk/tsconfig.eslint.json`).
15. **`npm run format:check`**: `addon-sdk/`, `scripts/`, `create-clockify-addon/` and `workers-compat/`. Vendored Marketplace docs, manifest schemas, generated models, build output, coverage and tarballs are ignored.
16. **`npm run verify:public-api`**: the built ESM declarations of all 20 [JavaScript entry points](../../addon-sdk/docs/api-reference.md#entry-points) match `addon-sdk/public-api.snapshot.md`. The snapshot follows relative re-exports and imported base interfaces, with inherited runtime options. For an intended API change, run `npm run build`, then `npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update`, and commit the snapshot diff.
17. **`npm run verify:dist`**: imports the built ESM and CJS and boots the README quick start. A green `build` does not prove that the package imports.
18. **`npm run audit:prod`**: `npm audit --omit=dev --json`.
19. **`npm run audit:all`**: `npm audit --json`. Both audits must report 0 vulnerabilities.
20. **`npm run test:creator:1`**: the first shard of the Vitest projects `creator` and `built`. `creator` holds each test file that uses `create-clockify-addon`, and `addon-sdk/vitest.config.mts` finds them by content. `built` (`addon-sdk/tests/*.built.test.ts`) runs generated projects against the built SDK, so `npm run build` comes first. These tests type-check whole projects and take most of the suite's time. `addon-sdk/tests/by-time.mts` divides the files between the shards by the time that they take. A new test file needs no entry there.
21. **`npm run test:creator:2`**: the second shard.
22. **`npm run test:creator:3`**: the third shard.
23. **`npm run test:creator:4`**: the fourth shard.
24. **`npm run pack:dry-run`**: lists the contents of both packages, without the `prepack` scripts, because `ci:verify` runs those steps itself. The [release record](release-readiness.md#expected-package-shape) has the expected contents.
25. **`npm run verify:package-lint`**: packs both artifacts with `--ignore-scripts`, then runs `publint --strict` and Are The Types Wrong on each tarball: the Node16 profile for the dual-format SDK, `esm-only` for the creator. Node10 findings do not block, because Node 22 is the oldest version that the packages run on.
26. **`npm run verify:package-consumer`**: installs the packed SDK into temporary ESM and CJS consumers, runtime and TypeScript. It imports every JavaScript entry point, checks `generated.v1_5`, signs and verifies JWTs through `jose@6` dynamic imports and boots a `/manifest` server. Standalone consumers check the stores, jobs and component UI with `skipLibCheck: false` and no optional peers. When the client is available, a separate consumer links it, compiles both formats and exercises the bridge, the definition and the Node and Worker runtimes.
27. **`npm run verify:scaffolds`**: see [Scaffold gate](#scaffold-gate).
28. **`npm run verify:quick-start`**: see [Quick-start gate](#quick-start-gate).
29. **`npm run verify:examples:1`**: the first ninth of the examples and of the shapes in `create-clockify-addon/shapes`. Each example runs its `npm run verify`: it type-checks, checks that spec, handlers and generated files agree (`spec:check`; `examples/e2e` has no spec), lints, checks formatting and runs its tests. Each example with a spec, and a new project from each shape, then runs `npm run planted` with every planted bug. Each `E_PLANTED` line fails here, also one that is only a warning in a project. `npm run verify:examples` runs all nine parts. `scripts/verify-examples.mjs` finds the projects and divides them by the time that they take, so a new example or shape needs no entry. An example that takes longer than 450 s is several items: its checks, and as many parts of its planted bugs as `scripts/ci-times.json` shows, each with `npm run planted -- --part <number>/<of>`. The script checks two items at once, the planted bugs of each on three cores, and each line of its output begins with the name of the project.
30. **`npm run verify:examples:2`**: the second part.
31. **`npm run verify:examples:3`**: the third part.
32. **`npm run verify:examples:4`**: the fourth part.
33. **`npm run verify:examples:5`**: the fifth part.
34. **`npm run verify:examples:6`**: the sixth part.
35. **`npm run verify:examples:7`**: the seventh part.
36. **`npm run verify:examples:8`**: the eighth part.
37. **`npm run verify:examples:9`**: the ninth part.
38. **`npm run verify:formal`**: the bounded models. See [Independent checks](#independent-checks).

### Scaffold gate

The gate packs the SDK, the creator, and the built `wrapper` and `testkit` of the linked clockify-ts-sdk checkout, from disposable copies. It installs the creator tarball into a temporary runner and makes a project from each shape there.

Then it generates and installs five spec projects: Node with memory, SQLite or PostgreSQL, and Workers with memory or D1. It regenerates after edits, checks handlers and resolves installed exports. Most handlers stay generated stubs, so `npm run verify` must fail on them. Then each project passes `verify:fast`, `test`, `lint` and `format:check`. Signed tests exercise all component types and webhook events across the projects. In the SQLite project, the gate replaces the generated job start with a plain reply and requires the generated test to fail.

It starts the Node projects with memory and SQLite. Wrangler dry-runs bundle both Worker projects. Each bundle passes an AST inspection and runs in real `workerd`. Each started project must serve a manifest that the packed SDK accepts, answer 404 for an unknown path and 401 for each page without a token. Without `PUBLIC_BASE_URL`, Node does not start and a Worker answers 503.

PostgreSQL needs version 16 and a clean temporary schema. The gate fails without the linked checkout or `CLOCKIFY_TEST_POSTGRES_URL`, and prints five `PASS` lines on success.

### Quick-start gate

The gate packs the SDK, the creator, and the built `wrapper` and `testkit` of the linked checkout, which must be at the commit in `.clockify-ts-sdk-ref` or a descendant. A local registry serves each tarball as the latest version of its package, beside the npm versions, so npm resolves every documented range as after publication.

1. In a temporary folder, it runs each block marked `quick-start=<flow>` in the README files, the getting-started guide and the creator README, in document order. It sets `PUBLIC_BASE_URL`, `CLOCKIFY_PARENT_ORIGIN`, `ALLOW_EPHEMERAL_STORAGE=true` and a random `ADDON_KEY`. It follows `cd`, starts `npm run studio -- --port 0` and requires its page. It sends `curl` to the port of the started project and requires JSON. The `curl https://<your public host>/manifest` step needs a public HTTPS URL, so the gate leaves it out.
2. After each `npm install`, each installed package must have the packed version.
3. It starts each generated project, after `npm install` when the flow does not install it. It starts a Node project with `npm start` and a free `PORT`, a Worker project with `npm start -- --ip 127.0.0.1 --port <port>` (`wrangler dev`) and a `.dev.vars` file.
4. Within `SERVER_START_TIMEOUT_MS`, the project must serve `GET /manifest` on 127.0.0.1 with `baseUrl` equal to `PUBLIC_BASE_URL`. For a spec project, key, name, component types, webhook events and settings must match `addon.spec.json`. In a spec project, an unknown path must answer 404 and each page without a token 401. A `/healthz` route must answer `{"status":"ok"}`. Then the gate stops the project.
5. It runs the `verify:registry` consumer checks against the same registry.

It reports the release line of `@apet97/clockify115-sdk`. It fails when a breaking change in its changelog stays on the line of an earlier npm version: under 1.0.0, a breaking change needs a new minor version.

## Independent checks

`npm run verify:formal` checks storage, leases, database migrations, retries, webhook authentication, atomic registration, the client bridge, jobs, add-on definitions and spec generation.

- `npm run verify:formal -- --check generator` compares the editor schema with the manifest and installed catalogs, exercises refusals and verifies that regeneration keeps handlers.
- The definition checks use a loopback HTTP server for early request IDs and for shutdown with an active connection.
- The job checks cover generation changes on reinstall, takeover at the exact deadline, bounded row processing and delayed read-back.
- Each PostgreSQL group uses a fresh schema, drops it on exit and queries the catalog for removal (`postgresSchemaCleaned` in the group bounds).
- Pinned TLC checks five webhook invariants and eleven job invariants. The job model runs with a two-tick lease and with a one-tick lease. Each run reports its state counts.

The full gate and single selectors fail on a blocked group or an empty property list. `npm run verify:formal -- --check tla` checks the local Java and TLC setup. For partial local diagnosis only, `--allow-blocked` permits blocked groups and keeps their status in the report. Errors and invariant failures still fail. The [project-local skill](../../.claude/skills/verify-clockify-addon-invariants/SKILL.md) has the bounds, prerequisites and how to read counterexamples.

The [Workers compatibility workflow](../../.github/workflows/workers-compat.yml) builds the SDK and uses the independent `workers-compat/` lockfile to run workerd tests, bundle the fixture and audit production and full Workers dependencies. `verify:scaffolds` separately exercises generated Worker projects.

## Manual checks

- **`npm run verify:schema-live`**: all six live schema versions (1.2 to 1.6, with 1.5.1) match the vendored schemas structurally, and the unsupported-version probe (1.7 by default) returns HTTP 400. It is outside `ci:verify`, so the gate runs without Clockify. `.github/workflows/schema-live.yml` runs it on Mondays, on manual dispatch and (non-blocking) on pull requests that touch vendored schemas or generated manifest code. Triage a failure as upstream drift or a network outage, not as an SDK regression.
- **`npm run release:preflight`** and **`npm run verify:registry`**: the registry checks of a release, before and after publication. They depend on registry state, so they stay outside `ci:verify`, `release:verify` and pull-request CI. The [release record](release-readiness.md#future-release-checklist) has the procedure and the documentation-only case.

Green local gates and `release:preflight` show only that a workspace version is a verified, unpublished candidate. Publication, registry consumption, Marketplace submission and authenticated Clockify behavior need the receipts in the [release record](release-readiness.md).

## Dependency freshness

`.github/dependabot.yml` checks npm and GitHub Actions weekly. Root npm updates are grouped into SDK-tooling, Vitest and SDK-runtime pull requests. The tooling group accepts only minor and patch updates. Vitest and its coverage package move together, also to a new major, because the coverage package accepts only the Vitest of its own version. The `workers-compat` lockfile has its own group. Keep `@types/node` on the Node 22 runtime floor (`^22`) unless the support policy changes. Keep TypeScript on major 6 until its next major has its own review. Dependabot ignores both majors.

## Java parity tests

Run the Java parity tests with `npm test -w @apet97/clockify-addon-sdk -- tests/parity`.

## The CI jobs

GitHub Actions runs `.github/workflows/ci.yml` for pushes to `main` and `codex/**`, pull requests and manual dispatches. Its jobs run at the same time, and each runs one script of `package.json`. `ci:sdk` checks the committed generated files and then builds. The other Node 24.x jobs build first, so `npm run build` and then `npm run <script>` repeats a red job.

| Job                                        | Node    | What it runs                                                                                                     |
| ------------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `ci:sdk`                                   | 24.x    | The static checks, the SDK tests with coverage and the audits                                                    |
| `test:creator:1` to `test:creator:4`       | 24.x    | One of four shards of the creator tests each                                                                     |
| `test:creator:minimum:1` to `:4`           | 22.13.0 | The same four shards on the oldest Node                                                                          |
| `verify:examples:1` to `verify:examples:9` | 24.x    | A ninth of the examples and shapes each, with all planted bugs                                                   |
| `ci:packages-and-formal`                   | 24.x    | Package contents, lint and consumers, scaffolds, quick starts and the formal checks. Only this job installs TLC. |
| `ci:minimum`                               | 22.13.0 | `npm run type-check`, then `npm run test:minimum`                                                                |

`ci:verify` runs the steps of the Node 24.x jobs one after the other. The jobs on the oldest Node repeat the tests without workerd, so `ci:verify` leaves `ci:minimum` and `test:creator:minimum:1` to `:4` out. `addon-sdk/tests/ci-workflow.test.ts` fails when a step of `ci:verify` runs in no job or two jobs, or when a build comes before `verify:generated`. It also fails when a test project or shard has no job, or when an example or a shape has no job or two jobs.

The creator jobs and the jobs of the examples divide their work by the times in `scripts/ci-times.json`. Each job starts its slowest test files first. When one of these jobs takes much longer than the others, write the times again from CI runs that have ended, and commit the file: `npm run ci:times -- <run> <run>` with the numbers of the runs. For a creator test file the table has CPU seconds, which each file shows in CI (`addon-sdk/tests/cpu-time.setup.ts`): how long a file takes depends on the files beside it. The runners differ in speed, so more than one run gives better times. A new test file, example or shape needs no entry. When one test file alone takes most of a job, divide it. An example that takes more than 450 s runs in pieces: its checks, and parts of its planted bugs. The table shows how many parts.

The workflow has no `concurrency` setting, as in `clockify-ts-sdk`: a newer push cancels no run, and each pushed commit gets its own result.

The source-build toolchain is TypeScript 6, Vitest 5 and Vite 8. The `prepack` chain (type-check, generated drift, tests, lint, format check, build, `verify:public-api`, `verify:dist`) runs before `npm publish` and before a plain `npm pack`. `verify:package-lint` and `verify:package-consumer` stay outside `prepack` to avoid recursive packing, while still proving the tarball shape and behavior as an installed dependency.

## Live smoke run

`node scripts/live-smoke.mjs <example> --hostname <public hostname>` runs an example in a developer workspace of the real Clockify. It shows what no offline test can show: Clockify installs the add-on, its signed events and tokens are accepted, and nothing stays behind after the removal. Each scenario in `scripts/live-smoke/scenarios.mjs` also proves the main thing that its example does.

Run all of them before a release, and one of them after a change to lifecycle, webhook or token code. Try a changed scenario with `--twin` first: it runs against the testkit's twin and needs no workspace, key or tunnel.

1. Build the kit. The run needs the named Cloudflare Tunnel of [`--tunnel`](../guides/local-host.md). `required-fields-audit-pg` also needs PostgreSQL, at `DATABASE_URL` or `postgres://localhost:5432/addon_test`.
2. Set `CLOCKIFY_DEV_WORKSPACE_ID` and `CLOCKIFY_DEV_API_KEY`, the key of an admin, in the environment of the command only.
3. Install the add-on by link when the script asks for it, and uninstall it when the script asks for that. The script does the rest: it writes its records, opens the page as a signed-in person, sends the page's actions and deletes its records.

A run touches only records that it makes, named `zz-live-smoke`, for the person of the key. It sends no message to a person. Slack, Harvest, a calendar and a webhook receiver are a stand-in on this machine. Some examples need more care:

| Example           | What the run does about it                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `long-entry-flag` | It tags the long entries of everybody, and no setting stops that. The script runs it in its own process and keeps every event about another entry away from it.                                                                                                                                                                                                                                                                 |
| `approval-nudges` | It is a Worker, which `--tunnel` cannot serve. The script runs it in its own process, switches everybody but the person off, and gives its job the clock of a Monday to come.                                                                                                                                                                                                                                                   |
| `client-approval` | It submits a timesheet, and Clockify can send an email about that. Directly before it, the run reads the notices of everybody, and leaves the submission, the link and the decision out when somebody has one on. The receipt lists them as skipped then. The run takes a past week without any time or request of the person, and withdraws the approval. The withdrawn request stays in Clockify, because nothing deletes it. |
| `budget-alerts`   | It uses 15 % of a project's estimate. Look at Clockify's own project alerts first: one at 15 % or less could send an email.                                                                                                                                                                                                                                                                                                     |
| `weekly-report`   | It waits for the add-on's own timer: 5 minutes as a rule, an hour at worst.                                                                                                                                                                                                                                                                                                                                                     |

A failed run, or one that you stop with Ctrl+C, deletes its records too. The add-on stays installed then. The next run asks you to uninstall it and starts again with the installation. `--receipt <file>` writes the steps of a complete run and their times. The step that gets the person's token also has `tries`, because Clockify can refuse the token of a new installation with 401 for a moment.

The receipts of the last complete runs are in `docs/maintainers/live-smoke/`. Write a new one with `--receipt docs/maintainers/live-smoke/<example>.json`.

## Development add-on

Run `npm run harness:test` after you build the SDK. The manifest in `scripts/harness/manifest.ts` uses every schema 1.6 scope and component, all four lifecycle hooks, a checkbox and 20 webhook events.

- Use it only in the dedicated developer workspace.
- Test release scopes, extra events and hosted settings on separate minimal installations.
- The second manifest differs only in its visible sidebar label, to observe host refreshes.

Security rules of the local service:

- It keeps an AES-GCM key and a SQLite database together in a private directory. The key encrypts installation and webhook tokens at rest, and anyone who reads both files can decrypt them.
- Keep them outside the repository and web root, and protect backups of both as credentials.
- Restore a missing key before an existing store can reopen. The service checks that all installations decrypt before it accepts writes. An empty store has nothing to decrypt.
- A signed install must match the pinned workspace, developer services and the installation credential. The server reads the saved credential back before it acknowledges the event.
- Components need a signed developer request and an active installation. Webhooks need the matching stored credential and event. Neither the build selector nor the storage directory has a public route.

The offline testkit exercises installation, status, the checkbox and removal. Two local build handlers share the manifest.

### Receipt

`npm run harness:receipt` validates the redacted installation and refresh observation in `.local/harness/receipt.json` next to the checkout, beside the token store and outside this repository. Exit code 0: accepted. 1: missing or invalid evidence. 2: explicit blocker. It requires a signed install and component, encrypted read-back, a logged manifest fetch, a reload and at least one minute before the label check. It checks the recorded evidence and its order, not an operator's description of the UI, and rejects captures and free text.

The service writes one compact JSON object. A reformatted receipt, a changed manifest or a rotated platform verification key invalidates it. A blocked observation records the configured workspace hash and leaves the signed workspace match unknown. An observed label change needs the matching revision fetch, and a credential change needs an installation event during the observation.

The local adapter binds 127.0.0.1. GET and HEAD on both manifest paths use `no-store`. The active revision is selected locally. The HTTP test checks signature and event rejection, deletion, the checkbox and the hashes of the served responses.

### Run an observation

Start `npm run harness:serve` from the repository root, with `CLOCKIFY_DEV_WORKSPACE_ID` set to the authorized developer workspace. It checks the ID against the pinned hash before it opens private storage. Only this entry point writes a live receipt. Keep the process running through the observation.

1. Point the named development tunnel at 127.0.0.1 port 48137. Check the served manifest and enter `arm` in the local console before you install by link. Keep external checks off until the observation ends. Only GETs count as reads.
2. Open the sidebar component and check the original label. `status` reports counts. `A` and `B` select the active build without a reinstall.
3. Enter `observe` to change only the label. Reload the developer workspace and enter `reloaded`. After at least one minute, inspect the sidebar and enter `updated` or `unchanged`. The service restores the original and checks its hash through the loopback listener before it writes the receipt. `restore` cancels without a success record.
4. Run `npm run harness:receipt` in a second terminal.

To record a blocker, enter `blocked sign-in-required`, `blocked developer-signature-rejected`, `blocked installation-declined` or `blocked no-signed-component`, only with matching evidence. The first three need no verified installation in this observation, and the fourth a signed installation without a signed component. A blocker needs an empty vault at startup and uninterrupted evidence for one installation. A signed event outside that history (a deletion, or an installation with another identity) invalidates the observation. Use `quit` after you disconnect the tunnel.

Each stream accepts at most 1,024 events. Overflow interrupts the observation, and the validator rejects an oversized receipt. A fresh signed installation and component in one continuous process can succeed although the vault held an older installation at startup.

A restart keeps the encrypted installation and the signed handlers. It loses the in-memory record: the observation needs a continuous record from the manifest fetch through the signed install and component. After an interrupted observation, keep an existing receipt and wait for the next required install. Do not reinstall only to repeat a measurement.
