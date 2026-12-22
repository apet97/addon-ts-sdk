# AGENTS.md

Instructions for an agent that works in this repository. [README.md](README.md) is the guide for people.

## What this repository is

The kit turns a request into a Clockify Marketplace add-on ("Layout"). This is an independent, unofficial project, not affiliated with Clockify or CAKE.com. The Clockify client and the offline emulator (the twin) come from the `clockify-ts-sdk` repository. `.clockify-ts-sdk-ref` pins its commit.

## Hard limits

- **Secrets.** Never print, log or commit a key, a token, a signature, a private key or a live Clockify payload.
- **Network and cost.** The checks in "Commands" run offline. Run these only when your task says so:
  - `npm run verify:schema-live` reads Clockify's live schema.
  - `npm run harness:serve` serves a live installation.
  - `npm run bench:agents` without `--dry-run` starts paid agent runs.
- **Generated files.** Never edit one by hand. "Documentation ownership" names each generator.
- **History.** Commit and push only when you are asked to. Never force-push. Never amend a pushed commit. Never point this repository's history at a project with a similar name.
- **Ask first** before you change CI, authentication, the security policy, a package version or a publication setting.
- **Publishing** needs the npm owner's approval for the exact packages and versions ("Delivery").

## Commands

Run commands from the repository root. You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

| Command                                                          | Purpose                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm ci`                                                         | Install the locked dependencies. It removes the links of `local:setup`.                                                                                                                                                                                                                                                  |
| `npm run local:setup`                                            | Make the Clockify SDK and testkit importable. Run it after each `npm ci`. It links `CLOCKIFY_TS_SDK_DIR`, else `../clockify-ts-sdk` (paired mode, to work on both repositories). Without one, it fetches and builds the pinned commit in `.sdk/` (fetched mode). A second run changes nothing.                           |
| `npm run pair:check` and `npm run pair:build`                    | Print the mode. `pair:check` checks the SDK checkout, commit, links and build record. `pair:build` rebuilds a paired checkout and writes the record. In fetched mode it does what `local:setup` does.                                                                                                                    |
| `npm run verify:quick`                                           | The edit loop: only the tests, type checks and gates that the changed files can affect. `-- --dry-run` prints the plan. `-- --base <ref>` compares with a branch. `-- --deep` adds tests that reach the change only through a widely imported file. On a busy machine, set `VERIFY_MAX_WORKERS=2` and add `-- --serial`. |
| `npm test -w @apet97/clockify-addon-sdk -- tests/<file>.test.ts` | Run one Vitest file.                                                                                                                                                                                                                                                                                                     |
| `npm run test:node`                                              | Run the tests that need no workerd and no build. Use it on a Node older than 22.19 ([DECISIONS.md](DECISIONS.md)).                                                                                                                                                                                                       |
| `npm run lint` and `npm run format:check`                        | Lint and format check of `addon-sdk/`, `scripts/`, `create-clockify-addon/` and `workers-compat/`.                                                                                                                                                                                                                       |
| `npm run verify:fast`                                            | Type check, generated drift, local Clockify replay, build and built imports.                                                                                                                                                                                                                                             |
| `npm run verify:docs`                                            | Check active documents: links, anchors, navigation, the `CLAUDE.md` pointer, stale claims.                                                                                                                                                                                                                               |
| `npm run docs:agents`                                            | Regenerate `llms.txt`, the build-clockify-addon skill, its recipes and copies, and the examples. It copies the code of `required-fields-audit` to `required-fields-audit-pg`. `verify:docs` and `npm run docs:agents:check` fail when they are stale.                                                                    |
| `npm run verify:generated`                                       | Check schema provenance. Compare a fresh generation with the committed output.                                                                                                                                                                                                                                           |
| `npm run verify:formal`                                          | Check the bounded models of storage, leases, clients, signed requests, registration, jobs, definitions and spec generation. Every group must pass. For selectors and counterexamples, see the [verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md).                                            |
| `npm run bench:agents -- --dry-run`                              | Validate the benchmark tasks and grade the reference solutions. It starts no agent.                                                                                                                                                                                                                                      |
| `npm run verify:full`                                            | Run before a push: the paired build, all tests except those of the examples, the type check, lint, format, and the public API, generated, docs, formal and proofs checks.                                                                                                                                                |
| `npm run ci:verify`                                              | The complete gate, `verify:formal` included. It needs much memory and time. CI runs its parts in parallel: `ci:sdk`, `test:creator:1` to `test:creator:3`, `ci:packages`, `verify:examples:1`, `verify:examples:2`, `verify:planted:1` to `verify:planted:5` and `verify:formal`.                                        |
| `npm run proofs`                                                 | List the registered checks. `npm run proofs:check` checks that list. [Quality gates](docs/maintainers/quality-gates.md) describes every gate.                                                                                                                                                                            |

Three changes need a second step:

- **The spec schema, the SDK types, an example or a skill source:** run `npm run docs:agents`, then `npm run docs:agents:check` and `npm run verify:docs`.
- **The public declarations:** build, run `npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update`, and review the snapshot diff.
- **The `ci:verify` script:** change `docs/maintainers/quality-gates.md` too. It numbers the steps, and a test compares them. Each step belongs to one job of `.github/workflows/ci.yml`.

To change a schema or a model, change the vendored schema or the generator. Then run `npm run generate -w @apet97/clockify-addon-sdk` and `npm run verify:generated`.

## How an add-on works

Clockify loads `GET /manifest`. Then it calls the registered lifecycle, component and webhook routes.

| Owner       | Responsibilities                                                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SDK         | Manifest construction and static validation, exact routing, signed-request verification, runtime adapters, storage contracts, browser-response helpers, Marketplace add-on transport |
| Application | Durable persistence, secret handling, business logic, public-origin configuration, deployment, operational policy                                                                    |

- For `INSTALLED`, verify the signed request and the matched payload before you store `authToken` and `apiUrl`.
- Store the verified signed `backendUrl` in its own field, in the same atomic installation write.
- Treat the component `auth_token` as transient.
- Before you handle a webhook delivery, verify the event, the signed installation context and the stored expected webhook token.
- Process `DELETED` cleanup with the documented unconditional lifecycle semantics.
- Entity REST resources, the CLI and MCP belong to `clockify-ts-sdk`.

## Stable engineering rules

- Keep the root SDK entry point runtime-neutral. Put Node, Express and Fetch behavior behind adapter subpaths. Never import `node:*` from a portable entry point.
- Use Web Crypto for portable cryptography. Load `jose` only with dynamic imports, so installed ESM and CommonJS consumers stay valid.
- Registration is atomic:
  - Initialize an omitted manifest descriptor array only after its route binds.
  - An identical declaration can be reused.
  - A conflict must leave the router and the manifest unchanged.
- Verify the Clockify JWT algorithm, issuer, type, subject, expiration profile, event and installation context at the correct boundary.
- A webhook route must configure exactly one source, fixed or lookup, for its stored expected token.
- Browser messaging must match the exact trusted origin and source.
- Keep installation and webhook credentials on the server and encrypted at rest. Use ephemeral stores only for local development. Never expose installation credentials to generated UI or to logs.
- Body limits:
  - Keep the Node and Fetch semantics the same for declared and streamed bodies.
  - The host application owns Express body limits.
  - Reject a malformed size before application error handling.
  - Reject an oversized body before dispatch.
- A safe read can retry transient failures and a `429` within one budget per call.
- Never send a mutation again after it could have been applied. This includes a lost response, a timeout, a 5xx and a `429` with another body.
- Clockify's own rate-limit refusal comes before the write is applied: a `429` whose `message` is "Too many requests!" or "Too many requests". `writeOnce` and the SDK's `runWrite` send it again after a pause, a bounded number of times, with the fence check before each resend.
- A caller abort is terminal. Keep the timeout bounds validated.
- Before backoff, cancel each discarded retry body, so that it cannot replace the intended result.
- Never hardcode Clockify service hosts. Build `/v1` entity bases from the documented verified inputs. Keep the signed `backendUrl` for Marketplace `/addon/...` calls.
- Encode every dynamic path segment. Reject empty and dot-only segments before transport.
- Use `X-Addon-Token`, not `Authorization`, for Clockify add-on calls.
- Never log tokens, signatures, private keys, outbound query strings or unsanitized credentials.
- Runtime manifest validation uses generated static Draft-04 validators. Do not add a runtime AJV compiler or string code generation.
- When validator generation changes, keep `addon-sdk/THIRD_PARTY_NOTICES.md` and its packed consumer check.
- Never edit generated models, validators or the public API snapshot by hand. Change the schema, generator or source. Update the schema provenance on purpose. Include focused regression tests and the generated diff.
- The ESLint rule `repo/no-after-use-effect` rejects `afterUseEffect`. Use the supported subscription APIs.

## Clockify facts the SDK relies on

Measured on developer.clockify.me unless marked. Details: [token validation](addon-sdk/docs/token-validation.md#measured-claims), [calling Clockify](docs/guides/calling-clockify.md), [local host](docs/guides/local-host.md).

- A call outside the manifest's scopes answers 401 `Addon with id <id> does not have permission <SCOPE>.`, not the documented 403.
- The owner's component (iframe) token lives 30 minutes and has no time zone claim. The installation token lives 100 years.
- Clockify refuses the new installation token with 401 (code 4017) until the add-on has answered `INSTALLED`, and accepts it 1 to 2 ms after the answer (two installations). `TOKEN_ACTIVATION_MS` holds the limit that a job waits.
- Uninstall revokes the installation token at once (401, code 4017). A reinstall issues a new token with a new `addonId` and the same `user`. Store the token from every `INSTALLED`. Never key data by `addonId` alone.
- Clockify's own 429 (`message` "Too many requests!" or "Too many requests") refuses a write before it applies it (owner-stated, from a production measurement). `writeOnce` and `ClockifyAddonClient` resend only that, through the peer SDK's `resendRefusedWrite`.
- The time-entry list reads its `start` and `end` on the caller's clock, not as instants. `create-clockify-addon --check` reports a direct call that sends them as `E_RAW_TIME_WINDOW` ([creator README](create-clockify-addon/README.md)).
- The plan and the caller's role change answers. The local host and `--ready --plan PLAN` use the peer SDK's plan matrix (`spec/model/plans.json`) and measured role table (`spec/model/roles.json`). Owner and admin answer the same, except that an admin cannot deactivate other admins or the owner.
- The local host can make the twin send every webhook event of the manifest schema. Events that no public API can drive are built to the SDK codecs. Check the fields that your handler needs against a real delivery through the tunnel.
- Workers spec projects deploy with `npm run deploy` (`create-clockify-addon --deploy`). It refuses to deploy when `npm run verify` fails.

## Documentation ownership

| Path                                                                          | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENTS.md`                                                                   | The repository instructions. The first line of `CLAUDE.md` is `@AGENTS.md`. Keep that pointer.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `docs/getting-started.md`, `docs/how-an-addon-works.md`, `docs/guides/**`     | The builder journey. Keep it task-oriented and application-facing.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `addon-sdk/README.md`, `addon-sdk/docs/**`, `create-clockify-addon/README.md` | Package and API reference. The template in `create-clockify-addon/src/index.mjs` owns the README of a created project.                                                                                                                                                                                                                                                                                                                                                                                               |
| `docs/maintainers/**`                                                         | Architecture, product boundaries, quality gates, publication records, live Marketplace evidence, migration and Java-parity evidence. Only `docs/maintainers/release-readiness.md` states exact published versions.                                                                                                                                                                                                                                                                                                   |
| `MARKETPLACE_DOCS/**`                                                         | Captured upstream material with provenance. The numbered snapshots are not builder documentation.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `addon-sdk/src/clockify/generated/**`, `addon-sdk/public-api.snapshot.md`     | Generated evidence. Change the inputs or run the update command. Never edit the output.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `scripts/agent-docs.mjs`                                                      | Generates the [build-clockify-addon skill](.claude/skills/build-clockify-addon/SKILL.md), its copy in `.agents/skills` and its recipes in `create-clockify-addon/skill`, from the texts and handlers in `scripts/recipes`, the spec schema, the SDK types and the example handlers. A `{{name}}` in a text is a value from the code. It copies the hand-written [verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md) to `.agents/skills`. Change an input, then run `npm run docs:agents`. |
| `create-clockify-addon/src/project.mjs`                                       | Generates the `AGENTS.md`, the `CLAUDE.md` and the scripts of a created project, the examples included.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `DECISIONS.md`                                                                | Each constraint whose cause is outside this repository.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

- Keep the tested default SDK dependency range in the creator README equal to its template.
- Ignored local files, such as `.superpowers/**`, `GOAL.md` and `verification_report.md`, are execution notes, not documentation.
- `scripts/verify-docs.mjs` holds the exclusion list: `SKIP_DIRECTORIES`, `excluded()` and `STALE_CLAIMS`. If this file and the gate disagree, the gate is correct.
- Run `npm run verify:docs` after you change authored Markdown.

## Layout

| Path                                               | Contents                                                                                                                                                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addon-sdk/src/`                                   | The add-on SDK: portable source, runtime adapters, Clockify modules, client, UI and testing exports. Generated manifest code is in `src/clockify/generated/`.                                                                      |
| `addon-sdk/{docs,snippets,schemas,tests,scripts}/` | Package reference, copy-in snippets, vendored schemas and provenance, tests, package build and verification tools.                                                                                                                 |
| `create-clockify-addon/`                           | The creator: it generates a project from `addon.spec.json` and checks it (`propose`, `verify`, `--ready`). `src/` holds the API and the generator, `bin/` the CLI. `scripts/verify-spec-scaffolds.mjs` proves the packed packages. |
| `examples/`                                        | Complete add-ons. Each is an npm workspace with its own `npm run verify`.                                                                                                                                                          |
| `benchmark/`                                       | Measures how often an agent ships a working add-on with the kit: tasks, hidden tests, reference solutions and the runner. See [benchmark/README.md](benchmark/README.md).                                                          |
| `formal/`                                          | The bounded models of `npm run verify:formal`.                                                                                                                                                                                     |
| `docs/`                                            | Builder and maintainer documentation.                                                                                                                                                                                              |
| `MARKETPLACE_DOCS/`                                | Captured upstream sources.                                                                                                                                                                                                         |
| `scripts/`                                         | Documentation, release, registry and Marketplace verification tools. `scripts/harness/` is the development add-on. `sdk-pin.mjs` and `pair.mjs` own the Clockify SDK pin, setup and checks.                                        |
| `.sdk/`                                            | The fetched and built `clockify-ts-sdk` commit of `.clockify-ts-sdk-ref`. git ignores it, and `npm run local:setup` owns it.                                                                                                       |
| `.github/workflows/`                               | SDK and Workers CI, and the scheduled or manual live-schema checks.                                                                                                                                                                |

## Delivery

- Keep unrelated working-tree changes. Limit each commit to the requested task. The title names the area and the effect, in the style of `git log`. The body says what was wrong, what changed and how the test proves it.
- Write the failing test first. Run focused tests while you edit. Before handoff, run the docs, generated and public-API checks that apply.
- Update user-visible docs when behavior changes.
- A green local gate does not prove a fresh npm publish, an authenticated Clockify check or a Marketplace submission. Record that evidence only in the canonical maintainer documents, and only after the live check.
- The maintainer pushes to `main` with `scripts/ship.sh`. It pushes without force, only when `origin/main` is an ancestor of the commit. It waits for every CI run of the commit and prints the failed jobs and steps. Run it again on the same commit to follow a rerun.
- Publish only with explicit npm-owner approval for the exact packages and versions. Follow "Future release checklist" and "Publish boundary" in [release readiness](docs/maintainers/release-readiness.md).
- Do not run `npm run release:verify` against unchanged published versions: its publish dry run must reject immutable versions.
- For a release, update both workspace versions and the lockfile together. `tests/creator.test.ts` fails when the default `sdkSpec` literal in `create-clockify-addon/src/index.mjs` differs from the SDK version.
