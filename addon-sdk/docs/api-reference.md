# API Reference

This page maps the public entry points exported by `@apet97/clockify-addon-sdk`. The package is a
layered SDK for Clockify add-ons. It includes Marketplace token/settings transport, storage
contracts, secure UI messaging, and runtime manifest validation without duplicating the separate
Clockify entity REST SDK.

The SDK is published on npm and installs with `npm install @apet97/clockify-addon-sdk`. This page
highlights the stable boundaries and commonly used symbols; the generated
[public API snapshot](https://github.com/apet97/addon-ts-sdk/blob/main/addon-sdk/public-api.snapshot.md) is the exhaustive declaration record.

## Entry Points

| Import path                                   | Purpose                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| `@apet97/clockify-addon-sdk`                  | Runtime-neutral shared routing, Clockify, client, and `testing` namespace |
| `@apet97/clockify-addon-sdk/clockify`         | Clockify-only builders, models, lifecycle types, and verification         |
| `@apet97/clockify-addon-sdk/adapters`         | Legacy Node-oriented aggregate of all adapters and body-limit helpers     |
| `@apet97/clockify-addon-sdk/adapters/node`    | Node `http` adapter only                                                  |
| `@apet97/clockify-addon-sdk/adapters/express` | Structurally typed Express adapter                                        |
| `@apet97/clockify-addon-sdk/adapters/fetch`   | Fetch/Worker adapter only                                                 |
| `@apet97/clockify-addon-sdk/client`           | Add-on token exchange, settings, and authenticated transport              |
| `@apet97/clockify-addon-sdk/ui`               | Exact-origin browser bridge and preference helpers                        |
| `@apet97/clockify-addon-sdk/testing`          | RS256 test-key and token-signing helpers                                  |
| `@apet97/clockify-addon-sdk/clockify115`      | Workspace client, verified service origins, and operation guards          |
| `@apet97/clockify-addon-sdk/stores/sql`       | SQL statements, database contract, and versioned migrations               |
| `@apet97/clockify-addon-sdk/stores/sqlite`    | Node SQLite database and Clockify stores                                  |
| `@apet97/clockify-addon-sdk/stores/postgres`  | PostgreSQL pool adapter and Clockify stores                               |
| `@apet97/clockify-addon-sdk/stores/d1`        | Cloudflare D1 binding adapter and Clockify stores                         |
| `@apet97/clockify-addon-sdk/jobs`             | Job state machines, leases, row receipts, and recovery                    |
| `@apet97/clockify-addon-sdk/define`           | Add-on definitions, typed handlers, and manifest compilation              |
| `@apet97/clockify-addon-sdk/runtime/node`     | Node startup and graceful shutdown                                        |
| `@apet97/clockify-addon-sdk/runtime/worker`   | Worker fetch handler with D1 support                                      |
| `@apet97/clockify-addon-sdk/ui/component`     | Component documents, browser mounting, actions and views                  |
| `@apet97/clockify-addon-sdk/ui/blocks`        | Escaped HTML, tables, lists, forms, the page script and the page style    |

## Defining and running an add-on

Install the [Clockify client peer](dependency-strategy.md#optional-peers) to use typed operations.
Declare each handler's operations in `uses`. You can inspect the resulting manifest without starting
a server or opening a database.

```typescript
import { defineAddon, json } from "@apet97/clockify-addon-sdk/define";

const addon = defineAddon({
  key: "workspace-summary",
  name: "Workspace summary",
  components: (component) => ({
    summary: component.sidebar({
      uses: ["workspaces.get"],
      handler: async (ctx) => json({ name: (await ctx.clockify.workspaces.get()).name }),
    }),
  }),
});

const plan = await addon.compile({ publicOrigin: "https://addon.example" });
console.log(plan.manifest.scopes);
```

This handler requires `WORKSPACE_READ`. Explicit `scopes` must match the derived set exactly.
The manifest allows one sidebar and up to
20 webhook subscriptions. Only widgets accept `width` and `height`. Choose managed fields or
`hostedSettings` for an admin page at `/settings`. Deliveries about one record run one after another.
A delivery that overlaps a live owner is stored and gets 202. A repeat of the owner's own delivery
gets 503. The owner runs the handler of each stored delivery, in up to three passes. A `reconcile` webhook runs only the last delivery of an event to arrive. If
work is still pending, the owner releases the lease and returns 503. In both modes, a SQL claim that returns at or after the running lease’s deadline
throws `WebhookLeaseExpiredError`. The route returns 503 for redelivery.

SQL reconciliation uses the last confirmed deadline until the owner publishes a new one and
clears the dirty flag in the same write. A delivery that receives 202 after that write marks
the key dirty again, even if the owner is still waiting for the database reply. A lost lease
returns 503. If a pass throws or returns 429 or 5xx, the SDK reports that failure to `onError`
when it runs another pass or loses the lease.

For reconciliation, choose either `coalesceKey` or `key`, or omit both to use the record that the event names.
Use `once` with a stable `key` only for an event that cannot return to an earlier state: a repeated key
is dropped. A successful completion is kept until uninstall. To end it sooner in a SQL database, instantiate the
add-on with `stores: createClockifyStores(db, { completedTtlMs })`.
A `once` webhook rejects `coalesceKey`.
Throws, 429 and 5xx responses release that lease. See the [delivery guide](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/webhooks-and-idempotency.md).

Builder callbacks and inline descriptors both infer the declared settings and the operations of
each handler. An omitted `uses` list grants no methods. For direct calls to helpers such as
`component.sidebar` or `webhook`, bind them with `handlersFor(settings)` first. This applies
inside a definition and in a separate module. An unbound helper has no managed fields.

```typescript
import {
  defineAddon,
  handlersFor,
  json,
  managedSettings,
  number,
} from "@apet97/clockify-addon-sdk/define";

const settings = managedSettings({
  tabs: {
    general: { name: "General", settings: { days: number({ name: "Days", value: 7 }) } },
  },
});
const { component } = handlersFor(settings);
const summary = component.sidebar({ handler: (ctx) => json({ days: ctx.settings.days }) });
const addon = defineAddon({
  key: "time-window",
  name: "Time window",
  settings,
  components: { summary },
});
```

Separate webhook declarations can share the same POST path if each event occurs once on that path.
Component options must contain only JSON values. Convert dates to text and large integers to
strings before compilation.

A settings event takes its installation generation from the first `settings.load`. Clockify
does not supply a generation with the event. A request delayed before that read can therefore
select a replacement installation. For managed settings, the SQL write checks both the loaded
generation and revision. The in-memory store checks the same fields. Each managed
`onSettingsUpdated` callback gets the values from its own successful save, even when a later
revision finishes first.

For managed and hosted settings, the SDK checks the generation with `getStatus` after binding
the client. If the check sees a deletion or replacement, the handler returns HTTP 409 without
calling the hook. A deletion after the status read can still race callback dispatch. Each
`ctx.clockify` write checks that same generation again before sending. A missing or replaced
installation blocks the write and an uncaught removal returns HTTP 401. The check cannot be
atomic with the external request. `ctx.storage` writes are bound to the same generation inside
the write itself, so a stale handler's `put` or `delete` throws `InstallationRemoved` instead of
landing in a reinstalled installation. Apply your own ordering to `ctx.db` writes, job starts and
other effects that require it.

Pass the definition to `serve` on Node or `worker` on Workers. Configure `PUBLIC_BASE_URL` and the
exact `CLOCKIFY_PARENT_ORIGIN`. Every definition includes signed lifecycle routes. For direct
`instantiate` or `ready` calls, pass `parentOrigin`. Startup fails before migrations if it is missing.
A signed lifecycle or page request whose Clockify service addresses do not fit the parent origin and
developer mode gets HTTP 401, and `onError` receives the mismatch.
During cold startup, `ready()` shares the latest pending request if a later environment fails.
Once a startup succeeds, unbound requests use the most recently requested successful instance.
Manifest-only `compile()` needs no parent origin. Provide an application-owned token `codec` to encrypt installation
and webhook credentials at rest. Keep the viewer token request-scoped. The bridge rejects redirects
even when the host only supports manual redirect handling. The `onDeleted` context omits `clockify`, `storage` and `secrets`.

Defined add-ons use `createClockifyRequestIdMiddleware` at the request boundary. With the low-level
router, register it with `addon.use`. Fetch and Node assign the ID before reading the body and return
it even on a routing, body limit or response encoding error. Set `trustIncomingRequestId` only behind
a trusted proxy that supplies a single valid `Request-Id`.

The compiler builds one route table from the operation catalog. Each handler can call only its
declared operations. Use literal scopes or a literal `allowedOperations` list to keep that restriction
in TypeScript, including when you pass a precompiled guard. Receipt downloads need a 39-character
dotted file key. Invoice payments use a 24-character alphanumeric ID. Invoice item orders start at 1
and must be safe integers. Other entity IDs use 24 hexadecimal characters.

`bridge.run` returns `incomplete` for HTTP 206. A plan or permission refusal returns `forbidden`
with the corresponding `reason`. A restriction on add-on tokens returns `restricted`. An ordinary
401 returns `expired`. The bridge propagates guard refusals and application exceptions.

On Node, choose a persistent SQLite `DATABASE_PATH`, a PostgreSQL `DATABASE_URL`, or an injected
pool. Call `close()` to drain the server and jobs. Workers use the `DB` binding by default.
Reserve memory storage for local development. SQL stores check settings revisions and cascade
installation deletion to dependent records. Each migration element must contain one SQL statement.
Put a table and its index in separate elements of the same migration. A trailing semicolon is valid.
The database keeps a digest of the statements of each version that ran. If a version has other
statements at a later start, the add-on does not start, and the error names the version. Put back the
statements that ran, and give the change a new version. A new layout of a statement is no change: you
can change line breaks, comments, the last semicolon, and white space beside a bracket or a comma.
Drain old workers before applying SDK migrations `v2` through `v4`. Migration `v2` preserves
completed once-only keys, separates reconciliation by mode and initializes the confirmed
deadline from each stored expiry. A running legacy lease with no dirty flag is retained as
`once` until its deadline.

Migration `v3` adds and backfills installation generation UUIDs in place, preserving existing
settings and foreign keys to `clockify_installations`. Older workers can insert installations
without a generation, so keep them stopped after the upgrade.

Migration `v4` also covers databases that already applied an earlier `v2` or `v3` without
`confirmed_until`. It rebuilds the installation webhook lease table with both modes, preserving
owners, pending work and completion deadlines, including the unlimited retention value `-1`.

`settings.load(workspaceId, addonId)` returns `null` for a missing installation. Before the first
save, an installed workspace returns its generation, revision zero and empty values. Pass **both**
`expectedGeneration` and `expectedRevision` from the same read to every `settings.save` call.
A generation mismatch returns `revision-conflict`. Re-read settings before applying a new change.
A credential refresh preserves the generation. Deleting and reinstalling creates a new one.

```typescript
const current = await stores.settings.load(workspaceId, addonId);
if (current) {
  const saved = await stores.settings.save({
    workspaceId,
    addonId,
    expectedGeneration: current.generation,
    expectedRevision: current.revision,
    values: { ...current.values, days: 7 },
  });
  if (!saved.ok) throw new Error(saved.reason);
}
```

Use `defineInstallationTable` from `@apet97/clockify-addon-sdk/stores/sql` or a database adapter
to define application tables with installation-scoped cascading deletion.

### Component modules, actions and views

Bundle the browser entry as an ES module. For example, run
`npx esbuild client.ts --bundle --format=esm --outfile=public/panel.js`.
Pass the bundle and styles as text. The Node example reads the module at startup. A Worker can
import the same bundle as text at build time. Assets are public. Keep all credentials and
installation data out of them. A static host at the same origin can serve these paths instead.

```typescript
import { readFileSync } from "node:fs";
import { action, component, defineAddon, view } from "@apet97/clockify-addon-sdk/define";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";

export const current = view({ handler: (ctx) => ({ userId: ctx.userId }) });
export const confirm = action({
  parseBody(value) {
    if (typeof value !== "string") throw new TypeError("Expected a user ID.");
    return value;
  },
  handler: (ctx) => ({ confirmed: ctx.body === ctx.userId }),
});
const scriptPath = "/assets/panel.js";
const stylePath = "/assets/panel.css";

export const addon = defineAddon({
  key: "viewer-panel",
  name: "Viewer panel",
  iconPath: "/icon.svg",
  assets: {
    [scriptPath]: { type: "module", body: readFileSync("public/panel.js", "utf8") },
    [stylePath]: { type: "style", body: "main { padding: 1rem }" },
    "/icon.svg": { type: "svg", body: readFileSync("public/icon.svg", "utf8") },
  },
  components: {
    panel: component.sidebar({
      handler: defineComponent({ title: "Viewer", scriptPath, stylePath }),
    }),
  },
  views: { current },
  actions: { confirm },
});
```

An `svg` asset serves an image. Each component without its own `iconPath` uses the add-on
`iconPath`, so one icon shows in the integrations list and on the sidebar.

Use type-only imports from the server in `client.ts`. The browser supplies the origin headers.
The GET view accepts the exact public origin. If `Origin` is absent, it requires
`Sec-Fetch-Site: same-origin`. A POST action always needs the exact public origin. Neither route
accepts cross-site requests. Both check the viewer credential and the installation.

```typescript
import type { confirm, current } from "./server";
import { mountClockifyComponent } from "@apet97/clockify-addon-sdk/ui/component";

const panel = mountClockifyComponent();
const viewer = await panel.callView<typeof current>("/views/current");
if (viewer) {
  const result = await panel.callAction<typeof confirm>("/actions/confirm", viewer.userId);
  document.querySelector("h1")!.textContent = result?.confirmed ? "Confirmed" : "Try again";
}
window.addEventListener("pagehide", () => panel.dispose(), { once: true });
```

For a transforming action, annotate the input to `parseBody` with the expected request shape.
For example, `parseBody(input: { countText: string })` can return `{ count: Number(input.countText) }`.
Then `callAction<typeof convert>` accepts `{ countText: "42" }` and the handler receives
`ctx.body.count` as a number. With no parser or an `unknown` parameter, the client uses the
declared handler body. To specify the types for a transforming action, supply all five, as in
`action<never, Values, Parsed, Reply, Wire>`. If `Wire` is omitted it defaults to `Parsed`.
If any wire value cannot be assigned to `Parsed`, the action requires a parser, including
when you copy the route using `typeof convert`. Replacement handlers must accept the full
declared context. Validate incoming values at runtime. A parser exception returns HTTP 400.
Views use a bodyless GET and reject `parseBody`.

Actions and views send ordinary values as JSON, including strings and objects like
`{ status: 204 }` and `{ body: "text" }`. Each value's `toJSON()` runs once. A callable field with
`toJSON()` contributes its serialized value. Plain functions and fields whose `toJSON()` returns
`undefined` are omitted. A date in a returned object or array becomes a string.
A `toJSON()` method that directly returns a `Date` produces
`{}` because the date has no enumerable fields. An `undefined` array element becomes `null`.
The inferred client type falls back to `unknown` at twelve levels of nesting. Use
`json(value, 201)` to set a JSON status, or `httpResponse({ status: 204 })` or a Fetch
`Response` for a custom response. Components, hosted settings pages, link pages, lifecycle and
webhook handlers return `HandlerResponse`: text, `Html`, `json(value)`, `httpResponse(response)`,
a Fetch `Response` or nothing for HTTP 204. `defineComponent` returns an `httpResponse()` result.
The type refuses an untagged object. At run time, as from JavaScript, these handlers send an object
with only `status`, `headers` and `body` as that HTTP response. When one of these fields is not
valid, such as a number as a header value, the handler fails with a `TypeError` that names the
field, and the request gets HTTP 500. Return `json(value)` to send such an object as JSON. Client helpers read JSON and text, return `undefined` for an empty
response and throw on a failed HTTP status.

### UI blocks

`/ui/blocks` renders HTML on the server. Each block is a pure function of its data.

- `` html`...` `` escapes each value. Only `unsafeHtml(markup)` uses markup as it is. A handler can
  return the result as a `text/html` response with a restrictive CSP.
- `table()` and `list()` sort by `order`, then by the unique `key`. They show `empty` when there
  are no rows. `pageSize` is 1 to `MAX_PAGE_SIZE` (100), by default `DEFAULT_PAGE_SIZE` (25), and they show at
  most `MAX_ROWS` (1,000) rows. When they get more, or when `total` is larger than the rows you give,
  they say how many rows there are. A table has a caption, `scope` on its header cells and a scroll
  region that the keyboard can reach.
- `rowPart(query, { name, limit })` gives the page of a long list that the viewer asks for, as
  `{ page, limit, offset }`. Read those rows, count them all, and give `{ rows, total, part }` to
  `table()` or `{ items, total, part }` to `list()`. The block shows the rows in your order, the number of all rows and the
  buttons for the previous and the next page.
- `form()` shows fields from `text`, `number`, `checkbox`, `link`, `dropdown`,
  `dropdownMultiple`, `date`, `file`, `hidden` and `secret`. `date` holds a day as YYYY-MM-DD. `file`
  sends the text of a UTF-8 file, such as a CSV file, and `accept` says which files to offer. `hidden` sends
  a value that the form does not show, such as the ID of the record that a button in a table row
  changes. A dropdown takes `labels`, from value to shown text, and shows as a select list when it
  has more than 7 options. Unless it is `required`, a person can also choose nothing, and the value
  is empty. `values` holds the present values of the record or setting; a form with
  fields to fill in does not type-check without it, because a field without a value shows its
  default. Labels are bound to inputs. Hints and errors use `aria-describedby`, and
  each error starts with "Error:". Each form has an `aria-live` output for the result. It refuses
  a field ID that is another field's ID followed by `-hint`, `-error`, `-state`, `-clear` or
  `-<number>`, because those are the element IDs of that field's parts.
  `{ ...text({ id: "rows", name: "Rows", value: "" }), multiline: true }` shows a text area. Only
  forms use `multiline`.
- `secret({ id, name, set })` is a form field for a saved secret, such as a signing key. The form
  shows "set" or "not set" and a password input with `autocomplete="new-password"` that is always
  empty. `values` cannot fill it. `parseForm()` returns `{ kind: "keep" }` for an empty field,
  `{ kind: "replace", secret }` for a new secret and `{ kind: "clear" }` when the separate "Clear
  the saved secret" box (`<id>:clear`) is selected. A new secret together with the clear box is an
  error. No error message contains the secret.
- `parseForm(fields, input)` returns typed values or throws `FormError` with one message for each
  field. It changes each `\r\n` to `\n` and keeps all other characters. A text value has at most
  `MAX_TEXT_LENGTH` (1,048,576) characters, the bytes that a request body can have. The whole form must
  fit that body, unless the runtime sets `maxBodyBytes`; a larger one answers 413. A `FormError` from `parseBody` or from the handler of
  an action, a view or a link page submit becomes `400 { errors }`.
- A form without `action` chooses what its own page shows. The script puts the fields in the query of
  the page and draws the page again. `parseQuery(fields, ctx.request.query)` returns the typed
  values, with the declared value of each field that the query lacks. The other forms of this kind keep
  their fields in the query, and each long list starts at its first page. When the page handler throws a
  `FormError`, the page keeps its content and marks the field.
- Serve `pageScript(actions)` as a module and `pageStyle` as a style. The script sends forms as
  JSON with the page credential (a clear checkbox as `false`), asks the page handler for the page again after an action that
  succeeds, and shows the new content. It keeps the focus, the scroll position, the page of each table
  and what a person typed in the other forms. The request carries the token in a header, so no URL
  holds it. The script shows field errors and results, moves focus to the first invalid
  field, empties secret fields after a save, pages tables and lists, and copies read-only values. For a screen reader, it adds the text of the
  row's `rowHeader` cell to the name of each form button in a table row. On a link page it reads the
  credential from the fragment and loads the content. When the link stops working with the action
  (401 or 410), the page shows the result and removes its forms.

```typescript
const fields = [
  text({ id: "note", name: "Note", value: "", required: true }),
  dropdown({ id: "decision", name: "Decision", value: "", allowedValues: ["Approve", "Reject"] }),
];
export const decide = action({
  parseBody: (input: unknown) => parseForm(fields, input),
  handler: (ctx) => ({ message: `Saved: ${ctx.body.decision}.` }),
});
export const panel = defineComponent({
  title: "Review",
  scriptPath: "/assets/page.js",
  stylePath: "/assets/page.css",
  body: form({ id: "review", action: "/actions/decide", fields, submit: "Save", values: {} }),
});
```

### Durable jobs

Run `migrateJobs(db)` before using a low-level job store. The second job migration assigns a
generation UUID to each existing subject and links its leases, receipts and rows to that generation.
The third job migration adds a token and a confirmed deadline to existing leases in place.
The fourth copies each existing token into a stable acquisition ID. Drain old workers before
upgrading. Each new lease gets a fresh acquisition ID and a separate renewal token.
Pass the subject itself to lease methods to pin its generation. A string ID selects the current
subject. Pass `expectedGeneration` and `expectedRevision` when you act on a previous read.
Only runner admission can enter a running state. Reading a stale subject or its running receipt
repairs it. If a replacement already holds the lease and the previous owner still appears on
the subject, reads throw `JobRepairPendingError` from `/jobs`. Retry the read after recovery. In
`defineAddon`, `jobs.status` returns that subject with status `repairing` instead.
Starts during this interval return `already-running`. Startup also closes orphaned receipts
without changing a newer subject. A start, a creation or a move that needs an open slot held by
a run whose lease expired repairs that run first, so a crash followed by a fast restart does not
block the slot. While the lease is confirmed, they return `open-subject-exists`.
In `defineAddon`, a start without `expectedRevision` that returns `already-running` because
another process holds the lease tries once more one second after that lease expires, if that
process never ended the run. A job that a crash stopped resumes soon after a restart, not at its
next scheduled run. A live process renews its lease and keeps the job, on every database. On D1
there is no second attempt, because a Worker ends with its request.

A receipt stays for seven days after its run started. After that, the next start of the same
subject deletes it, at most 500 receipts in one start. The receipts of open runs and the newest
receipt stay. A subject that does not start again keeps its receipts until uninstall. Copy a result
that you need for longer into a table of your own.

In `defineAddon`, use the job map key as the name. An optional `id` and any named slot
`oneOpenPerWorkspace: { job: name }` must match that key, even if you omit `concurrency`.
The SDK checks the name at compilation even when TypeScript only knows the ID as `string`.
The `job` preset from `/jobs` supplies standard states and rejects custom `states`. Use the
`job` helper from `/define` or an inline job to provide a custom state table. On a job with
`{ run, states }`, put `initial`, `open`, `moves` and `oneOpenPerWorkspace` inside `states`. Use
`ctx.subjectId` for `ctx.store.getSubject` and `ctx.store.getRow`. A new managed subject, lease
and running receipt commit together. Startup removes unused revision-zero reservations from
older managed admissions. `one-per-workspace` shares one open slot across jobs that select this
policy for an installation. `one-per-job` gives each named job one slot across all its stages
in that installation. `parallel` has no open-slot restriction. An open terminal or repair state
requires an open running state when the table limits open subjects.

When supplying both `concurrency` and a state table with an explicit `oneOpenPerWorkspace`,
use matching limits. `parallel` matches `false`, `one-per-workspace` matches `true` and
`one-per-job` matches `{ job: name }` for that job. Omit `concurrency` for per-stage limits.
For a list such as `oneOpenPerWorkspace: ["save"]`, each listed stage has its own slot. The
subject and receipt take the kind of the stage being entered. A transition from `fetch` to
`save` reserves the save slot until the subject leaves the open states for that stage.

Drain previous workers before changing slot policies. On every startup the SDK checks all
managed subjects, including migrated and previously unrestricted jobs. It releases obsolete
slots before assigning the new ones. If a conditional update loses a race, retry startup.
If multiple subjects need the same slot, startup stops and keeps the records. Finish the
earlier jobs or select independent slots before retrying.

The default `maxConcurrentJobs` is four across all state graphs of one instance. Jobs with `every` take at
most half of these places, and one at least: the check of the schedules waits for a free place, but a start
by a person is refused with `too-many-jobs`. A job runs up to
`maxConcurrentRows` distinct rows at a time (default 24, maximum 32). It queues up to
`maxQueuedRows` more (default 1,024). Duplicate keys share work. A full queue rejects new keys
before any claim. Submit large imports in batches.

Keep each row marker stable. A sent row is never sent again. One statement checks that the run
still owns the job and marks the row sent; `send(marker, { signal })` runs right after it and sends
one write. When the run stops before that write leaves the add-on, the mark is taken back, and the
next run sends the row. Pass
`signal` to the request: it aborts when the run's lease ends. A worker that takes the job over
reads an attempt it did not make back only after that lease end plus the 15 s attempt deadline,
so a send still in flight is not mistaken for a refusal. Use `readBack(marker, row)` to find
a late success. `row.updatedAt` retains the time of the uncertain write across takeovers and
negative searches. With `settlementMs`, an early call returns `possibly-committed` without a
search. Call `processRow` again after the interval. A single `{ status: "absent" }` keeps the
row eligible for later searches. Return `{ status: "absent", confirmed: true }` only after a
settlement wait and a complete follow-up search, for example with the peer's
`resolveUncertainWrite`. A provider can still commit after an early negative result.

Rows belong to their subject and stay until uninstall, so a subject that runs again keeps them.
To keep sends at most once across runs, such as the imports of one source account, give those runs
one subject ID. `ctx.releaseRow(rowKey)` reopens a `created` or `refused` row: the next
`processRow` with that key takes the new marker and sends once more. Call it only when the target
is confirmed gone or the refusal was fixed. It returns false, and changes nothing, for a missing,
pending, in-progress or `possibly-committed` row. `ctx.store.listRows(subjectId, { after, limit })`
and, from any handler, `ctx.jobs.rows(subjectId, { after, limit })` list up to `limit` rows
(default 500, at most 1,000) of the subject's current generation in row key order.

`ctx.sleep(ms)` waits on the add-on's clock, the `now` given to `instantiate`, and checks the fence
every ten seconds and at the end, so a run that loses its job stops waiting. On a clock that stands
still for three seconds, as in a test with a fixed `now`, it fails and says so. Pass it as `sleep` to the
peer's `createClockifyLag` so read-backs and `resolveUncertainWrite` wait on the same clock in
production and under a test's virtual time.

The fence checks the active installation, subject generation, running owner and live lease before
each external write. The conditional token rotation must return before both the original and
proposed deadlines. Rotation leaves the original deadline in effect. If renewal stops there,
the owner can retry while its lease remains live. A shorter proposal never shortens the
original lease. A timely rotation lets the SDK publish the extension if the token still matches.
Once published, the new deadline governs ownership, even if the publication reply is delayed.
Release checks the acquisition ID it read. A concurrent token rotation leaves that ID intact,
and a later acquisition changes it. When calling `leaseAcquire` directly, use a fresh owner ID
for each attempt. A release queued before its first database read can only identify the lease
by subject, generation and owner. The runner generates a fresh owner automatically. At expiry
another worker can repair or acquire immediately. The check and the external write cannot
commit atomically.

In `defineAddon`, a job's `ctx.clockify` waits out a rate-limited read. A read is an operation
whose effect in the Clockify operation table is `read`, such as `workspaces.get` or the POST
request `reports.detailed`. After a 429 it waits for the time that `Retry-After` or
`X-RateLimit-Reset` names, at most `policy.addon.hintCap` (30 seconds), or `policy.addon.fallback`
(1 second) when neither header names a time. It then checks the fence and sends the read again.
After `policy.addon.waits` (5) repeats it returns the 429, and the read fails. The SDK's retry loop
spends the same budget, and a failed fence check ends the call. It never repeats a write.
Outside a job, a read (GET or HEAD) answered 429 is sent again after the workspace pause, at most twice, when the pause ends in
[the time of the request](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/production-kit.md#the-time-of-a-request);
a call during a longer pause gets the 429 at once. A webhook does not repeat a read: it answers 500 and Clockify delivers
it again. A failure that a page, view, action, link or feed handler lets through
gets the answer in [When Clockify fails in a route](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/production-kit.md#when-clockify-fails-in-a-route).

`app.jobs.shutdown()` and `app.shutdown()` start the same drain and stop request dispatch.
Concurrent calls share a promise. Cancellation immediately blocks pending jobs from starting
their handlers. Shutdown waits for their database operations, interruptions and lease releases.
Only running jobs get a grace period to finish. `shutdownWaitMs` (default 30 seconds) covers draining and
finalization, including the HTTP listener on Node. The runner reserves up to the last third
of the interval, capped at one second, to interrupt remaining work. At the deadline it stops
renewals and Node closes active connections. If an admission is still pending, shutdown rejects
with `JobAdmissionTimeoutError`. Await the error's `settled` promise before closing caller-owned
storage. Node defers closing its own database until those admissions settle.
A stalled finalization of an already running job can leave an unconfirmed receipt. After lease expiry, the next startup, read or start in the same slot repairs it. Check persisted rows before
resuming an interrupted job.

## Core Runtime

- `ClockifyAddon` registers manifest, component, lifecycle, webhook, and custom settings routes.
- `AddonRequest`, `AddonResponse`, `RequestHandler`, and `AddonMiddleware` define the framework-free
  request/response contract used by all adapters.
- `ValidationException` and `IllegalArgumentException` mirror the Java SDK's registration errors.
- `AddonErrorReporter` and `AddonOptions` let host apps observe handled router/adapter errors without
  changing the SDK's quiet default response policy.
- `createClockifyRequestIdMiddleware()` assigns a request ID and returns it as `Request-Id`.
  Enable `trustIncoming` only behind a trusted proxy. Use `redactClockifyError()` for a bounded
  error copy without raw provider responses or original stacks.
- `buildClockifySecurityHeaders()` can manage `connect-src` with exact `connectPolicy` and
  `socketPolicy` origins. Use `socketPolicy: "none"` to omit additional socket origins.
- `encodeAddonResponseBody(response, method?)` is the encoder shared by Node, Express, and Fetch.
  It suppresses the body for HEAD and bodyless HTTP statuses.
- `isJsonBody()` accepts plain objects, including null-prototype objects, arrays, and `Date`.
  A valid date serializes to a JSON timestamp string. Unsupported top-level instances such as
  `Map`, `Set`, or a custom class cause a serialization error. Convert a map with `Object.fromEntries(map)` before returning it.

## Manifest Builders and Models

- `ClockifyManifest`, `ClockifyComponent`, `ClockifyWebhook`, `ClockifyLifecycleEvent`,
  `ClockifySetting`, `ClockifySettingsHeader`, `ClockifySettingsGroup`, `ClockifySettingsTab`, and
  `ClockifySettings` expose versioned builder factories such as `v1_5Builder()`.
- Root model aliases default to schema 1.4 for Java parity. Version-specific types and enums remain
  available under `generated.v1_2`, `generated.v1_3`, `generated.v1_4`, `generated.v1_5`,
  `generated.v1_5_1`, and `generated.v1_6`. `ClockifyManifest.v1_5_1Builder()` supports
  `TIME_OFF_REQUEST_STARTED`. The UI-blocks component location requires 1.6.
- `ClockifyScope` and `ClockifyMinimalSubscriptionPlan` are root convenience enum objects for the
  default schema version.

## Request Verification

- `createClockifySignatureParser(addonKey, options?)` creates a JWT parser using Clockify's published
  RS256 public key by default.
- `ClockifyCryptoKey`, `ClockifyPublicKeyInput`, and `ClockifyPrivateKeyInput` are the public key
  input aliases for parser overrides and testing helpers.
- `CLOCKIFY_PLATFORM_PUBLIC_KEY_PEM` and `CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256` expose the non-secret
  platform key and pinned fingerprint.
- `verifyClockifyWebhookRequest()`, `verifyClockifyComponentRequest()`,
  `verifyClockifyLifecycleRequest()`, and `verifyClockifyToken()` return typed result objects instead
  of throwing for normal authentication failures. Raw webhook verification requires
  either a stored `expectedWebhookAuthToken` or a `getExpectedWebhookAuthToken` lookup, not both, and
  nonblank signed `workspaceId` plus `addonId` context.
- `withClockifyVerifiedComponentRequest()`, `withClockifyVerifiedLifecycleRequest()`,
  `withClockifyInstalledLifecycleRequest()`, and `withClockifyVerifiedWebhookRequest()` wrap route
  handlers and return `401 Unauthorized` before application code runs when verification fails. The
  webhook wrapper requires exactly one token source: fixed `expectedWebhookAuthToken` or
  `getExpectedWebhookAuthToken`, never neither or both.
- `withClockifyHandler()` is an additive unified wrapper that normalizes every `withClockify*` kind
  above to one `(request, context)` handler signature — see the mapping table below.
- `ClockifyHeaders`, `ClockifyQueryParams`, `getClockifyHeader()`, and `getClockifyQueryParam()`
  centralize Marketplace wire names.
- `getClockifyEnvironmentContext()`, `resolveClockifyApiBaseUrl()`, and
  `resolveClockifyReportsBaseUrl()` keep region/environment URL handling claim-driven.

### Wire → header → wrapper → handler

Each `withClockify*` wrapper reads a different Marketplace credential and calls its handler with a
different arity. The table below is the exact mapping; `withClockifyHandler()` is an additive
alternative that normalizes every one of these to `(request, context)` via its `kind` option (see
row-per-kind below) without changing or removing any wrapper.

| Wire credential                                      | Header/query                                                                                                                    | Wrapper                                       | `withClockifyHandler` `kind` | Handler signature                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------- | ------------------------------------------------- |
| Signed request (any event)                           | `clockify-signature` + `clockify-webhook-event-type` header                                                                     | `withClockifyVerifiedRequest`                 | `"verified"`                 | `(request, claims, { claims, eventType })`        |
| Component auth token                                 | `auth_token` query param                                                                                                        | `withClockifyVerifiedComponentRequest`        | `"component"`                | `(request, claims, { claims })`                   |
| Lifecycle token (no `exp` required by default)       | `x-addon-lifecycle-token` header                                                                                                | `withClockifyVerifiedLifecycleRequest`        | `"lifecycle"`                | `(request, claims, { claims })`                   |
| Lifecycle token + matched `INSTALLED` payload        | `x-addon-lifecycle-token` header + JSON body                                                                                    | `withClockifyInstalledLifecycleRequest`       | `"installed"`                | `(request, payload, claims, { claims, payload })` |
| Lifecycle token + matched `STATUS_CHANGED` payload   | `x-addon-lifecycle-token` header + JSON body                                                                                    | `withClockifyStatusChangedLifecycleRequest`   | `"statusChanged"`            | `(request, payload, claims, { claims, payload })` |
| Lifecycle token + matched `SETTINGS_UPDATED` payload | `x-addon-lifecycle-token` header + JSON body                                                                                    | `withClockifySettingsUpdatedLifecycleRequest` | `"settingsUpdated"`          | `(request, payload, claims, { claims, payload })` |
| Lifecycle token + matched `DELETED` payload          | `x-addon-lifecycle-token` header + JSON body                                                                                    | `withClockifyDeletedLifecycleRequest`         | `"deleted"`                  | `(request, payload, claims, { claims, payload })` |
| Signed request + stored webhook auth token           | `clockify-signature` + `clockify-webhook-event-type` header, compared against the stored webhook auth token (not a wire header) | `withClockifyVerifiedWebhookRequest`          | `"webhook"`                  | `(request, claims, { claims, eventType })`        |

`withClockifyHandler(parser, { kind, ...options }, handler)` always calls
`handler(request, context)`, where `context: ClockifyHandlerContext<typeof kind>` carries `claims`
(and `payload`/`eventType` when the underlying wrapper supplies them). `ClockifyHandlerContext` is
parameterized on `kind`, so TypeScript keeps the same narrowing the wrapped `withClockify*` call
already gives: the four lifecycle-payload kinds (`installed`, `statusChanged`, `settingsUpdated`,
`deleted`) get `claims.workspaceId`/`claims.addonId` as required `string` (via
`ClockifyLifecycleMatchedClaims`) and `payload` typed to the exact matched payload — not the wider
`ClockifyAddonClaims | ClockifyLifecycleMatchedClaims` union a naive unification would produce.
Reach for `withClockifyHandler` when a single normalized handler shape is more convenient than
matching each wrapper's own arity; reach for the specific `withClockify*` wrapper when its extra
positional arguments (payload, claims) read more naturally at the call site.

```ts
const handleComponent = withClockifyHandler(
  parser,
  { kind: "component" },
  (request, { claims }) => ({ status: 200, body: { user: claims.user } }),
);
```

## Verified route registration

Each verified registration takes a descriptor (or the installation path), options, and a handler.
Pass `options.parser` to override the parser built from the manifest key.

| Method                                                             | Request and handler policy                                                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `addon.registerVerifiedComponent(component, options, handler)`     | GET with a verified component token. Optional `requiredRoles` lists `"OWNER"`, `"ADMIN"` or `"REGULAR_USER"` and returns 403 to a viewer whose signed workspace role is another one. |
| `addon.registerVerifiedLifecycle(event, options, handler)`         | POST with a verified header and a matched payload. The descriptor type selects the installed, deleted, status-changed, or settings-updated handler.                                  |
| `addon.registerVerifiedInstalledLifecycle(path, options, handler)` | Declares an `INSTALLED` event at the given path and passes the matched payload and claims to the handler.                                                                            |
| `addon.registerVerifiedWebhook(webhook, options, handler)`         | POST with the descriptor's event. Supply exactly one of `expectedWebhookAuthToken`, `getExpectedWebhookAuthToken`, or `installationStore`. The store form uses the descriptor path.  |

In a `defineAddon` add-on, a component or settings page answers 403, not 401, when its signed
token verifies but the installation store holds no `ACTIVE` record for that workspace and add-on,
as after `DELETED` removes the installation.

`addon.registerHealthEndpoint(path?, check?)` binds a GET route, defaulting to `/healthz`.
The default check succeeds. A synchronous or async check can return a boolean or
`{ ok, details? }`. A successful check returns HTTP 200 with JSON status `ok`.
A false or throwing check returns 503 with status `unavailable`. A throwing check also reports its
error to `onError` with `context.source` set to `health`. Keep details safe for public readers.

The registration option types are `ClockifyVerifiedEndpointOptions`,
`ClockifyVerifiedComponentRequestOptions`, and `ClockifyWebhookEndpointOptions`.
`isClockifyWorkspaceAdmin(claims)` checks a verified `workspaceRole` for owner or admin,
ignoring case and surrounding whitespace. The claim has the type `ClockifyWorkspaceRole`. A team manager's
token says `REGULAR_USER`; the skill's `people.md` shows how to ask Clockify for that role.

## Lifecycle Helpers

- `ClockifyInstalledLifecyclePayload`, `ClockifyStatusChangedLifecyclePayload`,
  `ClockifySettingsUpdatedLifecyclePayload`, `ClockifyDeletedLifecyclePayload`, and
  `ClockifyLifecyclePayload` describe documented lifecycle bodies.
- `ClockifyLifecycleMatchedClaims` is the claim shape after a lifecycle body has been matched to a
  verified token's `workspaceId` and `addonId`.
- `isClockifyInstalledLifecyclePayload()`, `isClockifyStatusChangedLifecyclePayload()`,
  `isClockifySettingsUpdatedLifecyclePayload()`, and `isClockifyDeletedLifecyclePayload()` are narrow
  runtime guards for those body shapes.
- `clockifyLifecyclePayloadMatchesClaims(payload, claims)` verifies that a lifecycle body matches the
  already verified token `workspaceId` and `addonId`, and narrows `claims` for safe persistence.

## Structured Setting Helpers

- `createClockifyTextSetting()`, `createClockifyNumberSetting()`,
  `createClockifyCheckboxSetting()`, and `createClockifyLinkSetting()` create plain
  schema-compatible setting objects with matching value types.
- `createClockifyDropdownSingleSetting()` and `createClockifyDropdownMultipleSetting()` require
  `allowedValues` alongside the dropdown value.
- `createClockifyUserDropdownSingleSetting()` and `createClockifyUserDropdownMultipleSetting()`
  cover user dropdown values without adding a manifest validator or API client.

## Adapters

- `createNodeHttpAddonServer(addon, options?)` creates a Node `http` server and enforces
  `DEFAULT_MAX_BODY_BYTES` before dispatch.
- `handleFetchRequest(addon, request, options?)` adapts Fetch-compatible runtimes such as Hono,
  Cloudflare Workers, Bun, and Deno.
- `createExpressAddonHandler(addon)` accepts structurally typed Express-like `req`, `res`, and `next`
  objects; Express remains an optional peer dependency.
- `resolveMaxBodyBytes()`, `PayloadTooLargeError`, and `isPayloadTooLargeError()` support adapter
  configuration and error handling.

## Testing

- `generateTestKeys()` creates an RS256 key pair for tests.
- `signTestToken(privateKey, addonKey, claims?, expiresIn?)` signs add-on JWTs that exercise the same
  verification path as Clockify-signed requests. The default lifetime is 30 minutes. Use
  `signTestToken(privateKey, addonKey, claims, { includeExpiration: false })` to omit `exp`.
- `createTestComponentRequest(token, overrides?)`, `createTestLifecycleRequest(token, payload, overrides?)`,
  and `createTestWebhookRequest(token, eventType, payload, overrides?)` build ready-to-verify
  `AddonRequest` values around a signed token, so a handler test does not hand-assemble headers and
  query params.
- `buildInstalledPayload(overrides?)` returns a documented `INSTALLED` lifecycle payload with every
  required field defaulted.

## Validation, Security, Storage, and Client

- `validateClockifyManifest()` and `assertClockifyManifest()` use the embedded draft-04 schema named
  by `schemaVersion`. Validation dispatches to generated static validators for 1.2-1.6; it does
  not compile AJV schemas or generate code at request time, so the same path runs under Workers.
- `normalizeClockifyManifestSchemaVersion(manifest, version)` returns a shallow copy with an
  explicit supported schema version. A conflicting existing version throws.
- `validateClockifyMarketplaceRules(manifest)` checks the named schema first, then the 20-webhook
  and one-sidebar limits, tab contents, setting ID uniqueness, and setting values and choices.
  Inspect `issues` on a failed result for the offending paths.
- Call the standalone, tree-shakable `finalizeClockifyAddon(addon)` after registration and before
  serving the manifest. It returns the validated manifest or throws
  `ClockifyManifestValidationError` with the issues.
- `createClockifyComponentHtmlResponse(html, { parentOrigin })` requires one or more exact
  parent origins for CSP framing. Wildcard hosts are rejected. Use `escapeClockifyHtmlText(value)`
  for dynamic text inserted into HTML.
- `buildClockifySecurityHeaders()`, `createClockifyHtmlResponse()`, and
  `createClockifyJsonResponse()` supply no-store browser response defaults.
- `resolveClockifyPublicOrigin()` requires configured HTTPS except for explicit localhost opt-in.
- `ClockifyInstallationStore`, `InMemoryClockifyInstallationStore`, and
  `wrapClockifyInstallationStoreWithEncryption()` cover encrypted credential persistence. Passing
  `installedAt` to `delete()` enables the generation guard; omitting it requests unconditional
  deletion. Clockify's documented `DELETED` payload does not itself provide that generation.
- `ClockifyInstallationRecord.backendUrl` holds the optional signed Marketplace base. The
  encryption wrapper supplies AES-GCM additional authenticated data (AAD) for each field in new
  `enc:v2` envelopes. Legacy `enc:v1` values can be read and upgraded on the next save.
- `createClockifyInstallationWebhookTokenLookup(store, path, options?)` loads by verified
  workspace/add-on identity and selects the matching stored path. Supply `options.baseUrl`
  when the deployment has a path prefix.
- `InMemoryClockifyIdempotencyLeaseStore.claimState(key, owner, leaseMs)` returns `acquired`,
  `in_progress`, or `completed` (the `ClockifyLeaseClaimState` union). The webhook runner generates a unique owner per attempt by
  default. With `distinguishInProgress: true` and a store implementing `claimState`, a
  duplicate result includes its `duplicateReason`.
- `ClockifyIdempotencyLeaseStore` and `runClockifyIdempotentWebhook()` define owner-specific webhook
  processing.
- `normalizeClockifyWebhookPath()` converts lifecycle-reported webhook paths and absolute HTTP(S)
  URLs to one stable lookup key. `normalizeClockifyWebhookPath(path, { baseUrl })` also strips a
  matching deployment prefix on a path-segment boundary.
- `ClockifyAddonRequestOptions` extends `RequestInit` with a `URLSearchParams` query value. The
  client encodes the query and does not forward the custom `query` field to `fetch`.
- `ClockifyAddonClient` uses `X-Addon-Token`, encoded path segments and query parameters, caller
  aborts, timeouts, manual redirect handling, transient safe-request retries, and mutation replay
  only after Clockify's own rate-limit 429. It does not retry a body that it cannot replay. Its public
  operations are `exchangeUserToken()`, `getSettings()`, `updateSettings()`, and generic
  `request()`.
- `ClockifyAddonClient.fromInstallation(record, options?)` takes the token and signed
  `backendUrl` from the same decrypted record. A missing backend URL throws.
  `getSettings()` defaults to `ClockifyStructuredSettingsResponse`. `updateSettings()`
  returns parsed JSON for a nonempty success and `undefined` for an empty success, including 204.
- `/ui` exports `CLOCKIFY_WINDOW_EVENTS`. Subscribing to `URL_CHANGED` receives a string body.
  Other titles accept an `unknown` body. `createClockifyDateFormatter(locale, options?)`
  returns a reusable `Intl.DateTimeFormat`.
- `/ui` exports `createClockifyBridge()`, `isClockifyAdminRole()`, preference application, and
  locale-aware date formatting.
