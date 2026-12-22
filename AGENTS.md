# AGENTS.md

Instructions for an agent that works in this repository. [README.md](README.md) is the guide for people.

## What this repository is

The kit turns a request into a Clockify Marketplace add-on ("Layout"). The project is independent and unofficial, not affiliated with Clockify or CAKE.com. The Clockify client and the offline emulator (the twin) come from the `clockify-ts-sdk` repository, at the commit in `.clockify-ts-sdk-ref`.

## Hard limits

- **Secrets.** Never print, log or commit a key, token, signature, private key or live Clockify payload.
- **Network and cost.** The checks in "Commands" run offline. Only when your task says so, run `npm run verify:schema-live` (reads Clockify's live schema), `npm run harness:serve` (serves a live installation), `npm run bench:agents` without `--dry-run` (starts paid agent runs).
- **Generated files.** Never edit one by hand. "Documentation ownership" names each generator.
- **History.** Commit and push only when asked. Never force-push or amend a pushed commit. Never point this history at a project with a similar name.
- **Ask first** before you change CI, authentication, the security policy, a package version or a publication setting.
- **Publishing** needs the npm owner's approval for the exact packages and versions ("Delivery").

## Commands

Run them from the repository root. You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

- `npm ci`: Install the locked dependencies. It removes the links of `local:setup`.
- `npm run local:setup`: Make the Clockify SDK and testkit importable. Run it after each `npm ci`. It links `CLOCKIFY_TS_SDK_DIR`, else `../clockify-ts-sdk` (paired mode, to work on both repositories). Without one, it fetches and builds the pinned commit in `.sdk/` (fetched mode). A second run changes nothing.
- `npm run pair:check`: Print the mode. Check the SDK checkout, commit, links and build record.
- `npm run pair:build`: Print the mode. Rebuild a paired checkout and write the record. In fetched mode it does what `local:setup` does.
- `npm run verify:quick`: The edit loop: only the tests, type checks and gates that the changed files can affect. `-- --dry-run` prints the plan. `-- --base <ref>` compares with a branch. `-- --deep` adds tests that reach the change only through a widely imported file. On a busy machine, set `VERIFY_MAX_WORKERS=2` and add `-- --serial`.
- `npm test -w @apet97/clockify-addon-sdk -- tests/<file>.test.ts`: Run one Vitest file.
- `npm run test:node`: Run the tests that need no workerd and no build. Use it on a Node older than 22.19 ([DECISIONS.md](DECISIONS.md)).
- `npm run lint` and `npm run format:check`: Check `addon-sdk/`, `scripts/`, `create-clockify-addon/` and `workers-compat/`.
- `npm run verify:fast`: Type check, generated drift, local Clockify replay, build and built imports.
- `npm run verify:docs`: Check active documents: links, anchors, navigation, the `CLAUDE.md` pointer, stale claims. Run it after you change authored Markdown.
- `npm run docs:agents`: Regenerate `llms.txt`, the build-clockify-addon skill, its recipes and copies, and the examples. It copies the code of `required-fields-audit` to `required-fields-audit-pg`.
- `npm run docs:agents:check`: Fail on a stale result of `docs:agents`, as `verify:docs` does.
- `npm run verify:generated`: Check schema provenance. Compare a fresh generation with the committed output.
- `npm run verify:formal`: Check the bounded models in `formal/`. Every group must pass. The [verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md) has the selectors and counterexamples.
- `npm run bench:agents -- --dry-run`: Validate the benchmark tasks and grade the reference solutions. It starts no agent.
- `npm run verify:full`: Run before a push: the paired build, all tests except those of the examples, type check, lint, format, and the public API, generated, docs, formal and proofs checks.
- `npm run ci:verify`: The complete gate, `verify:formal` included. It needs much memory and time. CI runs its parts in parallel: `ci:sdk`, `test:creator:1` to `test:creator:3`, `verify:examples:1` to `verify:examples:7`, and `ci:packages` with `verify:formal`.
- `npm run proofs`: List the registered checks. `npm run proofs:check` checks that list. [Quality gates](docs/maintainers/quality-gates.md) describes every gate.

Some changes need a second step:

- **The spec schema, the SDK types, an example or a skill source:** run `npm run docs:agents`, then `npm run docs:agents:check` and `npm run verify:docs`.
- **The public declarations:** build, run `npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update`, and review the snapshot diff.
- **The `ci:verify` script:** change `docs/maintainers/quality-gates.md` too. It numbers the steps, and a test compares them. Each step belongs to one job of `.github/workflows/ci.yml`.
- **A schema or a model:** change the vendored schema or the generator. Run `npm run generate -w @apet97/clockify-addon-sdk`, then `npm run verify:generated`.

## How an add-on works

Clockify loads `GET /manifest`. Then it calls the registered lifecycle, component and webhook routes.

- **The SDK owns** manifest construction and static validation, exact routing, signed-request verification, runtime adapters, storage contracts, browser-response helpers and the Marketplace add-on transport.
- **The application owns** durable persistence, secret handling, business logic, public-origin configuration, deployment and operational policy.
- **`clockify-ts-sdk` owns** entity REST resources, the CLI and MCP.

## Stable engineering rules

[The rules for the SDK runtime](docs/maintainers/architecture.md#rules-for-the-sdk-runtime) are as binding as these: installation, webhooks, routes, tokens, bodies and retries. Read them before you change `addon-sdk/src/`.

- Keep the root SDK entry point runtime-neutral. A portable entry point never imports `node:*`.
- Keep installation and webhook credentials on the server, encrypted at rest. Use ephemeral stores only for local development. Never expose installation credentials to generated UI or to logs.
- Never log tokens, signatures, private keys, outbound query strings or unsanitized credentials.
- Never send a mutation again after it could have been applied: after a lost response, a timeout, a 5xx or a `429` with another body. Clockify's own rate-limit refusal (a `429` whose `message` is "Too many requests!" or "Too many requests") comes before the write is applied.
- Never hardcode Clockify service hosts. Build `/v1` entity bases from the documented verified inputs. Keep the signed `backendUrl` for Marketplace `/addon/...` calls.
- Never edit generated models, validators or the public API snapshot by hand. Change the schema, generator or source. Update the schema provenance on purpose. Include focused regression tests and the generated diff.

Read [the Clockify facts that the SDK relies on](docs/maintainers/architecture.md#clockify-facts-the-sdk-relies-on) before you change installation, tokens, retries, the local host or deployment.

## Documentation ownership

- `AGENTS.md`: the repository instructions. The first line of `CLAUDE.md` is `@AGENTS.md`. Keep that pointer.
- `docs/getting-started.md`, `docs/how-an-addon-works.md`, `docs/guides/**`: the builder journey. Keep it task-oriented and application-facing.
- `addon-sdk/README.md`, `addon-sdk/docs/**`, `create-clockify-addon/README.md`: package and API reference. The template in `create-clockify-addon/src/index.mjs` owns the README of a created project.
- `docs/maintainers/**`: architecture, product boundaries, quality gates, publication records, live Marketplace evidence, migration and Java-parity evidence. Only `docs/maintainers/release-readiness.md` states exact published versions.
- `MARKETPLACE_DOCS/**`: captured upstream material with provenance. The numbered snapshots are not builder documentation.
- `addon-sdk/src/clockify/generated/**`, `addon-sdk/public-api.snapshot.md`: generated evidence. Change the inputs or run the update command. Never edit the output.
- `scripts/agent-docs.mjs`: generates the [build-clockify-addon skill](.claude/skills/build-clockify-addon/SKILL.md), its copy in `.agents/skills` and its recipes in `create-clockify-addon/skill`, from the texts and handlers in `scripts/recipes`, the spec schema, the SDK types and the example handlers. A `{{name}}` in a text is a value from the code. It copies the hand-written [verification skill](.claude/skills/verify-clockify-addon-invariants/SKILL.md) to `.agents/skills`. Change an input, then run `npm run docs:agents`.
- `create-clockify-addon/src/project.mjs`: generates the `AGENTS.md`, the `CLAUDE.md` and the scripts of a created project, the examples included.
- `DECISIONS.md`: each constraint whose cause is outside this repository.

Also:

- Keep the tested default SDK dependency range in the creator README equal to its template.
- Ignored local files, such as `.superpowers/**`, `GOAL.md` and `verification_report.md`, are execution notes, not documentation.
- `scripts/verify-docs.mjs` holds the exclusion list: `SKIP_DIRECTORIES`, `excluded()` and `STALE_CLAIMS`. If this file and the gate disagree, the gate is correct.

## Layout

- `addon-sdk/src/`: the add-on SDK: portable source, runtime adapters, Clockify modules, client, UI and testing exports.
- `addon-sdk/{docs,snippets,schemas,tests,scripts}/`: package reference, copy-in snippets, vendored schemas and provenance, tests, package build and verification tools.
- `create-clockify-addon/`: the creator. It generates a project from `addon.spec.json` and checks it (`propose`, `verify`, `--ready`). `src/` holds the API and the generator, `bin/` the CLI. `scripts/verify-spec-scaffolds.mjs` tests the packed packages.
- `examples/`: complete add-ons. Each is an npm workspace with its own `npm run verify`.
- `benchmark/`: measures how often an agent ships a working add-on with the kit: tasks, hidden tests, reference solutions and the runner ([benchmark/README.md](benchmark/README.md)).
- `scripts/`: documentation, release, registry and Marketplace verification tools. `scripts/harness/` is the development add-on. `sdk-pin.mjs` and `pair.mjs` own the SDK pin and setup.
- `.sdk/`: the fetched SDK. git ignores it, and `npm run local:setup` owns it.
- `.github/workflows/`: SDK and Workers CI, and the scheduled or manual live-schema checks.

## Delivery

- Keep unrelated working-tree changes. Limit each commit to the requested task. The title names the area and the effect, in the style of `git log`. The body says what was wrong, what changed and how the test proves it.
- Write the failing test first. Run focused tests while you edit. Before handoff, run the docs, generated and public-API checks that apply.
- Update user-visible docs when behavior changes.
- A green local gate does not prove an npm publish, a live Clockify check or a Marketplace submission. Record that evidence only in the maintainer documents, after the live check.
- The maintainer pushes to `main` with `scripts/ship.sh`. It pushes without force, only when `origin/main` is an ancestor of the commit. It waits for every CI run of the commit and prints what failed. Run it again to follow a rerun.
- Publish only with explicit npm-owner approval. Follow "Future release checklist" and "Publish boundary" in [release readiness](docs/maintainers/release-readiness.md). Run `npm run release:verify` for unpublished versions only.
- For a release, update both workspace versions and the lockfile together. `tests/creator.test.ts` fails when the default `sdkSpec` literal in `create-clockify-addon/src/index.mjs` differs from the SDK version.
