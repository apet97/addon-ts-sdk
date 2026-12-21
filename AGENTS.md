# AGENTS.md

Rules for any person or agent that works in this repository.

## How an add-on works

Clockify loads `GET /manifest`. Then it calls the registered lifecycle, component and webhook routes.

| Owner | Responsibilities |
| --- | --- |
| SDK | Manifest construction and static validation, exact routing, signed-request verification, runtime adapters, storage contracts, browser-response helpers, Marketplace add-on transport |
| Application | Durable persistence, secret handling, business logic, public-origin configuration, deployment, operational policy |

- For `INSTALLED`, verify the signed request and the matched payload before you store `authToken` and `apiUrl`. Store the verified signed `backendUrl` in its own field, in the same atomic installation write.
- Treat the component `auth_token` as transient.
- Before you handle a webhook delivery, verify the event, the signed installation context and the stored expected webhook token.
- Process `DELETED` cleanup with the documented unconditional lifecycle semantics.
- Entity-specific Clockify REST resources, the CLI and MCP belong to the separate `clockify-ts-sdk`.

## Commands

Run commands from the repository root.

| Command | Purpose |
| --- | --- |
| `npm run proofs` | List the repository checks. |
| `npm run proofs:check` | Check the registered names and purposes. |
| `npm run harness:test` | Build the SDK and check the development add-on offline. |
| `npm run pair:build` and `npm run pair:check` | Build the pinned client and testkit, and verify the linked outputs. See [Quality gates](docs/maintainers/quality-gates.md). |
| `npm ci` | Install the locked workspace dependencies. |
| `npm test -w @apet97/clockify-addon-sdk -- tests/<file>.test.ts` | Run one Vitest file. |
| `npm run test:node` | Run the tests that need no workerd and no build. Use it on Node 22.13 to 22.18 ([DECISIONS.md](DECISIONS.md)). |
| `npm run test:minimum` | Build, then run the `node` and `built` test projects. The Node 22.13 CI leg runs it. |
| `npm run verify:fast` | Type-check, check generated drift, replay local Clockify fixtures, build and verify built imports. |
| `npm run verify:docs` | Check active docs: links, anchors, navigation, the `CLAUDE.md` pointer, stale claims. |
| `npm run docs:agents` | Regenerate `llms.txt`, the build-clockify-addon skill, its recipes and copies, and the examples. `verify:docs` and `npm run docs:agents:check` fail when they are stale. |
| `npm run verify:generated` | Check schema provenance and compare a fresh generation with the committed output. |
| `npm run verify:scaffolds` | Test four templates. With the built client and testkit, also test the five spec targets, PostgreSQL and D1 included. |
| `npm run verify:quick-start` | Run each marked quick start with packed packages, check each generated manifest, then run the consumer checks. |
| `npm run ci:verify` | Run the full local and CI gate: docs, coverage, package, scaffold and audit checks. |
| `npm run verify:schema-live` | Compare the vendored schemas with the live Clockify schema. Manual only, not in CI. |
| `npm run release:preflight` | Just before an authorized publish, confirm npm lacks the proposed versions. |
| `npm run release:verify` | Run CI, live-schema and publish dry-run checks. Only for new unpublished versions. |
| `npm run verify:registry` | After publication, verify both public artifacts from a disposable consumer. |

## Edit-verify loop

1. **While you edit:** run `npm run verify:quick`. It reads the changed files: the working tree against `HEAD`, plus untracked files. Use `-- --base <ref>` for a branch, or `-- <paths>`. It runs only the tests that import those files (directly, through other files, by name, or by a spawned file name). It also runs the incremental type-check of each touched package and the checks those paths select: `verify:docs` for Markdown, `docs:agents:check` for spec, SDK or example sources, and `verify:generated` for schemas. `-- --dry-run` prints the plan. `-- --deep` also follows imports through widely imported files such as `src/index.ts`. The full suite covers built-output tests (`*.built.test.ts`) and effects across packages.
2. **Before a push:** run `npm run verify:full`. It checks (or builds) the paired client and builds the SDK. Then it runs `npm test` (every project), `type-check`, `verify:generated`, `verify:docs`, `docs:agents:check`, `verify:formal` and `proofs:check` as concurrent lanes. It prints one line per lane and keeps each log in `node_modules/.cache/verify-full/`. `npm run ci:verify` stays the complete CI gate.

On a busy machine, `VERIFY_MAX_WORKERS=2 npm run verify:quick -- --serial` limits the test workers and runs one step at a time.

Measured on 2026-12-19 on 8 cores, with other jobs holding the load average at 20-170 (a quiet machine is faster): a one-file change took about 20 s in an example or the creator, 1.5-2 minutes for a script whose test builds a checkout, and 1.5-9 minutes in `addon-sdk/src`. Workerd and PostgreSQL tests take most of the time, and they time out under that load. A change behind `src/index.ts` or `src/clockify/index.ts` reaches its tests only with `-- --deep`: a planted length bug in `src/shared/constant-time.ts` passed the default selection.

`npm run verify:formal` checks bounded storage, leases, clients, signed requests, registration, jobs, definitions and spec generation. All 13 groups must pass. Use `--allow-blocked` only for a partial diagnostic run. The [verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md) documents selectors, counterexamples and the pinned TLC model checks.

Root lint and format cover `addon-sdk/`, `scripts/`, `create-clockify-addon/` and `workers-compat/`. The ESLint rule `repo/no-after-use-effect` rejects `afterUseEffect`. Use the supported subscription APIs.

To change the public declarations:

1. Build.
2. Run `npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update`.
3. Review the snapshot diff.

To change a schema or a model, start from the vendored schema or the generator. Then run `npm run generate -w @apet97/clockify-addon-sdk` and the generated-drift check.

## Documentation ownership

| Path | Owns |
| --- | --- |
| `AGENTS.md` | The repository instructions. The first line of `CLAUDE.md` is `@AGENTS.md`. Keep that pointer. |
| `docs/getting-started.md`, `docs/how-an-addon-works.md`, `docs/guides/**` | The builder journey. Keep it task-oriented and application-facing. |
| `addon-sdk/README.md`, `addon-sdk/docs/**`, `create-clockify-addon/README.md` | Package and API reference. The template source in `create-clockify-addon/src/index.mjs` owns the README of a created project. |
| `docs/maintainers/**` | Architecture, product boundaries, quality gates, publication records, live Marketplace evidence, migration and Java-parity evidence. Only `docs/maintainers/release-readiness.md` states exact published versions. |
| `MARKETPLACE_DOCS/**` | Captured upstream material with provenance. The numbered snapshots are not builder documentation. |
| `addon-sdk/src/clockify/generated/**`, `addon-sdk/public-api.snapshot.md` | Generated evidence. Change the inputs or run the update command. Never edit the output. |
| `scripts/agent-docs.mjs` | Generates the [build-clockify-addon skill](.claude/skills/build-clockify-addon/SKILL.md), its copy in `.agents/skills` and its recipes in `create-clockify-addon/skill`. The inputs are the spec schema, the SDK types and the example handlers. It also copies the hand-written [verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md) to `.agents/skills`. Change an input, then run `npm run docs:agents`. `npm run docs:agents:check` fails on drift. |
| `DECISIONS.md` | Each constraint whose cause is outside this repository. |
| `docs/archive/**` | Historical evidence. |

Keep the tested default SDK dependency range in the creator README equal to its template. Ignored local files, such as `.superpowers/**`, `GOAL.md` and `verification_report.md`, are execution notes, not documentation.

`scripts/verify-docs.mjs` holds the exclusion list: `SKIP_DIRECTORIES`, `excluded()` and `STALE_CLAIMS`. If this file and the gate disagree, the gate is correct. Run `npm run verify:docs` after you change authored Markdown.

## Stable engineering rules

- Keep the root SDK entry point runtime-neutral. Put Node, Express and Fetch behavior behind adapter subpaths. Never import `node:*` from a portable entry point.
- Use Web Crypto for portable cryptography. Load `jose` only with dynamic imports, so installed ESM and CommonJS consumers stay valid.
- Registration is atomic. Initialize an omitted manifest descriptor array only after its route binds. An identical declaration can be reused. A conflict must leave the router and the manifest unchanged.
- Verify the Clockify JWT algorithm, issuer, type, subject, expiration profile, event and installation context at the correct boundary.
- A webhook route must configure exactly one fixed or lookup source for its stored expected token.
- Browser messaging must match the exact trusted origin and source.
- Keep installation and webhook credentials on the server and encrypted at rest. Use ephemeral stores only for local development. Never expose installation credentials to generated UI or to logs.
- Keep the Node and Fetch body-limit semantics the same for declared and streamed bodies. The host application owns Express body limits. Reject a malformed size before application error handling. Reject an oversized body before dispatch.
- A safe read can retry transient failures and a `429` within one budget per call.
- Never send a mutation again after it could have been applied: a lost response, a timeout, a 5xx and a `429` with another body included. Clockify's own rate-limit refusal (a `429` whose `message` is "Too many requests!" or "Too many requests") comes before the write is applied: `writeOnce` and the SDK's `runWrite` send it again after a pause, at most 10 times, with the fence check before each resend.
- A caller abort is terminal. Keep the timeout bounds validated. Before backoff, cancel each discarded retry body, so that it cannot replace the intended result.
- Never hardcode Clockify service hosts. Build `/v1` entity bases from the documented verified inputs. Keep the signed `backendUrl` for Marketplace `/addon/...` calls.
- Encode every dynamic path segment. Reject empty and dot-only segments before transport.
- Use `X-Addon-Token`, not `Authorization`, for Clockify add-on calls.
- Never log tokens, signatures, private keys, outbound query strings or unsanitized credentials.
- Runtime manifest validation uses generated static Draft-04 validators. Do not add a runtime AJV compiler or string code generation. When validator generation changes, keep `addon-sdk/THIRD_PARTY_NOTICES.md` and its packed consumer check.
- Never edit generated models, validators or the public API snapshot by hand. Change the schema, generator or source. Update the schema provenance on purpose. Include focused regression tests and the generated diff.

## Clockify facts the SDK relies on

Measured on developer.clockify.me unless marked. Details: [token validation](addon-sdk/docs/token-validation.md#measured-claims), [calling Clockify](docs/guides/calling-clockify.md), [local host](docs/guides/local-host.md).

- A call outside the manifest's scopes answers 401 `Addon with id <id> does not have permission <SCOPE>.`, not the documented 403.
- The owner's component (iframe) token lives 30 minutes and has no time zone claim. The installation token lives 100 years.
- Uninstall revokes the installation token at once (401, code 4017). A reinstall issues a new token with a new `addonId` and the same `user`. Store the token from every `INSTALLED`; never key data by `addonId`.
- Clockify's own 429 (`message` "Too many requests!" or "Too many requests") refuses a write before applying it (owner-stated, from a production measurement). `writeOnce` and `ClockifyAddonClient` resend only that, through the peer SDK's `resendRefusedWrite`.
- The plan and the caller's role change answers. The local host and `--ready --plan PLAN` use the peer SDK's plan matrix (`spec/model/plans.json`) and measured role table (`spec/model/roles.json`). Owner and admin answer the same, except that an admin cannot deactivate other admins or the owner.
- The local host can make the twin send all 51 webhook events of the manifest schema. Events no public API can drive are built to the SDK codecs; check fields your handler needs against a real delivery through the tunnel.
- Workers spec projects deploy with `npm run deploy` (`create-clockify-addon --deploy`), which refuses to deploy when `npm run verify` fails.

## Layout

| Path | Contents |
| --- | --- |
| `addon-sdk/src/` | Portable SDK source, runtime adapters, Clockify modules, client, UI and testing exports. Generated manifest code is in `src/clockify/generated/`. |
| `addon-sdk/{docs,snippets,schemas,tests,scripts}/` | Package reference, copy-in snippets, vendored schemas and provenance, tests, package build and verification tools. |
| `create-clockify-addon/src/` | Creator API and project templates, the project README included. `bin/` is the CLI. `scripts/verify-scaffolds.mjs` owns the packed scaffold proof. |
| `docs/` | Builder and maintainer documentation. |
| `MARKETPLACE_DOCS/` | Captured upstream sources. |
| `scripts/` | Documentation, release, registry and Marketplace verification tools. |
| `.github/workflows/` | SDK and Workers CI, and the scheduled or manual live-schema checks. |

## Delivery

- Keep unrelated working-tree changes. Limit each commit to the requested task.
- Run focused tests while you edit. Before handoff, run the applicable docs, generated and public-API checks, and `npm run ci:verify`.
- Update user-visible docs when behavior changes.
- A green local gate does not prove a fresh npm publish, an authenticated Clockify check or a Marketplace submission. Record that evidence only in the canonical maintainer documents, and only after the live check.
- Do not change CI, authentication, security policy, package versions or publication settings without explicit authority.
- Do not run `release:verify` against unchanged published versions. Its publish dry run must reject immutable versions.
- Commit when requested. Push only when explicitly requested.
- Publish only with explicit npm-owner approval for the exact packages and versions. When both packages are authorized, publish the SDK first and the creator second. Then run `npm run verify:registry`.
- For an authorized two-package release:
  1. Update both workspace versions and the lockfile together. Keep the default `sdkSpec` literal in `create-clockify-addon/src/index.mjs` and its README mention equal to the new SDK version. If they differ, `tests/creator.test.ts` fails.
  2. Run `release:preflight`, then `release:verify`.
  3. Push the exact source. Wait for green CI before you publish.
  4. Record the post-registry receipt in `docs/maintainers/release-readiness.md`.
- For a direct `main` push, run `scripts/ship.sh`. It fetches `origin`, refuses when `origin/main` is not an ancestor of the commit, pushes without force, confirms that the remote tip is the commit, then waits for every CI run of the commit and prints the jobs and steps that failed. Run it again on the same commit to follow a rerun.
- Never force-push or amend a pushed commit. Never point this repository's history at a project with a similar name.
- This is an independent, unofficial project. It is not affiliated with Clockify or CAKE.com.
