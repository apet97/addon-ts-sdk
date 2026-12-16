---
name: verify-clockify-addon-invariants
description: Check bounded storage, webhook leases, SQL adapters, jobs, Clockify clients, registration, signed handlers, definitions, and both TLA+ models.
---

# Verify Clockify add-on invariants

Run from the repository root with the [integration prerequisites](../../../docs/maintainers/quality-gates.md) and the pinned TLC jar described below. Set `CLOCKIFY_TEST_POSTGRES_URL` to a PostgreSQL 16 test database where a temporary schema can be created and dropped.

```sh
npm run verify:formal
npm run lint
npm run format:check
npm run verify:docs
```

Check that each of the 12 group headers says `pass`. The [runner](../../../scripts/verify-formal.mjs) accepts `--check storage|leases|sqlite|postgres|d1|client|auth|registration|bridge|jobs|define|tla|all` and `--json`. For example, run `npm run --silent verify:formal -- --check leases --json`. Exit 1 means an invariant violation and exit 2 means a runner error. A missing TLC dependency can yield a blocked group in a combined run with exit 0. Selecting `--check tla` makes it required.

Lint and format the verifier modules explicitly as well. The root scripts cover the package and release tools.

```sh
node_modules/.bin/eslint --config eslint.config.mjs --max-warnings=0 formal/*.mjs scripts/verify-formal.mjs
node_modules/.bin/prettier --check formal/*.mjs scripts/verify-formal.mjs
```

## Source evidence

The [six-group maintenance receipt](../../../formal/verification-report.md) covers the earlier revision `239b97421900f08a111d88b11df9ce4b732eaeab`. For the current checks, retain the JSON output, the commit ID, and the source fingerprint including untracked files.

```sh
git ls-files -co --exclude-standard -- addon-sdk/src | LC_ALL=C sort -u | xargs shasum -a 256 | shasum -a 256
```

## Executable coverage

| Group        | Property, bounds and adjacent writers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Storage      | Two saves cross the installation and nested webhook codec awaits, alongside one delete. The 140 orders × two generation relationships × four qualifications yield 1,120 histories. Observe encoded values, aliasing, generation and both requested row IDs. Check AES-GCM key usages and lengths, key rotation, intact v2 rows, modified generation and backend URL, damaged ciphertext, and an independently constructed legacy v1 row. Five path pairs × three installation identities cover mounted webhook lookup. Writers include caller-owned nested objects, installation lifecycle handlers, the backing store and the rotation codecs. [Store and codecs](../../../addon-sdk/src/clockify/clockify-installation-store.ts) · [Path normalization](../../../addon-sdk/src/clockify/clockify-lifecycle.ts) · [Creator templates](../../../create-clockify-addon/src/index.mjs) · [Checker](../../../formal/storage.mjs)                                                                                                              |
| Leases       | Compare boolean `claim` and detailed `claimState` on parallel stores against the same independent deadline/owner oracle. Cover all five-action words over eight actions for two workers in three retention profiles (98,304 histories). Six three-key completion orders at three caps cover FIFO. Six mixed-deadline insertion orders cover removal, key reuse and pruning. The 30 claim/settle/tick orders × four work outcomes per worker × two wrapper modes yield 960 schedules. Inspect exact results including 503 release ownership, duplicate reasons and callbacks. Probe shared options, generated attempt owners, legacy stores, seven invalid durations and the 1 ms boundary at epoch 1700000000000. Adjacent writers include the expiry heap, completed FIFO, clock, mutable options and suspended callbacks. [Store and wrapper](../../../addon-sdk/src/clockify/clockify-webhook-idempotency.ts) · [Duration contract tests](../../../addon-sdk/tests/webhook-idempotency.test.ts) · [Checker](../../../formal/leases.mjs) |
| Client       | Cross seven methods, nine bodies and sixteen first-attempt transport results (1,008 cases). Observe dispatch count, redirects, cleanup and terminal results. Four SDK reads cross caller abort and timeout, with a stream that stays open until the SDK cancels it. Probe late responses, two mutable 429 replay bodies, seven Retry-After values, abort during injected backoff, 204 settings updates and construction from stored identity, token and backend URL. The signal, timers, caller-owned body, injected fetch, stream and sleep are independent inputs to `send`, `snapshotBody`, `readText` and `sleepOrAbort`. [Client](../../../addon-sdk/src/client/index.ts) · [Checker](../../../formal/client.mjs)                                                                                                                                                                                                                                                                                                                     |
| Auth         | The 264 signed cases cross eleven fixtures, scoped/unscoped IDs, two token sources, three event headers and matching/different stored values. Observe verification, lookup arguments, real comparison and dispatch. Check both/neither/blank source at wiring time. Mutate caller policy after wiring and headers during parsing in both source modes. Two parsers share a pending PEM import, see the same import failure, then retry and reuse a successful import. Adjacent writers include request headers, application lookup, error reporting and the parser's process-wide PEM cache. [Wiring](../../../addon-sdk/src/clockify/clockify-request-handlers.ts) · [Envelope and claim checks](../../../addon-sdk/src/clockify/clockify-request-verifiers.ts) · [Parser](../../../addon-sdk/src/clockify/clockify-signature-parser.ts) · [Header extraction](../../../addon-sdk/src/clockify/clockify-request-wire.ts) · [Token comparison](../../../addon-sdk/src/shared/constant-time.ts) · [Checker](../../../formal/auth.mjs)       |
| Registration | Exercise the four descriptor registrations with schema-valid 1.4 manifests, frozen properties/arrays, manual collisions, original binding ownership and hot reload. Verified webhook and component registrations each face a frozen manifest, a partial append that throws, and a conflicting manual route. Retry a repaired append and observe dispatch. Finalize incremental manifests at 20/21 webhooks and 1/2 sidebars and inspect the Marketplace issue path. A health route, three 404s and two middleware schedules exercise the shared index and dispatch. Adjacent writers include manual and lifecycle registrations, manifest owners, health registration, the descriptor map, `unbindRoute` and `updateAllowedMethods`. [Clockify registrations and finalization](../../../addon-sdk/src/clockify/clockify-addon.ts) · [Marketplace rules](../../../addon-sdk/src/clockify/clockify-manifest-validation.ts) · [Shared router](../../../addon-sdk/src/shared/addon.ts) · [Checker](../../../formal/registration.mjs)           |

## Database and integration bounds

- [Database adapters](../../../formal/databases.mjs) race migrations and roll back failed batches from two handles. Storage and leases extend the original checks across memory, SQLite, PostgreSQL and Miniflare D1. Check the dialect list and require `postgresSchemaCleaned: true` in every group that used PostgreSQL.
- [Bridge](../../../formal/bridge.mjs) crosses signed viewer and installation sources with service profiles and compares route decisions to the installed client's scope catalog. Writes require a successful fence. Read-only operations include report POSTs.
- [Jobs](../../../formal/jobs.mjs) interleaves two workers with clock ticks, guarded transitions, recovery and shutdown on each SQL database. At the exact deadline the holder cannot write and another owner cannot yet take over. Row readback distinguishes an unsent marker from an uncertain external result.
- [Definitions](../../../formal/define.mjs) checks component shape, settings, operation-derived scopes and each webhook event in both modes. Signed lifecycle schedules include deactivation and cascade deletion with an independent workspace as a control.

## Reading the models

Use TLC 2.19 from tla2tools v1.7.4. Place the release jar at `~/.cache/tla2tools/v1.7.4/tla2tools.jar`. The [TLC runner](../../../formal/tla.mjs) verifies SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` before launching Java in a disposable directory. This receipt used OpenJDK 21.0.10 and Node 26.13.0.

The [model](../../../formal/ClockifyWebhookIdempotency.tla) and [configuration](../../../formal/ClockifyWebhookIdempotency.cfg) use two workers with distinct attempt identities, one key, one claim per worker, ticks 0–3, lease 1 and completion TTL 2. Claim, complete and release each update the store atomically. A worker may remain suspended after claiming. TLC uses one search worker and iterative deepening to depth 20, above the bound of eleven transitions. Terminal states are intentional.

`ClaimResult` compares the atomic return value with what the previous successful acquisition or completion promised at that time. `UniqueOwner`, `LiveOwnerPreserved`, `CompletionRetained` and `CompletionOwner` check ownership and retention separately. Review every violation against the corresponding store operation using the runner's steps and raw TLC states. Use the state chart in the [receipt](../../../formal/verification-report.md#lease-state-chart) or the pstack `/statechart` skill when available.

The [job model](../../../formal/ClockifyJobs.tla) and [configuration](../../../formal/ClockifyJobs.cfg) bound two workers to one subject, one row, one acquisition and renewal per worker, and ticks 0–3. Breadth-first search checks ownership, revision guards, write eligibility, row replay, stale recovery, and deletion. Inspect each model's separate state counts under `bounds`.

## Maintaining the checks

Run the suite before editing. Diff the named sources and adjacent writers from the committed ancestor through the working tree. Reconcile changed promises with owning code and regression tests. For a passing property, copy the working source, runner and verifier into a disposable directory, introduce one fault from the receipt, and require exit 1 plus the expected named counterexample. Restore the copy and rerun clean. Keep working-tree fingerprints until the checked revision is committed. Use `/maintain-formal-verification-skill` for this reconciliation.

The checks use synthetic credentials, injected transport, bounded schedules, and local databases. Legacy v1 rows lack authenticated metadata. Simulated interruptions do not establish host crash durability or exactly-once external effects. Cryptographic strength, all schema versions and live Marketplace traffic remain outside the proof.
