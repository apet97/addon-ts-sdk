# Webhooks and Idempotency

## Mental model

Webhook safety has two independent gates: authenticate the delivery for the correct installation,
then make processing idempotent. A valid signature does not make retries impossible, and an
idempotency key does not authenticate the sender.

Assume at-least-once delivery. The stable event key identifies the work; the lease owner identifies
one processing attempt.

## What Clockify sends

Clockify sends a `POST` to the registered webhook path with `clockify-signature`,
`clockify-webhook-event-type`, and an event body. The signature must match the webhook token stored
for the verified installation and route. The signed claims must contain nonblank `workspaceId` and
`addonId` context.

Clockify can redeliver an event after a timeout or server failure, so the same business event may
arrive more than once.

## What the SDK does

`withClockifyVerifiedWebhookRequest()` requires an expected event type and exactly one token source:
a fixed `expectedWebhookAuthToken` or `getExpectedWebhookAuthToken`. With a lookup, the wrapper
first verifies the signature JWT, event, and nonblank installation context, then calls the lookup
with verified `workspaceId`, `addonId`, and `eventType`, compares the resolved stored token, and only
then invokes the handler.

A missing event type, a missing or ambiguous token source, or a non-function lookup are
configuration mistakes, not verification failures — `withClockifyVerifiedWebhookRequest()` throws
immediately when called with one, instead of registering a handler that silently 401s every real
delivery. Pass `onError` to observe a lookup that resolves to no stored token at request time
(e.g. an unrecognized installation) before the 401 is returned.

The Node and Fetch adapters bound and buffer the request body before route verification. Their
default maximum is 1 MiB, and an oversized body returns `413` before the webhook handler. Express
body parsing and limits belong to the host application.

`normalizeClockifyWebhookPath()` reduces an absolute HTTP(S) URL to its path, collapses repeated
slashes, adds a missing leading slash, and removes a trailing slash. Use the helper when you store
paths from `INSTALLED` and when you look them up. With `normalizeClockifyWebhookPath(path, { baseUrl })`,
a base ending in `/apps/time` strips that prefix from `/apps/time/webhooks/expense`, yielding
`/webhooks/expense`. The helper matches whole path segments. The lower-level wrapper accepts
`getExpectedWebhookAuthToken: createClockifyInstallationWebhookTokenLookup(store, path, { baseUrl })`. This keeps a live value such as
`//webhooks/time-entry` equal to the registered `/webhooks/time-entry` path.

`runClockifyIdempotentWebhook()` claims an owner-specific lease, returns `duplicate` without running
work when the key is busy or complete, and calls `release` after a throw, HTTP 429, or a status
of 500 or greater. Other results complete the key. If both `work` and cleanup fail, the helper
preserves the `work` error. A failed release after a retryable response propagates once.

With `defineAddon`, use `reconcile`, the default, for changes to an entity. `once` drops a delivery
whose key was handled before. It fits only work that must not run twice, for an event that happens
once for each record, such as `NEW_PROJECT`. It is wrong for an event that can return to an earlier
state. An entry that goes from 1 h to 2 h and back to 1 h sends the first body again, and so does an
entry that is deleted, restored and deleted: `once` drops that last change. `create-clockify-addon`
refuses such a spec with `E_WEBHOOK_MODE`.

Deliveries about one record of one installation run one after another, in both modes, across every
event, webhook and process of the add-on. The record is the one that the event names: every event of
a time entry names the entry, and so do those of an approval, an expense, an assignment and a
time-off request. A changed rate names a person and a project, and both together are the record. A
`key` on a `reconcile` webhook replaces the record. Deliveries with the same key then share one turn.

A delivery that finds its record busy is stored, and Clockify gets 202 at once. The delivery that has
the turn then runs the handler of each stored one:

- Each event gets its own handler. Of several deliveries of one event, `reconcile` runs only the last
  one to arrive, with its payload. That can be an old one that Clockify sent again, because a delivery
  has nothing that orders it. `once` runs each distinct one.
- A stored delivery stays until its handler accepts it. When it fails, the running delivery answers
  HTTP 503. Clockify sends that one again, and the stored one runs with it. So for up to 24 hours,
  each delivery about that record gets 503 while a stored one fails, and its own handler, which
  accepted it, runs again with each attempt. After 24 hours the stored one is dropped, and
  `failedWebhooks` still lists it.
- `onError` hears each failure of a stored delivery. `failedWebhooks` lists it, also after an answer of
  4xx. It does not list the running delivery when its own handler accepted it.
- After three passes that all found new deliveries, the running delivery answers 503 too.
- When Clockify sends the running delivery again, that repeat gets 503 and is not stored. So when the
  process that has the turn dies or answers too late, Clockify still sends its delivery again. That
  one runs the stored deliveries too. In the recordings Clockify tried again after 18 to 61 seconds,
  then 11 minutes later, then 31 minutes later.
- While `replayWebhooks` has the turn, a new delivery gets 503, because Clockify does not send a
  replayed one again.

An error of an earlier pass goes to `onError`. SQL acquisitions that expire while waiting for the
database fail before the handler runs.

`failedWebhooks` lists each delivery that failed, once, with the number of its attempts and the time of
the first one that failed. It goes off the list when an attempt succeeds, or when a newer delivery of the
same event took its place before it ran. `ctx.receivedAt` in the handler is that time too, or the time at
which the delivery arrived when no attempt has failed.

A payload can still be old, because Clockify sends a refused delivery again later. Read the current
state in the handler, also for `TIME_ENTRY_DELETED` and `EXPENSE_DELETED`: a person can restore the
record before an old deletion arrives. `deliveredEntry(ctx.clockify, ctx)` reads the time entry of a
delivery, and `currentRecord(ctx, read)` any other record. The entry has `tagIds`, `taskId`, `projectId` and
`userId`, and no `tags`, `task`, `project` and `user`. Both give `undefined` when the record is gone:

- Clockify says "not found" with HTTP 404 or with the recorded 400 "Time entry doesn't belong to
  Workspace". It can say the same for a short time about a record that it has just created, so both read
  again for up to 3.75 seconds. For a deletion they read once.
- An event that reports a new record then fails, so that Clockify sends it again. When an attempt 15
  seconds later or more does not find the record either, somebody deleted it.
- Every other refusal, such as 401 or 403, says nothing about the record. It fails the delivery, and
  Clockify sends it again.

Outside a delivery, for example in a job that looks after an entry whose ID it stored, `recordOrGone(read)` reads once
and gives `undefined` when Clockify no longer has the record.

A reading is as old as its request, so to compare which state is newer, take `ctx.now()` before the read.

## Which events to receive

One kind of change can arrive with more than one event. The recorded deliveries show which change sends
which events:

| Change of a time entry                      | Events                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A finished entry is added                   | `NEW_TIME_ENTRY`                                                                                             |
| A timer starts                              | `NEW_TIMER_STARTED`                                                                                          |
| A timer stops                               | `TIMER_STOPPED`, and neither `NEW_TIME_ENTRY` nor `TIME_ENTRY_UPDATED`                                       |
| An entry is edited, or set running again    | `TIME_ENTRY_UPDATED`                                                                                         |
| A finished entry is split                   | `TIME_ENTRY_UPDATED` and `TIME_ENTRY_SPLIT` for the first part, `NEW_TIME_ENTRY` for the second              |
| A running timer is split                    | The same three events. `TIMER_STOPPED` does not come, and the second part still runs                         |
| An entry is deleted, and a person undoes it | `TIME_ENTRY_DELETED`, then `TIME_ENTRY_RESTORED` and `NEW_TIME_ENTRY`, both with the ID of the deleted entry |

So an add-on that follows `NEW_TIME_ENTRY`, `TIMER_STOPPED`, `TIME_ENTRY_UPDATED` and
`TIME_ENTRY_DELETED` gets each change in the table, except the start of a timer. `NEW_TIME_ENTRY` can
name an entry that the add-on already knows, or one that still runs: read the entry and do not count
events. An expense that comes back sends only `EXPENSE_RESTORED`.

`create-clockify-addon` refuses a spec that receives one of these events and misses another that
completes it (`E_WEBHOOK_EVENTS`). An add-on with tables of its own needs every event that changes,
removes or restores a record that it follows. A request that waits for a decision is such a record,
also for an add-on that asks only for the new ones: only `TIME_OFF_REQUEST_WITHDRAWN` tells that a
person took a time-off request back, and only `APPROVAL_REQUEST_STATUS_UPDATED` tells that a submitted
timesheet was approved, rejected or withdrawn. To leave an event out on purpose, write the reason in
the webhook's `without` field. The proposal shows it.

## What your application must do

Persist each webhook token server-side by installation, event type, and declared path. Bind the
path in the lookup closure because `getExpectedWebhookAuthToken` receives verified installation and
event context, not a path.

Choose a stable event key from verified installation context, event type, and a provider/business
event identifier. The ID of a record identifies the record, not one change of it. Do not use a random value or processing timestamp as the key, and do not include a
credential. Give every processing attempt a distinct nonblank owner and a bounded lease duration.

Use a durable lease store in production. Distributed `claim`, `complete`, and `release` operations
must be atomic and conditional on the current owner; an unguarded read-then-write implementation is
not sufficient. Keep the business write idempotent or transactional as well—the lease coordinates
attempts but is not a substitute for a business-data transaction.

By default, `InMemoryClockifyIdempotencyLeaseStore` retains every completed entry. A long-lived
process can therefore grow its lease map without bound. Set `completedTtlMs`,
`maxCompletedEntries`, or both to bound completed-entry retention. The store removes expired
entries during `size()` calls. When `completedTtlMs` is set, it also removes expired entries during
normal operations. Use a durable store in production. Its completed-entry TTL must cover
Clockify's retry window.

## Smallest correct path

Use the descriptor to select the expected event and stored token path:

```typescript
addon.registerVerifiedWebhook(
  webhook,
  { installationStore, baseUrl: manifest.baseUrl },
  async (request, claims) => {
    const result = await runClockifyIdempotentWebhook(
      leases,
      {
        key: eventKey(claims, webhook.event, request.body),
        leaseMs: 30_000,
        distinguishInProgress: true,
      },
      async () => {
        await enqueueDurably(request.body);
        return { status: 204 };
      },
    );
    if (result.status === "duplicate") {
      return { status: result.duplicateReason === "completed" ? 204 : 503 };
    }
    return result.value;
  },
);
```

Here `eventKey` and `enqueueDurably` belong to the application. The runner generates a unique
owner for each attempt when `owner` is omitted. `InMemoryClockifyIdempotencyLeaseStore.claimState()`
returns `acquired`, `in_progress`, or `completed`. Implement the same atomic operation in the
durable store and enable `distinguishInProgress` to receive the duplicate reason. The example
acknowledges a completed duplicate and asks for retry while another attempt might still fail.
A boolean-only store yields no duplicate reason, so the example also retries that case.

## Failure behavior

- Missing, duplicate, invalid, wrong-event, contextless, or stored-token-mismatched requests return
  `401 Unauthorized` before business logic runs.
- Returning `undefined` or a blank value from `getExpectedWebhookAuthToken` also returns `401`; this
  missing expected credential is not a scaffold `503`.
- If the token lookup throws, the router contains the failure as `500`; returning no token and a
  storage outage are operationally different cases and should be monitored differently.
- An oversized Node/Fetch body returns `413 Payload Too Large` before verification. Express uses the
  host's configured limit.
- A failed lease claim returns `duplicate` without invoking work. Your application chooses the
  response policy for that state.
- Successful work completes the lease. A throw, 429, or 5xx releases it so a later delivery may
  reclaim the key. If ownership is lost before completion, the helper throws rather than claiming
  success.

## Prove it

Run the request, adapter, and lease regressions:

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/request-verification.test.ts tests/webhook-idempotency.test.ts tests/adapters.test.ts tests/adapters-node-server.test.ts
```

In an integration test, deliver the same event key concurrently, confirm only one callback owns the
lease, then prove that a thrown callback, 429, and 5xx results can be reclaimed while a completed result
cannot. Repeat against the production store implementation, not only the in-memory test store.

## Reference

- [Secure server recipe](../../addon-sdk/docs/secure-server-recipe.md)
- [Webhook request verification](../../addon-sdk/src/clockify/clockify-request-handlers.ts)
- [Webhook verification primitives](../../addon-sdk/src/clockify/clockify-request-verifiers.ts)
- [Idempotency lease contract](../../addon-sdk/src/clockify/clockify-webhook-idempotency.ts)
- [Request body limits](../../addon-sdk/docs/routing.md#request-body-limits)
