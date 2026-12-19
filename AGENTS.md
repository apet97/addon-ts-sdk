# AGENTS.md

Conventions for anyone (human or agent) working in this repository.

## How an add-on works

Clockify loads `GET /manifest`, then calls the registered lifecycle, component, and webhook routes.
The SDK owns manifest construction and static validation, exact routing, signed-request
verification, runtime adapters, storage contracts, browser-response helpers, and
Marketplace-specific add-on transport. The application owns durable persistence, secret handling,
business logic, public-origin configuration, deployment, and operational policy.

- For `INSTALLED`, verify the signed request and matched payload before storing its `authToken` and
  `apiUrl`. Save the verified signed `backendUrl` in its own field in the same atomic installation write.
- Treat the component `auth_token` as transient.
- Verify the webhook event, the signed installation context, and the stored expected webhook token
  before handling a delivery.
- Process `DELETED` cleanup with the documented unconditional lifecycle semantics.
- Entity-specific Clockify REST resources, CLI, and MCP behavior belong to the separate
  `clockify-ts-sdk`.

## Commands

Run commands from the repository root unless noted otherwise.

| Command                                                          | Purpose                                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run proofs` | List the repository checks. |
| `npm run proofs:check` | Check the registered names and purposes. |
| `npm run harness:test` | Check the development add-on offline after building the SDK. |
| `npm run pair:build` and `npm run pair:check` | Build the pinned client and testkit and verify the linked outputs. See [Quality gates](docs/maintainers/quality-gates.md). |
| `npm ci`                                                         | Install the locked workspace dependencies.                                                                                             |
| `npm test -w @apet97/clockify-addon-sdk -- tests/<file>.test.ts` | Run a focused Vitest file while developing.                                                                                            |
| `npm run test:node`                                              | Run the tests that need neither workerd nor a build. Use it on Node 22.13 to 22.18 ([DECISIONS.md](DECISIONS.md)).                     |
| `npm run test:minimum`                                           | Build, then run the `node` and `built` test projects. The Node 22.13 CI leg runs it.                                                   |
| `npm run verify:fast`                                            | Type-check, check generated drift, replay local Clockify fixtures, build, and verify built imports.                                    |
| `npm run verify:docs`                                            | Check active documentation links, anchors, required navigation, the canonical agent-instructions pointer, and configured stale claims. |
| `npm run docs:agents`                                            | Regenerate `llms.txt`, the build-clockify-addon skill, its recipes and copies, and the examples. `verify:docs` and `npm run docs:agents:check` fail when they are stale. |
| `npm run verify:generated`                                       | Check schema provenance and compare fresh temporary generation with committed output.                                                  |
| `npm run verify:scaffolds`                                       | Exercise four templates and, with the built client and testkit checkout, the five spec targets including PostgreSQL and D1.            |
| `npm run verify:quick-start`                                     | Run each marked quick start with packed packages, start each generated project and check its manifest, then run the consumer checks.   |
| `npm run ci:verify`                                              | Run the full local/CI gate, including docs, coverage, package, scaffold, and audit checks.                                             |
| `npm run verify:schema-live`                                     | Manually compare vendored schemas with Clockify's live schema endpoint; this is intentionally outside the root CI gate.                |
| `npm run release:preflight`                                      | Confirm proposed workspace versions are absent from npm immediately before an authorized publish.                                      |
| `npm run release:verify`                                         | Run CI, live-schema, and publish dry-run checks only for new unpublished workspace versions.                                           |
| `npm run verify:registry`                                        | Verify both exact public artifacts from a disposable consumer after publication.                                                       |

## Edit-verify loop

1. **While editing:** `npm run verify:quick`. It reads the changed files (working tree against
   `HEAD` plus untracked files; `-- --base <ref>` for a branch, or `-- <paths>`) and runs only the
   tests that import them (directly, through other files, by name, or by naming the file in a
   spawn), the incremental type-check of each touched package, and the checks those paths select
   (`verify:docs` for Markdown, `docs:agents:check` for spec, SDK or example sources,
   `verify:generated` for schemas). `-- --dry-run` prints the plan; `-- --deep` also follows
   imports through widely imported files such as `src/index.ts`. Built-output tests
   (`*.built.test.ts`) and cross-package effects are left to the full suite.
2. **Before a push:** `npm run verify:full`. It runs the paired client check (or build) and the
   SDK build, then `npm test` (every project), `type-check`, `verify:generated`, `verify:docs`,
   `docs:agents:check`, `verify:formal` and `proofs:check` as concurrent lanes, prints one line
   per lane and keeps each log in `node_modules/.cache/verify-full/`. `npm run ci:verify` stays
   the complete CI gate.

On a busy machine, `VERIFY_MAX_WORKERS=2 npm run verify:quick -- --serial` caps the test
workers and runs one step at a time. `docs:agents:check` currently fails on a clean tree
(`create-clockify-addon/skill/references/offline-test.md` is stale); run `npm run docs:agents`
once that reference is settled.

Measured on 2026-12-19 on 8 cores with other jobs holding the load average at 20-170 (a quiet
machine is faster): a one-file change took about 20 s in an example or the creator, 1.5-2
minutes for a script whose test builds a checkout, and 1.5-9 minutes in `addon-sdk/src`
(workerd and PostgreSQL tests dominate, and time out under that load). A change behind
`src/index.ts` or `src/clockify/index.ts` reaches its tests only with `-- --deep`: a planted
length bug in `src/shared/constant-time.ts` passed the default selection.


`npm run verify:formal` checks bounded storage, leases, clients, signed requests, registration,
jobs, definitions and spec generation. The [project-local verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md)
documents selectors, counterexamples, and the pinned TLC model checks. All 13 groups must pass.
Use `--allow-blocked` only for a partial diagnostic run.

The root lint and format checks cover `addon-sdk/`, `scripts/`, `create-clockify-addon/`, and
`workers-compat/`. The `repo/no-after-use-effect` ESLint rule rejects references to
`afterUseEffect`. Use the supported subscription APIs.

Intentional public declaration changes require a build, an explicit
`npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update`, and review of the snapshot
diff. Intentional schema/model changes start from the vendored schema or generator, followed by
`npm run generate -w @apet97/clockify-addon-sdk` and generated-drift verification.

## Documentation ownership

- `AGENTS.md` owns the repository instructions. `CLAUDE.md` imports them with `@AGENTS.md`
  on its first line. Keep that pointer when updating the canonical instructions.

- `docs/getting-started.md`, `docs/how-an-addon-works.md`, and `docs/guides/**` are the builder
  journey. Keep them task-oriented and application-facing.
- `addon-sdk/README.md`, `addon-sdk/docs/**`, and `create-clockify-addon/README.md` are package and
  API references. The creator's generated project README is owned by the template source in
  `create-clockify-addon/src/index.mjs`.
- `docs/maintainers/**` owns architecture, product boundaries, quality gates, publication records,
  live Marketplace evidence, migration, and Java-parity evidence. Exact published versions belong
  only in `docs/maintainers/release-readiness.md`. Keep the creator README’s tested default
  SDK dependency range aligned with its template.
- `MARKETPLACE_DOCS/**` is captured upstream material with provenance; numbered snapshots are not
  authored builder documentation.
- `addon-sdk/src/clockify/generated/**` and `addon-sdk/public-api.snapshot.md` are generated evidence.
  Change their owning inputs or explicit update command, never their contents by hand.
- `scripts/agent-docs.mjs` generates the [build-clockify-addon skill](.claude/skills/build-clockify-addon/SKILL.md),
  its copy in `.agents/skills` and its recipes in `create-clockify-addon/skill` from the spec schema, the
  SDK types and the example handlers. Change those inputs, then run `npm run docs:agents`.
- `DECISIONS.md` records each constraint whose cause is outside this repository.
- `docs/archive/**` is historical evidence. Ignored local files such as `.superpowers/**`,
  `GOAL.md`, and `verification_report.md` are execution notes, not repository documentation.

The canonical exclusion list (skipped directories, ignored locals, stale claims) is
`scripts/verify-docs.mjs` (`SKIP_DIRECTORIES`, `excluded()`, `STALE_CLAIMS`). Treat the gate as
authoritative if this prose and the gate ever disagree.

Run `npm run verify:docs` after authored Markdown changes. Its active-document gate checks local
links and anchors, the builder index, the `CLAUDE.md` pointer, and configured stale claims while
respecting the upstream, generated, historical, and ignored-local boundaries above.

## Stable engineering rules

- Keep the root SDK entrypoint runtime-neutral. Runtime-specific Node, Express, and Fetch behavior
  belongs behind adapter subpaths; never introduce `node:*` through portable entrypoints.
- Use Web Crypto for portable cryptography. Keep `jose` behind dynamic imports so installed ESM and
  CommonJS consumers remain valid.
- Registration is atomic: initialize an omitted manifest descriptor array only after its route binds;
  an identical declaration may be reused, but a conflict must leave router and manifest unchanged.
- Verify Clockify JWT algorithm, issuer, type, subject, expiration profile, event, and installation
  context at the correct boundary. A webhook route must configure exactly one fixed or lookup source
  for its stored expected token. Browser messaging must match the exact trusted origin and source.
- Keep installation and webhook credentials server-side and encrypted at rest. Ephemeral stores are
  local-development aids only. Never expose installation credentials to generated UI or logs.
- Keep Node and Fetch body-limit semantics aligned for declared and streamed bodies. Express body
  limits remain the host application's responsibility. Reject malformed sizes before application
  error handling and oversized bodies before dispatch.
- Safe reads may retry transient failures and a `429` within one budget per call. A mutation is never sent again after it may have reached Clockify, including after a `429` with either rate-limit message, a lost response or a timeout.
  Caller aborts are terminal, and timeout bounds stay validated. Before backoff, cancel any
  discarded retry body so it cannot replace the intended result.
- Never hardcode Clockify service hosts. Build `/v1` entity bases from the documented verified
  inputs. Retain the signed `backendUrl` for Marketplace `/addon/...` calls. Encode every dynamic
  path segment, and reject empty or dot-only segments before transport.
- Use `X-Addon-Token`, not `Authorization`, for Clockify add-on calls. Never log tokens, signatures,
  private keys, outbound query strings, or unsanitized credentials.
- Runtime manifest validation uses generated static Draft-04 validators. Do not add a runtime AJV
  compiler or string code generation. Preserve `addon-sdk/THIRD_PARTY_NOTICES.md` and its packed
  consumer check when validator generation changes.
- Never hand-edit generated models, validators, or the public API snapshot. Change the owning
  schema, generator, or source instead. Update schema provenance deliberately, and include focused
  regression coverage plus the generated diff.

## Layout

- `addon-sdk/src/` — portable SDK source, runtime adapters, Clockify modules, client, UI, and testing
  exports; generated manifest code lives under `src/clockify/generated/`.
- `addon-sdk/docs/`, `addon-sdk/snippets/`, `addon-sdk/schemas/`, `addon-sdk/tests/`, and
  `addon-sdk/scripts/` — package reference, copy-in snippets, vendored schemas/provenance, tests,
  and package build/verification tools.
- `create-clockify-addon/src/` — creator API and generated project templates, including the project
  README; `bin/` is the CLI and `scripts/verify-scaffolds.mjs` owns packed scaffold proof.
- `docs/` — builder and maintainer documentation; `MARKETPLACE_DOCS/` — captured upstream sources.
- `scripts/` — repository documentation, release, registry, and Marketplace verification tools;
  `.github/workflows/` owns SDK and Workers CI and scheduled/manual live-schema checks.

## Delivery

- Preserve unrelated working-tree changes and keep each commit limited to the requested task. Run
  focused tests while editing, then the applicable docs/generated/public-API checks and
  `npm run ci:verify` before handoff.
- Update user-visible docs with behavior changes. A green local gate is not evidence of a fresh npm
  registry publish, an authenticated Clockify check, or a Marketplace submission. Record that
  evidence only in the canonical maintainer documents, and only after the corresponding live check.
- Do not change CI, authentication, security policy, package versions, or publication settings
  without explicit authority. Do not run `release:verify` against unchanged published versions. Its
  publish dry-run must reject immutable versions.
- Commit when requested. Push only when explicitly requested, and publish only with explicit
  npm-owner approval for the exact packages and versions. When both packages are authorized, publish
  the SDK first and the creator second, then run `npm run verify:registry`.
- For an authorized two-package release:
  1. Update both workspace versions and the lockfile together, and keep the creator's default
     `sdkSpec` literal (`create-clockify-addon/src/index.mjs`) and its README mention in sync with
     the new SDK version — `tests/creator.test.ts` fails otherwise.
  2. Run `release:preflight`, then `release:verify`.
  3. Push the exact source, and wait for green CI before publishing.
  4. Record the post-registry receipt in `docs/maintainers/release-readiness.md`.
- Before a direct `main` push:
  1. Fetch `origin`.
  2. Confirm `origin/main` is an ancestor of the commit.
  3. Push without force.
  4. Verify the remote and local tips match.

  Never force-push or amend a pushed commit. Never redirect this repository's history to a
  similarly named project.

- This is an independent, unofficial project and is not affiliated with Clockify or CAKE.com.
