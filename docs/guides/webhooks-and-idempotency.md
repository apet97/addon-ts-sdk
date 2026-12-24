# Webhooks and Idempotency

Verify each delivery for its installation, then do its work once. A valid signature does not stop a
repeat, and an idempotency key does not authenticate the sender. Clockify sends a delivery again after
a timeout or a server failure, so assume at-least-once delivery.

## What Clockify sends

A `POST` to the registered path with `clockify-signature`, `clockify-webhook-event-type` and the body
of the event. The signature must match the webhook token stored for the installation and the route.
The signed claims must have a nonblank `workspaceId` and `addonId`.

## What the SDK does

### With `defineAddon`

The SDK verifies each delivery and runs your handler. A webhook has one of two modes:

- `reconcile` (the default), for changes to a record.
- `once` drops a delivery whose body it handled before. Use it only for work that must not run twice,
  for an event that occurs once for each record, such as `NEW_PROJECT`. An entry that goes from 1 h to
  2 h and back to 1 h sends the first body again. So does an entry that is deleted, restored and
  deleted: `once` drops that last change. `create-clockify-addon` refuses such a spec with
  `E_WEBHOOK_MODE`.

Deliveries about one record of one installation run one after another, in both modes, across every
event, webhook and process. The record is the one that the event names: every event of a time entry
names the entry, and so do those of an approval, an expense, an assignment and a time-off request. A
changed rate names a person and a project, and the two together are the record. A `key` on a
`reconcile` webhook replaces the record.

A delivery that finds its record busy is stored, and Clockify gets 202. The delivery that has the turn
then runs the handler of each stored one:

- Each event has its own handler. Of several deliveries of one event, `reconcile` runs only the last to
  arrive, with its payload. That can be an old one that Clockify sent again, because nothing orders
  deliveries. `once` runs each distinct one.
- A stored delivery stays until its handler accepts it. While it fails, the running delivery answers 503,
  Clockify sends it again, and the stored one runs with it. So for up to 24 hours, a limit of the kit,
  each delivery about that record gets 503, and its own handler runs again with each attempt. Then the stored one is dropped,
  and `failedWebhooks` still lists it.
- `onError` hears each failure of a stored delivery. `failedWebhooks` lists it, also after a 4xx answer.
  It does not list the running delivery when its own handler accepted it.
- After three passes that all found new deliveries, the running delivery answers 503.
- A repeat of the running delivery gets 503 and is not stored. So when the process with the turn stops
  or answers too late, Clockify sends the delivery again, and that one runs the stored ones too. In the
  recordings, Clockify tried again after 18 to 61 seconds, then 11 and 31 minutes later. Its
  [help page](https://clockify.me/help/administration/api-webhook-settings) names a fourth and last repeat, 72 hours
  after the third. Nobody has measured that one.
- The turn of a delivery ends after 15 seconds when its process stops, so the second attempt finds it free.
  A handler that runs longer than that, twice its time, can lose its turn, and a repeat can run beside it.
  `webhookLeaseMs` of `instantiate` sets another length.
- While `replayWebhooks` has the turn, a new delivery gets 503, because Clockify does not send a
  replayed one again.

A SQL acquisition that expires while it waits for the database fails before the handler runs.
`failedWebhooks` lists each delivery whose handler threw or answered 5xx, once, with the number of
attempts and the time of the first failure. It leaves the list when a handler answers 2xx, or when a newer delivery of
its event replaces it before it runs. A 4xx answer to a later attempt or to `replayWebhooks` keeps it. After 30 days
the add-on deletes it with its content, at its next start or when another webhook fails
([run failed webhooks again](deployment-and-operations.md#run-failed-webhooks-again)). `ctx.receivedAt`
is the time of that first failure, or else the time of arrival.

A payload can be old. Read the current record in the handler, also for `TIME_ENTRY_DELETED` and
`EXPENSE_DELETED`: a person can restore a record before an old deletion arrives.
`deliveredEntry(ctx.clockify, ctx)` reads the time entry of a delivery, `currentRecord(ctx, read)` any
other record. The entry has `tagIds`, `taskId`, `projectId` and `userId`, and no `tags`, `task`, `project`
and `user`. Both give `undefined` when the record is gone:

- Clockify answers "not found" with HTTP 404, or with the recorded 400 "Time entry doesn't belong to
  Workspace". It can do so for a short time for a new record, so both read again for up to 3.75 seconds.
  For a deletion they read once.
- A delivery that reports a new record then fails, so that Clockify sends it again. When an attempt 15
  seconds later or more does not find the record, somebody deleted it.
- Another refusal, such as 401 or 403, says nothing about the record. The delivery fails, and Clockify
  sends it again.

In a job that has a stored ID, `recordOrGone(read)` reads once and gives `undefined` when the record is
gone. To compare which state is newer, call `ctx.now()` before the read.

### With your own builder add-on

`withClockifyVerifiedWebhookRequest()` needs the expected event type and exactly one token source:
`expectedWebhookAuthToken` or `getExpectedWebhookAuthToken`. A wrong setup throws when you call the
function. With a lookup, the wrapper verifies the signature, the event and the claims, calls the lookup
with `workspaceId`, `addonId` and `eventType`, compares the token and then calls your handler. `onError`
also reports a lookup that finds no token. The answer is then 401.

The Node and Fetch adapters read the body before verification, at most 1 MiB by default. A larger body
gets 413. With Express, the host parses the body and limits it.

`normalizeClockifyWebhookPath()` turns an absolute URL into its path, removes repeated and trailing
slashes and adds the leading one. With `{ baseUrl }` that ends in `/apps/time`, it turns
`/apps/time/webhooks/expense` into `/webhooks/expense`; it matches whole segments. Use it when you store
the paths of `INSTALLED` and when you look them up. `createClockifyInstallationWebhookTokenLookup(store,
path, { baseUrl })` does this for the wrapper, so `//webhooks/time-entry` matches `/webhooks/time-entry`.

`runClockifyIdempotentWebhook()` claims a lease for one owner. When the key is busy or complete, it
returns `duplicate` and runs nothing. A throw, a 429 or a 5xx calls `release`, so a later delivery can
claim the key. Another result completes the key. When the lease is lost before completion, it throws.
When `work` and the release both fail, it keeps the error of `work`.

## Which events to receive

The recorded deliveries show which change of a time entry sends which events:

| Change of a time entry                      | Events                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A finished entry is added                   | `NEW_TIME_ENTRY`                                                                                             |
| A timer starts                              | `NEW_TIMER_STARTED`                                                                                          |
| A timer stops                               | `TIMER_STOPPED`, and neither `NEW_TIME_ENTRY` nor `TIME_ENTRY_UPDATED`                                       |
| An entry is edited, or set running again    | `TIME_ENTRY_UPDATED`                                                                                         |
| A finished entry is split                   | `TIME_ENTRY_UPDATED` and `TIME_ENTRY_SPLIT` for the first part, `NEW_TIME_ENTRY` for the second              |
| A running timer is split                    | The same three events. `TIMER_STOPPED` does not come, and the second part still runs                         |
| An entry is deleted, and a person undoes it | `TIME_ENTRY_DELETED`, then `TIME_ENTRY_RESTORED` and `NEW_TIME_ENTRY`, both with the ID of the deleted entry |

So `NEW_TIME_ENTRY`, `TIMER_STOPPED`, `TIME_ENTRY_UPDATED` and `TIME_ENTRY_DELETED` give each change in
the table, except the start of a timer. `NEW_TIME_ENTRY` can name an entry that the add-on knows, or
one that still runs: read the entry, and do not count events. An expense that comes back sends only
`EXPENSE_RESTORED`.

`create-clockify-addon` refuses a spec that receives one of these events and misses another that
completes it (`E_WEBHOOK_EVENTS`). An add-on with its own tables needs every event that changes,
removes or restores a record that it follows. A request that waits for a decision is such a record,
also when the add-on asks only for new requests: only `TIME_OFF_REQUEST_WITHDRAWN` tells that a person
took a time-off request back, and only `APPROVAL_REQUEST_STATUS_UPDATED` tells that a timesheet was
approved, rejected or withdrawn. To leave out an event on purpose, give the reason in the `without`
field of the webhook. The proposal shows it.

## What your own builder add-on must do

- Store each webhook token on the server, by installation, event type and path. The lookup gets no path,
  so bind it in the lookup.
- Make the key from the verified installation, the event type and an identifier of the change. The ID
  of a record names the record, not one change of it. Do not use a random value, a processing time or a
  credential.
- Give each attempt its own nonblank owner and a bounded lease time.
- In production, use a durable lease store. `claim`, `complete` and `release` must be atomic and depend
  on the current owner. Keep the business write idempotent or in a transaction: the lease is no
  substitute.
- Keep completed keys longer than Clockify retries: at least 73 hours. `InMemoryClockifyIdempotencyLeaseStore` keeps all
  of them by default; bound them with `completedTtlMs` or `maxCompletedEntries`.

## Smallest correct path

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

`eventKey` and `enqueueDurably` are your code. Without `owner`, the runner makes one for each attempt.
`claimState()` of the store returns `acquired`, `in_progress` or `completed`; with
`distinguishInProgress`, the result has this reason. The example accepts a completed duplicate and asks
for a repeat while another attempt can still fail, also when the store gives no reason.

## Failure behavior

- A missing, duplicate or invalid credential, a wrong event, a missing context or another token gives
  `401` before your code runs. So does a lookup that returns no token.
- A lookup that throws gives `500`. Monitor it apart from the 401: it is a storage failure.
- A body above the limit of the Node or Fetch adapter gives `413` before verification.

## Prove it

In an integration test against your production store, deliver one key at the same time. Check that one
callback owns the lease, that a throw, a 429 and a 5xx can be claimed again, and that a completed
result cannot. The SDK tests of this contract:

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/request-verification.test.ts tests/webhook-idempotency.test.ts tests/adapters.test.ts tests/adapters-node-server.test.ts
```

## Reference

- [Secure server recipe](../../addon-sdk/docs/secure-server-recipe.md)
- [Webhook request verification](../../addon-sdk/src/clockify/clockify-request-handlers.ts)
- [Webhook verification primitives](../../addon-sdk/src/clockify/clockify-request-verifiers.ts)
- [Idempotency lease contract](../../addon-sdk/src/clockify/clockify-webhook-idempotency.ts)
- [Request body limits](../../addon-sdk/docs/routing.md#request-body-limits)
