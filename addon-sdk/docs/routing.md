# Routing and Middleware

## Path constraints

The path rules match the Java SDK:

1. A registered path starts with `/`.
2. A registered path does not end with `/`.
3. An invalid path throws a `ValidationException`.
4. A duplicate path and method throws an `IllegalArgumentException`.

```typescript
addon.registerHandler("/valid", "GET", () => ({ status: 200 })); // Valid

addon.registerHandler("/invalid/", "GET", () => ({ status: 200 })); // Throws ValidationException
addon.registerHandler("invalid", "GET", () => ({ status: 200 })); // Throws ValidationException
```

## Route matching

The router trims one trailing slash from the request path, then matches `method` and `path` exactly. A registered path can name segments, such as `/api/sweeps/:jobId`. Each `:name` matches one non-empty segment, and the handler reads the decoded values from `request.params`. An exact path wins over a path with named segments.

| Request path                | Handler at                | Match |
| --------------------------- | ------------------------- | ----- |
| `/manifest/`, `/component/` | `/manifest`, `/component` | Yes   |
| `/hooks/abc-123`            | `/hooks`                  | No    |
| `/hooks/abc-123/`           | `/hooks`                  | No    |
| `/hooks/abc-123`            | `/hooks/:id`              | Yes   |

The router has no wildcard or prefix routes. If you need one, route or normalize the path in your host framework, then dispatch to a registered SDK path.

## 404, 405, HEAD and OPTIONS

An unknown path returns `404 Not Found`, also for `HEAD` and `OPTIONS`.

A known path requested with the wrong method returns `405 Method Not Allowed` with an `Allow` header. `Allow` holds the registered methods, `HEAD` when `GET` is registered, and always `OPTIONS`. For a known path:

- `HEAD` runs the `GET` handler and middleware once, then removes the response body.
- `OPTIONS` returns `204` with `Allow` and does not run the handler.
- Any other unregistered method returns `405` with the same `Allow` value.

## Middlewares

Middlewares run in the order of `.use()` registration:

```typescript
addon.use(async (request, next) => {
  console.log("Logger 1 - Start");
  const response = await next(request);
  console.log("Logger 1 - End");
  return response;
});
```

`next()` works once. A second call throws before the handler runs again, and the router returns its handled 500 response.

## Request body limits

The Node `http` and Fetch adapters own the body. They check a declared `Content-Length` on every method before routing.

| Case                                                                                 | Result                                                      |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Body larger than `DEFAULT_MAX_BODY_BYTES` (`1_048_576`, 1 MiB), declared or streamed | `413 Payload Too Large`                                     |
| Malformed, negative, ambiguous or unsafe declared length                             | `400 Bad Request`. The router and `onError` are not called. |
| `maxBodyBytes` that is not a positive integer                                        | The configuration throws                                    |

A request with a body exposes the parsed `body` and the bounded `rawBody`. The Fetch adapter does not read a stream for `GET` or `HEAD`, but still checks the declared length.

```typescript
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";

const server = createNodeHttpAddonServer(addon, { maxBodyBytes: 2_097_152 });
```

For Express, the body parsers of the host application fill `req.body` and `req.rawBody`:

```typescript
import type { IncomingMessage } from "node:http";

/** The sender of an incoming call signs these bytes. */
const keepBytes = (req: IncomingMessage & { rawBody?: Buffer }, _res: unknown, bytes: Buffer) => {
  req.rawBody = bytes;
};

app.use(express.json({ limit: "1mb", verify: keepBytes }));
// A Slack command and many forms are not JSON. The add-on reads their text.
app.use(express.text({ limit: "1mb", verify: keepBytes, type: () => true }));
app.use(createExpressAddonHandler(addon, { onError }));
```

The optional `onError` of `createExpressAddonHandler` receives errors from outside the handler chain, such as a failed response write. The `ClockifyAddon` `onError` sees only errors from inside `addon.handle()`. For a malformed request target, the Express adapter returns `400` and does not call `onError`. Before it passes another error to `next(error)`, it sets `strict-transport-security` on `res` for an add-on made with `defineAddon` whose public origin uses HTTPS. A `ClockifyAddon` never sends this header, so its host must add `strict-transport-security: max-age=31536000` to every response.

Import the adapters from `/adapters/node`, `/adapters/express` and `/adapters/fetch`. The legacy `/adapters` aggregate is Node-oriented. The package root is runtime-neutral.

## Handled errors

The router and the Express, Fetch and Node `http` adapters are quiet by default. To log or count errors, pass `onError(error, context)`:

```typescript
import { AddonErrorReporter, ClockifyAddon } from "@apet97/clockify-addon-sdk";
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";

const addonErrorReporter: AddonErrorReporter = (error, context) => {
  appLogger.error({ error, source: context.source }, "Clockify addon request failed");
};

const addon = new ClockifyAddon(manifest, undefined, {
  onError: addonErrorReporter,
});

const server = createNodeHttpAddonServer(addon, { onError: addonErrorReporter });
```

| `context.source`                                                  | Reports                                                                                                              |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `router`, `express-adapter`, `fetch-adapter`, `node-http-adapter` | An error of that part                                                                                                |
| `job`                                                             | The error a defined job threw. The job receipt stores `The job failed.` instead.                                     |
| `storage`                                                         | Stored credentials that the token codec cannot read. For a changed key, it names `createRotatingClockifyTokenCodec`. |
| `health`                                                          | The error of a health check, while the endpoint answered 503                                                         |

A defined add-on without `onError` writes each failure to stderr as one redacted line with `logAddonError`.

When the router supplies a normalized request, the SDK redacts known credential headers, the component query token, and lifecycle or webhook tokens in the parsed body. It replaces unstructured string and binary bodies and omits `rawBody`, because they can contain the same credentials. `onError` never gets the native request object, which can contain unredacted headers, URLs or bodies.
