# Quality Gates: @apet97/clockify-addon-sdk

This maintainer runbook explains what each repository gate proves and which freshness boundaries
remain manual. Builders generally need the focused commands in the task guides, not this full gate
inventory.

The root `npm run ci:verify` script is the canonical local gate, and the CI jobs run its parts. It
runs the package checks through npm workspaces, includes each step of the package's `prepack` chain,
and adds installed-package checks to exercise the artifacts that would be distributed. Its last step,
`npm run verify:formal`, needs Java and the pinned TLC jar. Locked inputs make many local checks repeatable.
Scaffold dependency installation and npm advisory audits also depend on external registry state.

For this checkout, make the built `@apet97/clockify115-sdk` and its
`@apet97/clockify115-testkit` available to the workspace after installing dependencies. The
source build uses the peer's declarations and integration tests use its fixtures. Set
`CLOCKIFY_TEST_POSTGRES_URL` to an isolated PostgreSQL 16 test database with permission to create
and drop schemas. Tests that need it fail without it. SQLite and Miniflare D1 use disposable local
databases.

Both packages come from `clockify-ts-sdk`, at the commit that `.clockify-ts-sdk-ref` names.
You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later. You also need Git and Make. Start from one command after the install:

```sh
npm ci
npm run local:setup
npm run build
```

`local:setup` prints its mode and the reason for it.

- **Fetched mode.** `CLOCKIFY_TS_SDK_DIR` is not set and there is no sibling `../clockify-ts-sdk`.
  `local:setup` fetches exactly the pinned commit from GitHub into a temporary folder under
  `.sdk/`. There it runs `npm ci`, `make sdk-wrapper-build` and the testkit build, writes the
  build record `build.json` and renames the folder to `.sdk/<commit>/`. The checkout is
  `.sdk/<commit>/clockify-ts-sdk`. git ignores `.sdk/`. A later run changes nothing when the
  checkout is clean, at the pin and equal to its record. Otherwise it fetches and builds again.
  It removes every other entry of `.sdk/`: the build of an earlier pin, or a run that stopped.
- **Paired mode**, for work on both repositories at once. The checkout is the folder that
  `CLOCKIFY_TS_SDK_DIR` names, else the sibling `../clockify-ts-sdk`. `local:setup` builds it
  only when it has no build. It does not check the commit.

In both modes `local:setup` links `node_modules/@apet97/clockify115-sdk` and
`node_modules/@apet97/clockify115-testkit` to the `wrapper` and `testkit` folders of the
checkout. `npm ci` removes the links, so run `local:setup` again after it.

To verify the exact pair, run these commands.

```sh
npm run pair:check
npm run verify:fast
npm run verify:examples
npm run pair:check
```

`pair:check` prints the mode and repairs nothing. A missing Git checkout, changed source, wrong
commit, wrong link or a build that differs from its record fails verification. The record holds
the commit and hashes of the generated sources and both distributions.

- In the fetched mode the checkout must be at the pin. The record is `.sdk/<commit>/build.json`.
  `pair:build` does what `local:setup` does.
- In the paired mode the pin must be the checkout's HEAD or one of its ancestors. The record is
  `node_modules/.clockify-pair.json`. `pair:build` writes it: it rebuilds the client and testkit
  from the clean checkout.

Run `npm run pair:test` to reproduce these failures, and the fetched setup, safely.

The SDK pin has one source, `.clockify-ts-sdk-ref`: one 40-character clockify-ts-sdk commit.
`npm run pin:sdk` writes it from the clean paired checkout's HEAD. In the paired mode
`pair:build`, `pair:check` and `verify:quick-start` accept the pin when it is the paired HEAD
or one of its ancestors; the fetched mode and CI use exactly the pin. So a branch that did not
move the pin stays valid after the SDK merges ahead of it. When two merged branches both moved
it, the `clockify-ts-sdk-ref` merge driver in `.gitattributes` (registered in the clone's Git
config by `pin:sdk` and a paired `pair:build`) resolves it with no edit: to the newer pin when
one contains the other, otherwise to the paired SDK HEAD when that contains both (merge
clockify-ts-sdk first). Anything else stays a conflict; resolve it with `npm run pin:sdk`. The
driver and `pin:sdk` need the paired mode, because a fetched checkout has no history. A
`merge=ours` rule was rejected because it can keep the older commit and silently drop the other
branch's SDK change.

Each workflow job gets the SDK as a fresh clone does: it runs `npm ci` and
`npm run local:setup`. No job checks out `clockify-ts-sdk`, so CI runs in the fetched mode, at
exactly the pin. Around the setup, an `actions/cache/restore` step with the id `sdk-cache`
restores `addon-ts-sdk/.sdk`, and an `actions/cache/save` step saves it when the key was new.
The key holds the runner OS and the hash of `.clockify-ts-sdk-ref`. So the first run after the
pin moves builds the SDK, and later runs restore it. `local:setup` checks a restored build
against its record, as it checks any build. The save step comes right after the setup, so a job
that fails later still leaves the build for the next run.

`pair:check` reads both workflow files and fails when a job differs from this. Keep the pin and
`CLOCKIFY_TS_SDK_DIR` out of the workflow files. Keep a checkout of `clockify-ts-sdk` out of
them: a checkout beside this one would switch the setup to the paired mode. Keep writes to the
environment file through `GITHUB_ENV`, `github.env` or `github['env']` after the setup. Action
names are case insensitive. The check reads the workflow declarations and cannot predict
changes made by external actions.

In the paired mode, inspect a directory or link at the receipt path before rebuilding.
For a missing generated tree, rebuild the pair. Each paired `pair:build` publishes its
attestation by renaming a unique temporary file after the build checks pass.

For day-to-day SDK hacking, use **`npm run verify:fast`** from the repo root. It runs type-check,
generated drift, the local Clockify replay tests, build, and `verify:dist` without pack, package
consumer, audit, or live-schema checks.

The full `npm run ci:verify` sequence runs in this order.

1. **`npm run proofs:check`** — checks that the proof list in `package.json` has at least one
   entry and that each entry names an npm script and explains its purpose. It also runs the
   tests for this check. Use `npm run proofs` to list the commands.
2. **`npm run ship:test`** — runs `scripts/ship.sh` (the push to `main` that then follows CI)
   against a disposable remote and a stand-in for the GitHub CLI.
3. **`npm run bench:agents:test`** — tests the agent benchmark's statistics and scoring, and
   that a run that times out or is interrupted leaves no process.
4. **`npm run verify:deps`** — `npm ls --workspaces --depth=0`. Confirms the workspace dependency
   tree resolves before the heavier package checks run.
5. **`npm run type-check`** — `tsc -p tsconfig.typecheck.json` compiles `src`, the generator and
   `snippets`. `tsc -p tsconfig.tests.json` compiles every file under `tests` as ESM, as Vitest
   runs it, including the type probes under `tests/types/*.probe.ts`. `tests/typecheck-gate.test.ts`
   checks the compiler's file list. A weakened handler, job, UI or bridge type must fail its
   negative probes.
6. **`npm run verify:generated`** — verifies schema provenance, generates fresh output in a temporary
   directory, compares it with committed `src/clockify/generated/**`, and removes the temporary files
   before exit.
7. **`npm run verify:marketplace-docs`** — verifies the captured Marketplace files against their provenance.
8. **`npm run verify:docs`** — checks active authored Markdown links and anchors, required builder
   navigation, the `@AGENTS.md` pointer in `CLAUDE.md` to the canonical instructions, and configured stale claims. Captured
   upstream snapshots, generated evidence, historical plans, archives, and ignored local execution
   notes remain outside the active-doc set.
9. **`npm run build`** — emits the ESM and CJS outputs with type declarations. It also writes
   `src/clockify/generated/**` and `helper-operations.json` again. So `npm run verify:generated` must
   come first: after a build it compares new files with new files and misses a stale committed file.
10. **`npm run test:coverage`** — the Vitest projects `node` and `workerd` with V8 coverage for SDK
    source, excluding generated files, declarations and `src/testing/`. The aggregate floors are
    97% statements, 92% branches, 98% functions, and 98% lines. Two more projects run last, as
    `npm run test:creator:1` and `npm run test:creator:2`: `creator` holds each test file that uses
    `create-clockify-addon`, and `built`, `addon-sdk/tests/*.built.test.ts`, runs generated projects
    against the built SDK, so `npm run build` comes first. `addon-sdk/vitest.config.mts` finds the
    files of `creator` by their content. They type-check whole projects, which takes most of the
    suite's time. `npm run test:minimum` builds and then runs the `node` project.
    - **`npm run test:replay`** — focused local Clockify replay coverage for component auth-token,
      installed lifecycle, stored-token webhook verification, and negative token/workspace cases.
11. **`npm run lint`** — checks SDK, repository scripts, creator, and Workers source using ESLint.
    The `repo/no-after-use-effect` rule rejects references to the unsupported `afterUseEffect` API.
    TypeScript files also run `@typescript-eslint/switch-exhaustiveness-check` and
    `@typescript-eslint/no-unnecessary-condition` as errors using `addon-sdk/tsconfig.eslint.json`.
12. **`npm run format:check`** — checks formatting in `addon-sdk/`, `scripts/`,
    `create-clockify-addon/`, and `workers-compat/`. Vendored
    Marketplace docs, manifest schemas, generated Clockify models, build output, coverage, and
    tarballs are ignored.
13. **`npm run verify:public-api`** — compares the built ESM declarations for all 20
    [JavaScript entry points](../../addon-sdk/docs/api-reference.md#entry-points) against
    `addon-sdk/public-api.snapshot.md`. The snapshot follows relative re-exports and imported
    base interfaces, including inherited runtime options. Intentional public API changes must run
    `npm run build` and then
    `npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update` from the repository root and
    include the snapshot diff.
14. **`npm run verify:dist`** — imports the **built** ESM and CJS and boots the README quick-start; a
    green `build` alone does not prove the package imports.
15. **`npm run audit:prod`** — `npm audit --omit=dev --json`, the production dependency audit.
16. **`npm run audit:all`** — `npm audit --json`, the full dependency audit. Both audits should
    report 0 vulnerabilities.
17. **`npm run pack:dry-run`** — lists the contents of both packages for inspection. It leaves out the
    `prepack` scripts, because `ci:verify` runs each of those steps by itself. The
    expected SDK contents include its built output, docs, vendored schemas, third-party notices, license, and README, while the creator tarball contains its bin, typed source export,
    add-on spec schema, the `skill` folder, license, and README.
18. **`npm run verify:package-lint`** — packs both artifacts with `--ignore-scripts`, then runs
    `publint --strict` and Are The Types Wrong against each tarball. The dual-format SDK uses the
    Node16 profile; the ESM-only creator uses the `esm-only` profile. Node10 findings are not release
    blockers because Node 22 is the oldest version that the packages run on.
19. **`npm run verify:package-consumer`** — packs the already-built package with `--ignore-scripts`,
    installs that tarball into temporary runtime ESM/CJS and TypeScript ESM/CJS consumers, imports
    every JavaScript entry point, checks `generated.v1_5`, signs and verifies JWTs through
    `jose@6` dynamic imports, and boots a `/manifest` server. Standalone consumers check the stores,
    jobs, and component UI with `skipLibCheck: false` and no optional peers installed. When the
    client is available locally, a separate consumer links it, compiles both module formats, and
    exercises the bridge, definition, and Node and Worker runtimes.
20. **`npm run verify:scaffolds`** — packs both packages, installs the creator tarball into a
    temporary runner, and generates Node minimal, Node all-features, Worker minimal, and
    Worker all-features projects through that installed export. It installs and type-checks each
    project. It executes their runtime through Node processes and real `workerd` Worker sessions,
    requests `/manifest`, validates the response with the packed SDK, and asserts exact
    component/lifecycle/webhook counts. It also probes 404 handling, unsigned component rejection,
    and production configuration failure. Separate Wrangler dry-runs bundle both Worker entry
    points.

    The gate also packs the built `wrapper` and `testkit` of the clockify-ts-sdk checkout that
    `local:setup` linked, from disposable copies. It generates and installs five spec projects covering
    Node with memory, SQLite or PostgreSQL and Workers with memory or D1. It regenerates after
    edits, checks handlers and resolves installed exports. Most handlers of these projects stay
    generated stubs, so the gate requires `npm run verify` to fail on them, and then runs each
    project's `verify:fast`, `test`, `lint` and `format:check`.
    Signed tests exercise all component types and webhook events across the projects.
    Both Worker bundles pass a Wrangler dry-run, AST inspection and a real `workerd` startup.
    PostgreSQL requires version 16 and a clean temporary schema. The gate fails without the
    linked checkout or `CLOCKIFY_TEST_POSTGRES_URL`, and prints five `PASS` lines when it
    succeeds. In the SQLite project it also replaces the generated job start with a plain reply
    and requires the generated test to fail.

21. **`npm run verify:quick-start`** — packs the SDK and the creator, and packs the built
    `wrapper` and `testkit` of the clockify-ts-sdk checkout that `local:setup` linked, from
    disposable copies. The checkout must be at the commit in `.clockify-ts-sdk-ref` or a
    descendant of it. A
    local registry serves each tarball as the latest version of its package, beside the versions
    on npm, so npm resolves every documented range as it will after publication. In a temporary
    folder, the gate runs each fenced block marked `quick-start=<flow>` in the README files, the
    getting-started guide and the creator README, in document order. It sets `PUBLIC_BASE_URL`,
    `CLOCKIFY_PARENT_ORIGIN`, `ALLOW_EPHEMERAL_STORAGE=true` and a random `ADDON_KEY`, follows
    `cd`, starts `npm run studio -- --port 0` and requires its page, sends `curl` to the port of the
    started project and requires JSON. After each `npm install` it requires the packed version of
    each installed package. It starts each project that a flow generates, after `npm install` when
    the flow does not install it: a Node project with `npm start` and `PORT` set to a free port, a
    Worker project with `npm start -- --ip 127.0.0.1 --port <port>` (`wrangler dev`) and a
    `.dev.vars` file. Within `SERVER_START_TIMEOUT_MS` the project must serve `GET /manifest` on
    127.0.0.1. Its `baseUrl` must be `PUBLIC_BASE_URL`. For a spec project, the key, name,
    component types, webhook events and settings must match `addon.spec.json`. When the project
    has `/healthz`, it must answer `{"status":"ok"}`. Then the gate stops the project. Then it runs
    the `verify:registry` consumer checks against the same registry. It reports the release line of
    `@apet97/clockify115-sdk` and fails when a breaking change in its changelog stays on the
    line of an earlier npm version: under 1.0.0 a breaking change needs a new minor version. The
    `curl $PUBLIC_BASE_URL/manifest` step needs a public HTTPS URL, so the gate leaves it out.
22. **`npm run verify:examples:1`** — runs `npm run verify` in the examples of the first shard. Each
    example type-checks, checks that its spec, handlers and generated files agree
    (`spec:check`, except `examples/e2e`, which has no spec), lints, checks formatting and runs its
    tests. `npm run verify:examples` runs both shards.
23. **`npm run verify:examples:2`** — runs the same checks in the examples of the second shard. Add
    a new example to the shard that takes less time in CI.
24. **`npm run verify:formal`** — checks the bounded models. See [Independent checks](#independent-checks).

### Independent checks

`npm run verify:formal` checks storage, leases, database migrations, retries, webhook authentication,
atomic registration, the client bridge, jobs, add-on definitions and spec generation.
Run `npm run verify:formal -- --check generator` to compare the editor schema to the manifest
and installed catalogs, exercise refusals and verify that regeneration preserves handlers.
The definition checks use a
loopback HTTP server for early request IDs and shutdown with an active connection. The job checks
cover generation changes on reinstallation, takeover at the exact deadline, bounded row processing
and delayed read-back. Every PostgreSQL group uses
a fresh schema, drops it on exit, and queries the catalog for removal. Check
`postgresSchemaCleaned` in the group bounds. Pinned TLC checks five webhook invariants and eleven
job invariants. The job model runs with both a two-tick lease and a one-tick lease. Each run
reports its own state counts.

Both the full formal gate and individual selectors fail on blocked groups or empty property lists.
Run `npm run verify:formal -- --check tla` to check the local Java and TLC setup. For partial local
diagnostics only, `--allow-blocked` permits blocked groups while retaining their status in the report.
Errors and invariant failures still fail the run. The [project-local skill](../../.claude/skills/verify-clockify-addon-invariants/SKILL.md)
documents the bounds, prerequisites, and interpretation of counterexamples.

The [Workers compatibility workflow](../../.github/workflows/workers-compat.yml) builds the SDK and
uses the independent `workers-compat/` lockfile to run workerd tests, bundle the fixture, and audit
both production and full Workers dependencies. The root gate separately exercises generated Worker
projects through `verify:scaffolds`.

### Manual freshness check

- **`npm run verify:schema-live`** — fetches the live Clockify manifest schema endpoint, verifies
  all six versions from 1.2 through 1.6, including 1.5.1, are structurally identical to the vendored schemas, and checks that the unsupported-version probe (1.7 by default) returns HTTP 400. This is intentionally outside `ci:verify` so the root gate can run without access to the Clockify schema endpoint. `.github/workflows/schema-live.yml` runs this check on a
  Monday schedule, on manual dispatch, and (non-blocking) on pull requests that touch vendored
  schemas or generated manifest code; failures should be triaged as possible upstream schema drift
  or network outages, not as deterministic SDK regressions.

Documentation-only maintenance against unchanged published workspace versions runs
`npm run ci:verify` and `npm run verify:schema-live` as separate checks. Do not run
`npm run release:verify` for that case: its final publish dry-run must reject npm's immutable
published versions. These checks prove the repository and live schema boundary only; they do not
create new registry or authenticated Marketplace evidence.

Manual registry boundary checks:

- **`npm run release:preflight`** — reads the SDK and creator versions from their workspace
  manifests and fails unless both exact versions are absent from the configured npm registry. It is
  intentionally one-shot and fail-fast.
- **`npm run verify:registry`** — requires both exact workspace versions to exist in the configured
  registry, installs them into a disposable consumer, exercises ESM/CommonJS/TypeScript imports and
  the installed creator CLI, then generates, installs, type-checks, and executes a Node minimal
  project with manifest-count and failure-path assertions. Before installation it allows seven
  exact-version visibility checks with five-second waits, reporting only missing package versions;
  HTTP, timeout, abort, and malformed-metadata failures remain immediate.

Both commands depend on registry state and therefore remain outside `ci:verify`, `release:verify`,
and normal pull-request CI. Run the preflight immediately before publishing and the registry
consumer verification immediately afterward. Because `release:verify` ends with `release:dry-run`,
run it only for unpublished workspace versions.

Successful local gates and `release:preflight` establish only that a workspace version is a verified,
currently unpublished candidate. They do not establish npm publication, exact-registry consumption,
Marketplace submission, or fresh authenticated Clockify behavior; those require the separate
post-publish and live receipts described in `docs/maintainers/release-readiness.md`.

Dependency freshness:

- `.github/dependabot.yml` checks npm and GitHub Actions weekly. Root npm updates are grouped into
  SDK-tooling and SDK-runtime PRs, while the independent `workers-compat` lockfile has its own
  Workers-tooling group. Dependency review stays deliberate instead of noisy; root tooling groups
  accept only minor and patch updates.
- Keep `@types/node` aligned to the Node 22 runtime floor (`^22`) unless the package support policy
  changes. Keep TypeScript on major 6 until its next major is reviewed separately; Dependabot ignores
  both unsupported majors.

Makefile shortcuts:

- `make verify-fast`, `make ci-verify`, `make release-verify`, `make schema-live`,
  `make package-lint`, and `make package-consumer` are thin aliases for the canonical root npm
  scripts. Legacy `addon-sdk-package` and `addon-sdk-parity` targets point at `ci-verify` and
  `verify-fast` respectively. Run the Java parity tests directly with
  `npm test -w @apet97/clockify-addon-sdk -- tests/parity`.

### The CI jobs

GitHub Actions runs `.github/workflows/ci.yml` for pushes to `main` and `codex/**`, pull requests,
and manual dispatches. Its jobs run at the same time. Each job runs one named script of
`package.json`. `ci:sdk` checks the committed generated files and then builds. The other Node 24.x
jobs build first, so `npm run build` and then `npm run <script>` repeat a red job here.

| Job                                      | Node             | What it runs                                                                 |
| ---------------------------------------- | ---------------- | ---------------------------------------------------------------------------- |
| `ci:sdk`                                 | 24.x             | The static checks, the SDK tests with coverage and the audits                |
| `test:creator:1`, `test:creator:2`       | 24.x and 22.13.0 | One shard of the creator's tests each                                        |
| `ci:packages`                            | 24.x             | The package contents, lint and consumers, the scaffolds and the quick starts |
| `verify:examples:1`, `verify:examples:2` | 24.x             | One shard of the examples each                                               |
| `verify:formal`                          | 24.x             | The formal checks. Only this job installs TLC.                               |
| `ci:minimum`                             | 22.13.0          | `npm run type-check`, then `npm run test:minimum`                            |

`ci:verify` is the Node 24.x scripts in this order. The jobs on the oldest Node repeat the tests
without workerd, so `ci:verify` leaves `ci:minimum` out. `addon-sdk/tests/ci-workflow.test.ts`
fails when a step of `ci:verify` runs in no job or in two jobs, when a build comes before
`verify:generated`, when a test project or a shard has no job, and when an example is in no shard
or in two shards.

The workflow has no `concurrency` setting, as in `clockify-ts-sdk`. So a newer push cancels no run,
and each pushed commit gets its own result.

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later. The source-build toolchain remains TypeScript 6, Vitest 4, and Vite 8.

The package `prepack` chain includes type-check, generated drift, tests, lint, format check, build,
`verify:public-api`, and `verify:dist`. It runs before `npm publish` and before a plain `npm pack`.
`npm run pack:dry-run` leaves it out, so that `ci:verify` runs the SDK suite once.
`verify:package-lint` and `verify:package-consumer` stay outside `prepack` to avoid recursive package creation while still proving the tarball has a correct package shape and
works exactly as an installed dependency.

## Development add-on

Run `npm run harness:test` after building the SDK. The manifest in
`scripts/harness/manifest.ts` uses every schema 1.6 scope and component, all four lifecycle
hooks, a checkbox and 20 webhook events. Use it only in the dedicated developer workspace.
Test release scopes, extra events and hosted settings on separate minimal installations.
The second manifest differs only in its visible sidebar label for observing host refreshes.

The local service keeps an AES-GCM key and SQLite database together in a private directory.
Keep them outside the repository and web root. Protect backups of both files as credentials.
The key encrypts installation and webhook tokens at rest. Anyone able to read both files
can decrypt them. A missing key must be restored before an existing store can reopen.
The service checks that all existing installations decrypt before accepting writes.

The offline testkit exercises installation, status, the checkbox and removal.
A signed install must match the pinned workspace, developer services and the
installation credential. The server reads the saved credential back before
acknowledging the event. An empty store has no credentials to decrypt.

Two local build handlers share the manifest. Components require a signed developer
request and an active installation. Webhooks require the matching stored credential
and event. Neither the selector nor the private storage directory has a public route.

Run `npm run harness:receipt` to validate the redacted installation and refresh
observation. The receipt is the file that `scripts/harness/receipt.ts` names: it is
outside this repository, in a `mission/runs/` folder next to the checkout. An accepted observation returns
0, missing or invalid evidence returns 1 and an explicit blocker returns 2.
The check requires a signed install and component, encrypted readback, a logged
manifest fetch, a reload and at least one minute before checking the label.
It checks the recorded evidence and its ordering. It cannot authenticate an
operator's description of the UI. Captures and free text are rejected.

The service writes one compact JSON object. Reformatting it, changing either
manifest or rotating the platform verification key invalidates an existing receipt.
A blocked observation records the configured workspace hash and leaves the signed
workspace match unknown. Observed label changes need a corresponding revision
fetch. A credential change needs an installation event during the observation.

The local adapter binds 127.0.0.1. GET and HEAD on either manifest path use no-store caching. The active
revision is selected locally. The HTTP test checks signature and event rejection,
deletion, the checkbox and the hashes of the responses actually served.

Start `npm run harness:serve` from the repository root, in a checkout that has that
`mission/` folder next to it, with `CLOCKIFY_DEV_WORKSPACE_ID` set to the authorized
developer workspace. It verifies
the configured ID against the pinned hash before opening private storage. Only this
entry point writes a live receipt. Keep the process running through the observation.

1. Point the named development tunnel at 127.0.0.1 port 48137. Check the served
   manifest and enter `arm` in the local console **before** installing by link.
   Leave external checks off until the observation ends. Only GETs count as reads.
2. Open the sidebar component and check that the original label is visible.
   `status` reports counts. `A` and `B` choose the active build without reinstalling.
3. Enter `observe` to change just the label. Reload the developer workspace and
   enter `reloaded`. After at least a minute, inspect the sidebar again and enter
   `updated` or `unchanged`. The service restores the original and checks its hash
   through the loopback listener before writing the receipt. `restore` cancels the
   observation without a success record.
4. Run `npm run harness:receipt` in a separate terminal. A blocked observation can
   be recorded from the console using `blocked sign-in-required`,
   `blocked developer-signature-rejected`, `blocked installation-declined` or
   `blocked no-signed-component` only when supported by the corresponding evidence.
   The first three reasons require no verified installation in this observation.
   The fourth requires a signed installation without a signed component.
   Recording any blocker requires an empty vault at startup and uninterrupted
   evidence for one installation. A signed event outside that history, including
   deletion or an installation under a different identity, invalidates the observation.
   Use `quit` after disconnecting the tunnel.

Each stream accepts at most 1,024 events. Overflow interrupts the observation.
The validator rejects an oversized receipt. A fresh signed installation and
component in a continuous process can still establish success when the vault
held an older installation at startup. The empty-vault rule applies to blockers.

A restart keeps the encrypted installation and signed handlers working. The
observation needs a continuous record from the manifest fetch through the signed
install and component. A restart loses that in-memory record. Keep an existing
receipt and wait for the next required install if the observation was interrupted.
Do not reinstall just to repeat a measurement.
