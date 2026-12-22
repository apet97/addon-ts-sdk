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
refuses such a spec with `E_WEBHOOK_MODE`. The modes have separate keys even if the application supplies the same string.
A reconciliation pass uses the original event to identify the entity. Read its current state on
each pass. Overlapping deliveries return 202 and request another pass. An earlier exception goes
to `onError`. A successful later pass can complete the request. If a third pass also overlaps,
the SDK releases the key and returns 503 so the sender can retry. SQL acquisitions that expire
while waiting for the database fail before the handler runs.

## Which events to receive

One kind of change can arrive with more than one event. The recorded deliveries and the emulator of
`clockify-ts-sdk` show which request sends which event:

| Change of a time entry                   | Event                                                                  |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| A finished entry is added                | `NEW_TIME_ENTRY`                                                       |
| A timer starts                           | `NEW_TIMER_STARTED`                                                    |
| A timer stops                            | `TIMER_STOPPED`, and neither `NEW_TIME_ENTRY` nor `TIME_ENTRY_UPDATED` |
| An entry is edited, or set running again | `TIME_ENTRY_UPDATED`                                                   |
| An entry is split                        | `TIME_ENTRY_SPLIT`, which names the first part                         |
| An entry is deleted, then restored       | `TIME_ENTRY_DELETED`, then `TIME_ENTRY_RESTORED`                       |

The events for a split and a restore come from the emulator. No live delivery of them is recorded.

`create-clockify-addon` refuses a spec that receives one of these events and misses another that
completes it (`E_WEBHOOK_EVENTS`). An add-on with tables of its own needs every event that changes,
removes or restores a record that it follows. To leave an event out on purpose, write the reason in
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
