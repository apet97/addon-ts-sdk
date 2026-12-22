# Decisions

Each section records a constraint whose cause is outside this repository. Remove the section when the cause goes away.

## workerd tests are a separate Vitest project

- **Decision:** Tests that start workerd live in `addon-sdk/tests/*.workerd.test.ts`, the Vitest project `workerd`. The Node 22.13 CI job runs `npm run test:minimum`, which leaves this project out. A creator test that runs the tests of a Worker project skips on a Node that is too old, and its reason names the version from the `package.json` of `miniflare`. The Node 24 jobs run every project and all of these tests.
- **Cause:** `miniflare` 5 and its `undici` 8 need Node 22.19 or later. `undici` calls `zlib.createZstdDecompress` when it loads, and Node 22.13 does not have it. The tests of a Worker project run in `miniflare`, so they need Node 22.19 too. A generated project asks for a newer Node anyway.
- **Revisit when:** the SDK needs Node 22.19 or later, or `miniflare` supports Node 22.13.

## A short job lease is at least 1 s

- **Decision:** A job test that needs a short lease, such as `examples/e2e/tests/lag.test.ts`, uses at least 1 s. The lease clock starts before admission commits. The lease must outlast the admission transaction, the renewal interval, an event-loop stall and the three queries of one renewal.
- **Cause:** On a loaded machine a 100 ms lease lapsed: admission took up to 820 ms, and an 80 ms event-loop stall delayed a renewal by 60 ms. The next start repaired the live run as crashed. With every core busy, even a 1 s lease lapses.
- **Revisit when:** the job tests drive the job clock instead of wall time.

## Handlers return `HandlerResponse`

- **Decision:** Component, settings page, link page, lifecycle and webhook handlers return `HandlerResponse`: `string | Html | HttpResult | JsonResult | Response | void`. The creator generates it for `ComponentHandler`, `LinkHandler`, `LifecycleHandler` and `WebhookHandler`, and `defineComponent` returns an `HttpResult`. At run time, an untagged object with only `status`, `headers` and `body` is still sent as that response. A field that does not fit throws a `TypeError` that names it.
- **Cause:** TypeScript has no exact object types and does not check excess properties in what a contextually typed handler returns. A result type that allowed an untagged response object would also accept `{ status: 200, foo: 1 }`, which the runtime sends as JSON. JavaScript handlers have no type check.
- **Revisit when:** TypeScript checks excess properties in such a return value or adds exact object types.
