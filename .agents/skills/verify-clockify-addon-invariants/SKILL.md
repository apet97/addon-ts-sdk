---
name: verify-clockify-addon-invariants
description: Check bounded storage, webhook leases, SQL adapters, jobs, Clockify clients, registration, signed handlers, definitions, spec generation, and both TLA+ models.
---

# Verify Clockify add-on invariants

## Prepare

1. Work from the repository root. Make the peer packages available, as the [quality gates](../../../docs/maintainers/quality-gates.md) describe.
2. Set `CLOCKIFY_TEST_POSTGRES_URL` to a PostgreSQL 16 test database. Its user must have permission to create and drop schemas.
3. Install Java at `/usr/bin/java`.
4. Put the `tla2tools.jar` of release v1.7.4 (TLC 2.19) at `~/.cache/tla2tools/v1.7.4/tla2tools.jar`. The [TLC runner](../../../formal/tla.mjs) refuses a jar whose SHA-256 is not `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`.

## Run

```sh
npm run verify:formal
npm run lint
npm run format:check
npm run verify:docs
node_modules/.bin/eslint --config eslint.config.mjs --max-warnings=0 formal/*.mjs scripts/verify-formal.mjs
node_modules/.bin/prettier --check formal/*.mjs scripts/verify-formal.mjs
```

The run passes when each command exits 0 and each of the 13 group headers says `pass`. The last two commands are necessary: the root `lint` and `format:check` scripts do not cover the verifier modules.

To run one group, give [the runner](../../../scripts/verify-formal.mjs) a selector:

```sh
npm run --silent verify:formal -- --check leases --json
```

`--check` accepts `storage|leases|sqlite|postgres|d1|client|auth|registration|bridge|jobs|define|generator|tla|all`.

| Exit code | Meaning                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 0         | Each selected group passed.                                                                                                          |
| 1         | An invariant is violated. The output gives the shortest failing steps, the observed value and the expected value.                    |
| 2         | A runner error, or a blocked group. A group is blocked when a TLC dependency is missing or when it has no properties. Fix the setup. |

For a partial local diagnosis only, add `--allow-blocked`. Blocked groups then do not fail the run, but the report still marks them blocked. Errors and violations still fail.

The last recorded full run is at commit `2178d11cd0fe8339aae0c5937e2c54248ec8320f`: 13 groups and 389 properties passed, TLC included ([receipt](../../../formal/verification-report.md)). For a new run, keep the JSON output, the commit ID and the source fingerprint. This command prints the fingerprint, untracked files included:

```sh
git ls-files -co --exclude-standard -- addon-sdk/src | LC_ALL=C sort -u | xargs shasum -a 256 | shasum -a 256
```

## Formal groups

Each group prints its bounds. "Other writers" are the other parts that change the same state: examine them when you change the code.

### storage

[Checker](../../../formal/storage.mjs). Sources: [store and codecs](../../../addon-sdk/src/clockify/clockify-installation-store.ts), [path normalization](../../../addon-sdk/src/clockify/clockify-lifecycle.ts), [creator templates](../../../create-clockify-addon/src/index.mjs).

- Two saves cross the awaits of the installation codec and the nested webhook codec, next to one delete. Encoded values, aliasing, the generation and both requested row IDs stay correct.
- AES-GCM key usages and lengths, key rotation, intact v2 rows, a changed generation or backend URL, damaged ciphertext and an independently built legacy v1 row.
- Mounted webhook lookup, for each path pair and installation identity.
- On memory, SQLite, PostgreSQL and D1, a managed settings change is a compare-and-set on the revision. Exactly one of two writers succeeds, the other gets a revision conflict, and a reinstall refuses stale first writes.

Other writers: nested objects that the caller owns, installation lifecycle handlers, the backing store, the rotation codecs.

### leases

[Checker](../../../formal/leases.mjs). Sources: [store and wrapper](../../../addon-sdk/src/clockify/clockify-webhook-idempotency.ts), [duration contract tests](../../../addon-sdk/tests/webhook-idempotency.test.ts).

- `claim` (boolean) and `claimState` (detailed) agree with one independent oracle of deadlines and owners, also on parallel stores.
- FIFO order at the cap, removal, key reuse and pruning with mixed deadlines.
- Each order of claim, settle and tick, with each work outcome, in both wrapper modes. Exact results, release ownership after 429 and 503, duplicate reasons and callbacks.
- Shared options, generated attempt owners, legacy stores, invalid durations and the 1 ms boundary.
- The `webhookLeases`, `once` and `reconcile` leases on all four stores. Reconciliation coalesces live deliveries, and only the live owner drains dirty work. Once-only keys and reconciliation keys use separate namespaces.

Other writers: the expiry heap, the completed FIFO, the clock, mutable options, suspended callbacks.

### sqlite, postgres, d1

[Checker](../../../formal/databases.mjs), for the SQL stores.

- Two handles race the migrations. One writer applies each migration and releases the lock. A failed batch rolls back.
- A settings upgrade of a populated table keeps the values, assigns stable distinct UUIDs and rejects stale generation writes after a same-time reinstall. The settings foreign key refuses another installation generation.
- The legacy webhook upgrade keeps both modes and confirms each deadline.
- Each SQL store rejects extra statements and refuses work when a delayed claim is expired.
- Once-only keys and reconciliation keys stay independent.
- SQL stalls on each side of an update. The incumbent deadline holds for dirty reconciliation and for job renewal.
- The dialect list is correct. Each group that used PostgreSQL must report `postgresSchemaCleaned: true`.

### client

[Checker](../../../formal/client.mjs). Source: [client](../../../addon-sdk/src/client/index.ts).

- Methods, bodies and first transport results, crossed: dispatch count, redirects, cleanup and terminal results.
- SDK reads with caller abort and timeout, on a stream that stays open until the SDK cancels it.
- Late responses, mutable 429 replay bodies, `Retry-After` values, abort during backoff, 204 settings updates, and construction from a stored identity, token and backend URL.

Other writers, as independent inputs to `send`, `snapshotBody`, `readText` and `sleepOrAbort`: the signal, the timers, the caller's body, the injected `fetch`, the stream and `sleep`.

### auth

[Checker](../../../formal/auth.mjs). Sources: [wiring](../../../addon-sdk/src/clockify/clockify-request-handlers.ts), [envelope and claim checks](../../../addon-sdk/src/clockify/clockify-request-verifiers.ts), [parser](../../../addon-sdk/src/clockify/clockify-signature-parser.ts), [header extraction](../../../addon-sdk/src/clockify/clockify-request-wire.ts), [token comparison](../../../addon-sdk/src/shared/constant-time.ts).

- Signed cases cross fixtures, scoped and unscoped IDs, two token sources, three event headers and equal or different stored values: verification, lookup arguments, comparison and dispatch.
- A token source that is both, neither or blank, at wiring time.
- Caller policy that changes after wiring, and headers that change during parsing, with both sources.
- Two parsers share a pending PEM import, get the same import failure, then retry and reuse a successful import.

Other writers: request headers, application lookup, error reports, the process-wide PEM cache of the parser.

### registration

[Checker](../../../formal/registration.mjs). Sources: [registrations and finalization](../../../addon-sdk/src/clockify/clockify-addon.ts), [Marketplace rules](../../../addon-sdk/src/clockify/clockify-manifest-validation.ts), [shared router](../../../addon-sdk/src/shared/addon.ts).

- The four descriptor registrations with schema-valid 1.4 manifests: frozen properties and arrays, manual collisions, ownership of the first binding, hot reload.
- Verified webhook and component registrations against a frozen manifest, a partial append that throws and a conflicting manual route. A repaired append then dispatches.
- Incremental manifests at 20 and 21 webhooks and at 1 and 2 sidebars, with the Marketplace issue path.
- A health route, three 404 responses and two middleware schedules on the shared index and dispatch.

Other writers: manual and lifecycle registrations, manifest owners, health registration, the descriptor map, `unbindRoute`, `updateAllowedMethods`.

### bridge

[Checker](../../../formal/bridge.mjs).

- The token source is `installation` or `viewer`. The service origins are `global`, `regional` or `developer`.
- Route decisions agree with `operationsForScopes` and with the scope catalog of the installed client.
- A write requires a successful fence. Read-only operations include report POSTs.
- A provider response becomes `incomplete`, `expired`, `forbidden`, `rate-limited` or `unavailable`.
- Parameter shapes of receipt, payment, order and enum, partial results and local callback errors.

The `restricted` outcome has no formal case. [clockify115-bridge.test.ts](../../../addon-sdk/tests/clockify115-bridge.test.ts) maps an add-on restriction to a clean peer error.

### jobs

[Checker](../../../formal/jobs.mjs). Two workers interleave with clock ticks, guarded transitions, recovery and shutdown on SQLite, PostgreSQL and D1.

- The state machines are the lease per subject, the receipt (`running`, `succeeded`, `failed`, `interrupted`), guarded `from -> to` moves and the row ledger (`pending`, `created`, `refused`, `possibly-committed`). A guarded move compares state, revision, owner and deadline.
- The fence reads the store once before each external write.
- A restart sends only unsent rows. It searches for an uncertain row only by the stored marker of that row.
- At the exact deadline, the old lease is expired. A new owner can take over and repair.
- A reinstallation can reuse a subject ID and a revision, so each write compares the generation.
- Orphaned receipts, pending repair under a replacement lease, open slots, bounded row concurrency, late read-back after settlement, admission barriers and stalled persistence at shutdown.
- Shutdown callers share one drain. A draining runtime refuses admissions and external writes. Shutdown drains or interrupts each run and releases its lease.

### define

[Checker](../../../formal/define.mjs).

- Component shape, settings, scopes derived from operations and each webhook event in both modes.
- Signed schedules: accepted settings during concurrent updates and a reinstall, browser origin checks, transforming parsers, status-only JSON, assets, early request IDs, bounded reconciliation and capacity shared across job tables.
- Startup slot changes across pages, active stages and the refusal of conflicting policies. Deactivation and cascade deletion do not touch an independent workspace.
- Two `close()` calls share one drain, Node closes a pending HTTP exchange within it, and a definition needs its parent origin before it serves.
- The component catalog, its install, its manifest entry and signed handler, the public module and stylesheet routes of `defineComponent`, and signed views without a scripted `Origin`.

### generator

[Checker](../../../formal/generator.mjs).

- The v2 spec schema agrees with the manifest and the installed client: each operation and scope, each runtime and store combination, component, webhook event and managed setting type, hosted settings, job policies and file ownership.
- The generator refuses the 22 unreachable operations, an unused scope and the three invalid runtime and store pairs. The diagnostic names the item.
- The five unverified operations require an opt-in. The audit service is not available through the bridge, also with the opt-in.
- A second generation repairs drift and keeps edited handlers. `--regenerate` restores generated code, keeps user code and changes nothing on invalid input.

### tla

The [TLC runner](../../../formal/tla.mjs) checks two models. See [Read a TLA+ model](#read-a-tla-model).

## Rules that only tests check

The test files are in `addon-sdk/tests`. The two tables of this skill do not cover each entry of the [unreleased changes](../../../CHANGELOG.md#unreleased). For a rule that is not here, search the tests.

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Test files                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| The Worker `fetch` and `scheduled` handlers and the `DB` binding. The Node listener.                                                                                                                                                                                                                                                                                                                                                                   | `runtime.workerd`, `readiness.workerd`, `schedules`, `runtime` |
| `mountClockifyComponent` in the browser.                                                                                                                                                                                                                                                                                                                                                                                                               | `ui-component`                                                 |
| Keys that the user removes from `package.json` stay removed. The spec icon applies on the first generation and to each component. Link pages and submit handlers survive regeneration. Generated pages load `/assets/actions.js` and `/assets/page.css`. The `build-clockify-addon` skill is in `.claude/skills` and `.agents/skills`.                                                                                                                 | `creator`, `agent-docs`                                        |
| Generated webhook examples carry IDs of 24 hex digits. `npm run verify:examples` runs `create-clockify-addon --check` and the tests of each example.                                                                                                                                                                                                                                                                                                   | The tests of each example                                      |
| `checkAddonReadiness()` and `--ready` run the add-on in the emulator, on Node or on D1 in miniflare, and pass each runtime check, redacted logs included. The checks stop when the signal aborts and drop their schema. The `key` check fails on the placeholder key and names the fix.                                                                                                                                                                | `readiness.built`, `readiness.workerd`, `creator`              |
| When the add-on cannot run, the report says how its process stopped and shows its first error lines, without Node warning lines and their hint. The Studio uses the same excerpt in crash reports.                                                                                                                                                                                                                                                     | `readiness.built`, `creator`                                   |
| The Studio previews pages, sends lifecycle, webhook and job events, shows state and checks, and restarts the add-on after each change. It answers 403 to a cross-site request and to an emulator call without an add-on token. Logs and crash reports show tokens as `[token]`. It drops its PostgreSQL schemas when it closes while a webhook handler hangs.                                                                                          | `studio.built`                                                 |
| HSTS for one year is on each response from an HTTPS origin, and on none from plain HTTP. This includes the responses that an adapter makes without `handle()`: a body over `maxBodyBytes`, a malformed length or request target, an error, the 503 before `serve()` or a Worker starts, and an Express error before `next(error)`.                                                                                                                     | `define`, `runtime`                                            |
| `html` escapes each value. Only `unsafeHtml()` inserts raw markup. A `FormError` from `parseBody`, or from an action, view or link submit handler, answers `400 { errors }`, and the page marks the rejected fields. A multi-line `text` field keeps its line breaks. `form()` refuses a field ID that is another field ID plus `-hint`, `-error`, `-state`, `-clear` or `-<number>`. The page script leaves read-only fields out of the form body.    | `blocks`                                                       |
| A `secret()` field never shows the saved value. `parseForm()` returns `{ kind: "keep" }`, `{ kind: "replace", secret }` or `{ kind: "clear" }`. A submitted secret stays out of responses and logs.                                                                                                                                                                                                                                                    | `blocks`                                                       |
| A signed link credential binds the workspace, add-on, installation, link route and subject. It expires, reads the clock at each check, and stops after deactivation and after reinstallation.                                                                                                                                                                                                                                                          | `links`                                                        |
| A job with `every: "hour"` or `every: "day"` starts once per period for each active installation, also when two processes share a store. A start that the lease of a stopped process refused runs again right after that lease expires. A Worker starts due jobs from its cron trigger.                                                                                                                                                                | `schedules`                                                    |
| In a job, `ctx.clockify` waits for a rate-limited read as long as Clockify asks, at most 30 s for each wait. It checks the fence before each repeat and fails after `policy.addon.waits` (5) repeats. The call has one budget, which the SDK retry loop shares. It never repeats a write.                                                                                                                                                              | `define`                                                       |
| A webhook or link handler sends each request once, and a webhook that gets a 429 on a read answers 500, so that Clockify redelivers it. A page, action or view handler (viewer token) sends a read that got a 429 again, at most twice, and never a write.                                                                                                                                                                                             | `define`, `kit`                                                |
| While another runner takes over a run, `jobs.status()` returns the subject with status `repairing`, and admission is refused.                                                                                                                                                                                                                                                                                                                          | `define`                                                       |
| An uninstall locks the job leases of the installation before its subjects, the same order as a job. It tries at most three times after `40P01` or `40001`. The webhook FIFO cap locks per lease table, so the schemas of one database do not wait for each other.                                                                                                                                                                                      | `stores-sql`, `stores-postgres`                                |
| `onError` gets source `job` with the error of a failed job, `health` with the error of a health check, and `router` for an installation that is signed for services outside the parent origin. Without `onError`, a defined add-on writes each handler, job and health failure once to stderr, redacted. Redaction keeps the words `headers` and `body`. `job` and `storage` are new values of `AddonErrorSource`, a breaking change in the changelog. | `define`, `clockify-dispatch`, `clockify-security-policies`    |
| When the token codec cannot read stored credentials, `onError` gets an `AddonStorageError` with source `storage`.                                                                                                                                                                                                                                                                                                                                      | `define`                                                       |
| An invalid manifest names the field that the Marketplace rules reject. A webhook error names its declaration. A parent origin that is not exact fails before any migration, and the message asks "Did you mean" with the parsed origin.                                                                                                                                                                                                                | `define`                                                       |
| A handler result with only `status`, `headers` and `body`, one of them invalid, fails with a `TypeError` that names the field, and the response is 500. A TypeScript handler returns `HandlerResponse`, so a bare object does not compile. A valid untagged response from JavaScript is sent as that response.                                                                                                                                         | `define`                                                       |
| `handle()` never calls a `route` or `identify` member of a subclass: the router keeps its request-ID routing in ECMAScript private members.                                                                                                                                                                                                                                                                                                            | `router`                                                       |
| The define entry exports `JobOptionsOverride`, the type of `RuntimeEnv.jobOptions`. `npm run type-check` compiles the probe.                                                                                                                                                                                                                                                                                                                           | `types/jobs.probe.ts`                                          |
| Each documented quick start runs from packed packages with both peers and passes `--key`. The gate fails when a served manifest keeps the placeholder key.                                                                                                                                                                                                                                                                                             | `quick-start`, `npm run verify:quick-start` (in `ci:verify`)   |

A name such as `define` in this table is the file `define.test.ts`.

## Read a TLA+ model

The [webhook lease model](../../../formal/ClockifyWebhookIdempotency.tla) and its [configuration](../../../formal/ClockifyWebhookIdempotency.cfg):

- Bounds: two workers with distinct attempt identities, one key, one claim per worker, ticks 0–3, lease 1, completion TTL 2. TLC uses one search worker and iterative deepening to depth 20, above the bound of eleven transitions. Terminal states are intentional.
- Claim, complete and release each update the store atomically. A worker can stay suspended after its claim.
- `ClaimResult` compares the atomic return value with the promise of the previous successful acquisition or completion. `UniqueOwner`, `LiveOwnerPreserved`, `CompletionRetained` and `CompletionOwner` check ownership and retention.

The [job model](../../../formal/ClockifyJobs.tla) and its [configuration](../../../formal/ClockifyJobs.cfg):

- Bounds: two workers, one subject ID across two generations, one row, one acquisition and one renewal per worker, ticks 0–3. The search is breadth-first.
- Invariants: `LeaseExclusion`, `JobOwnerPreserved`, `JobRevisionCAS`, `FencedWrites`, `NoRowReplay`, `StaleRepairOnly`, `DeletionCascades`, `GenerationIsolation`, `DeadlineTakeover`, `DeadlineRepair`, `NoLapsedRenewal`.
- It runs twice. `ClockifyJobs` uses a two-tick lease, so that a renewal can extend a live deadline. `ClockifyJobsLease1` keeps the one-tick boundary case. The invariant and state counts of each run are in `bounds`.

If an invariant fails, compare the steps and raw TLC states with the store operation that they name. The [lease state chart](../../../formal/verification-report.md#lease-state-chart) shows the legal moves.

## Maintain the checks

1. Run the suite before you edit.
2. Compare the named sources and the other writers, from the committed ancestor to the working tree.
3. For each changed promise, update the code that owns it and its regression test.
4. Prove that a passing property can fail. Copy the source, runner and verifier to a disposable directory. Add one fault from the [receipt](../../../formal/verification-report.md). The run must exit 1 and name the expected counterexample.
5. Restore the copy and run it again. It must pass.
6. Keep the fingerprint of the working tree until you commit the checked revision.

## Limits

The checks use synthetic credentials, injected transport, bounded schedules and local databases. They do not prove host crash durability or exactly-once external effects. Cryptographic strength, each schema version and live Marketplace traffic are not covered. Legacy v1 rows have no authenticated metadata.
