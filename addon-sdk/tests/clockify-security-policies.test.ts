import { ClockifyApiError, ClockifyApiTimeoutError } from "@apet97/clockify115-sdk";
import { NotFoundError } from "@apet97/clockify115-sdk/errors";
import { describe, expect, it, vi } from "vitest";
import { handleFetchRequest } from "../src/adapters/fetch";
import { Addon } from "../src/shared/addon";
import {
  buildClockifySecurityHeaders,
  createClockifyComponentHtmlResponse,
  type ClockifySecurityHeaderOptions,
} from "../src/clockify/clockify-security";
import {
  createClockifyRequestIdMiddleware,
  formatAddonError,
  redactClockifyError,
} from "../src/clockify/clockify-observability";
import { HttpError } from "../src/define";
import type { AddonRequest } from "../src/shared/request";

function csp(options: ClockifySecurityHeaderOptions) {
  return buildClockifySecurityHeaders(options)["content-security-policy"];
}

describe("named connect-src policies", () => {
  it("requires an explicit frame ancestor even when connections are restricted", () => {
    expect(() => csp({ frameAncestors: [], socketPolicy: "none" })).toThrow(/frame ancestor/);
  });

  it("sets one exact WebSocket origin even when the service hosts coincide", () => {
    const response = createClockifyComponentHtmlResponse("ok", {
      parentOrigin: "https://developer.clockify.me",
      socketPolicy: ["wss://reports.invalid", "wss://reports.invalid"],
      connectPolicy: ["https://developer.clockify.me", "https://developer.clockify.me"],
      contentSecurityPolicy: { "script-src": ["'self'"] },
    });
    expect(response.headers?.["content-security-policy"]).toBe(
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors https://developer.clockify.me; script-src 'self'; connect-src 'self' wss://reports.invalid https://developer.clockify.me",
    );
  });

  it("preserves old policies and emits only self for an empty named policy", () => {
    expect(csp({})).not.toContain("connect-src");
    expect(csp({ contentSecurityPolicy: { "connect-src": ["'none'"] } })).toContain(
      "connect-src 'none'",
    );
    expect(csp({ socketPolicy: "none" })).toMatch(/connect-src 'self'$/);
    expect(csp({ connectPolicy: [] })).toMatch(/connect-src 'self'$/);
    expect(
      csp({
        socketPolicy: ["ws://127.0.0.1:8787", "ws://localhost"],
        connectPolicy: ["http://localhost:3000", "http://127.0.0.1"],
      }),
    ).toContain(
      "connect-src 'self' ws://127.0.0.1:8787 ws://localhost http://localhost:3000 http://127.0.0.1",
    );
  });

  it.each([{ socketPolicy: "none" as const }, { socketPolicy: [] }, { connectPolicy: [] }])(
    "does not allow a custom directive alongside %j",
    (options) => {
      expect(() => csp({ ...options, contentSecurityPolicy: { "connect-src": ["*"] } })).toThrow(
        /connect-src/,
      );
    },
  );

  it.each([
    "*",
    "wss:",
    "ws:",
    "'self'",
    "ws://example.org",
    "ws://127.1",
    "ws://localhost.example.org",
    "wss://*.example.org",
    "wss://u:p@host",
    "wss://host/",
    "wss://host/path",
    "wss://host?",
    "wss://host?query",
    "wss://host#",
    "wss://host#part",
    "wss://host;script-src",
    "wss://host\n",
  ])("rejects an unsafe origin %j for both policies", (origin) => {
    expect(() => csp({ socketPolicy: [origin] })).toThrow();
    expect(() => csp({ connectPolicy: [origin.replace(/^ws/, "http")] })).toThrow();
  });

  it("checks the scheme and the policy container at runtime", () => {
    expect(() => csp({ socketPolicy: ["https://a.test"] })).toThrow();
    expect(() => csp({ connectPolicy: ["wss://a.test"] })).toThrow();
    expect(() => csp({ socketPolicy: "wss://a.test" as never })).toThrow();
    expect(() => csp({ connectPolicy: null as never })).toThrow();
  });
});

describe("request IDs", () => {
  it("propagates the same server ID through the Fetch adapter, router, and handler", async () => {
    class TestAddon extends Addon<null> {}
    const addon = new TestAddon(null);
    addon.use(createClockifyRequestIdMiddleware());
    addon.registerHandler("/id", "GET", ({ headers }) => ({ body: { id: headers["request-id"] } }));
    const request = new Request("https://example.test/id", {
      headers: { "Request-Id": "untrusted" },
    });
    const response = await handleFetchRequest(addon, request);
    const id = response.headers.get("Request-Id");
    expect(id).toMatch(/^[\da-f-]{36}$/);
    expect(await response.json()).toEqual({ id });
    expect(request.headers.get("Request-Id")).toBe("untrusted");
  });

  it.each([false, true])(
    "carries one ID through early Fetch and router returns with trustIncoming=%s",
    async (trustIncoming) => {
      const addon = new (class extends Addon<null> {})(null);
      const application = vi.fn();
      addon.use((request, next) => {
        application(request.headers["request-id"]);
        return next(request);
      });
      addon.use(createClockifyRequestIdMiddleware({ trustIncoming }));
      addon.registerHandler("/fail", "GET", () => {
        throw Error("handler");
      });
      addon.registerHandler("/encoding", "GET", () => ({
        headers: { "request-id": "forged" },
        body: new Map(),
      }));
      const generated = new Set<string>();
      for (const [method, path, status, body, extra] of [
        ["GET", "/missing", 404],
        ["POST", "/manifest", 405],
        ["OPTIONS", "/manifest", 204],
        ["HEAD", "/missing", 404],
        ["GET", "/fail", 500],
        ["GET", "/encoding", 500],
        ["POST", "/manifest", 413, "12345"],
        ["POST", "/manifest", 413, undefined, { "content-length": "5" }],
        ["HEAD", "/manifest", 400, undefined, { "content-length": "-1" }],
      ] as const) {
        application.mockClear();
        const response = await handleFetchRequest(
          addon,
          new Request("https://example.test" + path, {
            method,
            body,
            headers: { "Request-Id": "trace", ...extra },
          }),
          { maxBodyBytes: 4 },
        );
        const id = response.headers.get("request-id")!;
        expect(response.status).toBe(status);
        if (trustIncoming) expect(id).toBe("trace");
        else {
          expect(id).toMatch(/^[a-f0-9-]{36}$/);
          expect(generated.has(id)).toBe(false);
          generated.add(id);
        }
        if (method === "HEAD") expect(await response.text()).toBe("");
        if (status === 500) expect(application).toHaveBeenCalledExactlyOnceWith(id);
        else expect(application).not.toHaveBeenCalled();
      }
    },
  );

  const run = async (headers: AddonRequest["headers"], trustIncoming?: boolean) => {
    const request = Object.freeze({ method: "GET", path: "/", headers: Object.freeze(headers) });
    const response = Object.freeze({
      status: 201,
      headers: Object.freeze({ "REQUEST-id": "other", "set-cookie": ["a", "b"] }),
    });
    const next = vi.fn(async (_request: AddonRequest) => response);
    const middleware = createClockifyRequestIdMiddleware(
      trustIncoming === undefined ? undefined : { trustIncoming },
    );
    const result = await middleware(request, next);
    const id = result.headers?.["Request-Id"];
    expect(result).toEqual({
      status: 201,
      headers: { "Request-Id": id, "set-cookie": ["a", "b"] },
    });
    expect(next).toHaveBeenCalledExactlyOnceWith({
      ...request,
      headers: { "request-id": id, other: "ok" },
    });
    return id;
  };

  it("replaces caller IDs with fresh UUIDs unless trusted", async () => {
    const headers = { "Request-Id": "incoming", other: "ok" };
    const id = await run(headers);
    expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(await run(headers)).not.toBe(id);
    expect(await run({ other: "ok" }, true)).toMatch(/^[\da-f-]{36}$/);
    for (const value of ["a", "Az0-_.", "z".repeat(128)]) {
      expect(await run({ "ReQuEsT-Id": value, other: "ok" }, true)).toBe(value);
    }
  });

  it("replaces malformed or ambiguous IDs even from trusted callers", async () => {
    for (const value of ["", " a", "a,b", "x\r\nHeader: x", "ü", "a".repeat(129), ["a", "b"]]) {
      expect(await run({ "request-id": value, other: "ok" }, true)).toMatch(/^[\da-f-]{36}$/);
    }
    expect(await run({ "request-id": "a", "Request-ID": "b", other: "ok" }, true)).toMatch(
      /^[\da-f-]{36}$/,
    );
  });
});

describe("Clockify error redaction", () => {
  it("discards messages below a named provider even without response fields", () => {
    const error = Object.assign(new Error("private", { cause: new SyntaxError("private") }), {
      name: "ClockifyApiError",
    });
    const copy = redactClockifyError(error);
    expect(copy.message).not.toContain("private");
    expect(copy.cause?.message).not.toContain("private");
  });

  it("names the Clockify route without values and marks a request the emulator has no answer for", () => {
    const id = "0123456789abcdef01234567";
    const upstream = Object.assign(new Error("private answer"), {
      statusCode: 501,
      body: { message: "private body" },
      rawResponse: {
        url: `https://api.clockify.me/api/v1/workspaces/${id}/users?status=private&page=1`,
        headers: new Headers({ "x-clockify-emulator": "unknown" }),
      },
    });
    const copy = redactClockifyError(upstream);
    expect(copy.message).toBe(
      "Clockify request failed (HTTP 501): /api/v1/workspaces/{}/users?status&page. The Clockify emulator has no recorded answer for this request: try other parameters or another operation.",
    );
    expect(JSON.stringify(copy) + copy.message).not.toContain("private");
    expect(copy.message).not.toContain(id);
  });

  it.each([
    [{ message: '"Addon with id 64a does not have permission TAG_READ."' }, " TAG_READ."],
    ["Addon with id 64a does not have permission TIME_ENTRY_WRITE.", " TIME_ENTRY_WRITE."],
    [{ message: "private does not have permission PRIVATE_NAME." }, ""],
    [{ message: "You don't have permission to see private" }, ""],
  ])("names only the scope of the answer %j", (body, scope) => {
    const upstream = Object.assign(new Error("private answer"), {
      name: "ClockifyApiError",
      statusCode: 401,
      body,
    });
    expect(redactClockifyError(upstream).message).toBe(
      `Clockify request failed (HTTP 401).${scope && ` The add-on lacks the scope${scope}`}`,
    );
  });

  it.each([
    ["the kit's HttpError", new HttpError(502, "The bank did not take the invoice.")],
    [
      "the kit's HttpError with a secret",
      new HttpError(502, "The bank refused token value."),
      "[redacted]",
    ],
    [
      "another service",
      Object.assign(new Error("private answer"), {
        statusCode: 503,
        body: "private",
        rawResponse: { url: "https://api.bank.test/v1/private?x=1" },
        cause: new Error("private"),
      }),
      "A request failed (HTTP 503). Caused by: A request failed.",
    ],
    ["a Clockify answer", new NotFoundError({}), "Clockify request failed (HTTP 404)."],
    [
      "a timeout of the Clockify SDK",
      Object.assign(new ClockifyApiTimeoutError("private"), {
        request: { method: "GET", path: "/workspaces/{workspaceId}/tags" },
      }),
      "Clockify request timed out: GET /workspaces/{workspaceId}/tags.",
    ],
    [
      "a timeout of an older SDK",
      new ClockifyApiTimeoutError("private"),
      "Clockify request timed out.",
    ],
    [
      "a lost connection whose path is no template",
      Object.assign(new ClockifyApiError({ message: "private" }), {
        request: { method: "POST", path: "/workspaces/64a687e29ae1f428e7ebe312/tags" },
      }),
      "Clockify request failed.",
    ],
    [
      "a service that failed after Clockify did",
      Object.assign(new Error("private"), { status: 500, cause: new NotFoundError({}) }),
      "A request failed (HTTP 500). Caused by: Clockify request failed (HTTP 404).",
    ],
  ])("names Clockify only for its own failures: %s", (_, error, line = error.message) => {
    expect(formatAddonError(error, { source: "job" })).toBe(`[clockify-addon] job: ${line}`);
  });

  it("names each error of a list, also when the list has no message", () => {
    const refused = ["connect ECONNREFUSED ::1:1", "connect ECONNREFUSED 127.0.0.1:1"];
    // As Node makes it for a host name with two addresses: the empty message is no field of the error.
    const connection = new AggregateError(refused.map((text) => new Error(text)));
    const line = `Several errors [${refused.join("; ")}]`;
    expect(formatAddonError(connection, { source: "storage" })).toBe(
      `[clockify-addon] storage: ${line}`,
    );
    const writes = new AggregateError(
      [new Error("one", { cause: connection }), new NotFoundError({})],
      "Two writes failed.",
    );
    expect(formatAddonError(writes, { source: "job" })).toBe(
      `[clockify-addon] job: Two writes failed. [one Caused by: ${line}; Clockify request failed (HTTP 404).]`,
    );
  });

  it("preserves the local chain and removes provider text, contents, query and original stack", () => {
    const upstream = Object.assign(
      new Error("private answer", { cause: new Error("private transport detail") }),
      {
        statusCode: 401,
        body: "private body",
        rawResponse: "private response",
        token: "private token",
        headers: { Authorization: "private value" },
        request: {
          method: "GET",
          path: "/report?customer=private",
          headers: { foo: "private" },
          body: "private",
        },
      },
    );
    const original = new AggregateError([upstream, new Error("local failure")], "load failed", {
      cause: new TypeError("bad argument"),
    });
    const copy = redactClockifyError(original);
    expect(copy).toBeInstanceOf(AggregateError);
    expect(copy.message).toBe("load failed");
    expect(copy.cause?.message).toBe("bad argument");
    const provider = copy.errors?.[0];
    expect(provider).not.toBe(upstream);
    expect(provider?.message).toContain("401");
    expect(provider?.cause?.message).not.toContain("private");
    expect(provider?.request).toEqual({ method: "GET", path: "/report" });
    expect(copy.errors?.[1].message).toBe("local failure");
    for (const key of ["rawResponse", "body", "headers", "stack", "token"])
      expect(provider).not.toHaveProperty(key);
    expect(JSON.stringify(copy)).not.toContain("private");
    expect(upstream.body).toBe("private body");
  });

  it.each([
    "X-Addon-Token: value",
    "Clockify-Signature: value",
    "Authorization: Bearer value",
    "auth=value",
    "sig=value",
    "x\u001bvalue",
    "eyJhbGciOi.value.xyz",
    "/api?key=value",
    "Cookie: value",
    "https://user:value@a.test",
    "a\nvalue",
    "POST https://hooks.chat.test/services/T0001/B0001/value failed.",
    "Calendar https://calendar.test/ical/value/basic.ics?download=1: no answer",
    '{"access_token":"value"}',
    "client_secret value",
    "access_token=value_one",
    "password=value_one",
    "The token is value_one.",
    "invalid_token value",
    `refused ${"value_".repeat(7)}token`,
  ])("does not include credentials in %s", (message) => {
    expect(redactClockifyError(new Error(message)).message).not.toContain("value");
  });

  it.each([
    "Slack refused the add-on: token_revoked",
    "The chat refused the message (invalid_auth).",
    '{"ok":false,"error":"token_expired"}',
    "The calendar answered API_KEY_INVALID.",
  ])("keeps the code of a service in %s", (message) => {
    expect(redactClockifyError(new Error(message)).message).toBe(message);
  });

  it("keeps the host of an address, whose path can be a secret", () => {
    const error = new Error(
      'POST "https://hooks.chat.test/services/T0001/B0001/value" answered 404.',
    );
    expect(redactClockifyError(error).message).toBe(
      'POST "https://hooks.chat.test/…" answered 404.',
    );
  });

  it("names the route of a failed request with a query also in the line of a copy", () => {
    const upstream = Object.assign(new Error("private answer"), {
      statusCode: 403,
      rawResponse: { url: "https://api.clockify.me/api/v1/user?memberships=private" },
    });
    const copy = redactClockifyError(upstream);
    const failed = "Clockify request failed (HTTP 403): /api/v1/user?memberships.";
    expect(formatAddonError(copy, { source: "job" })).toBe(`[clockify-addon] job: ${failed}`);
    expect(formatAddonError(new Error("No report.", { cause: copy }), { source: "job" })).toBe(
      `[clockify-addon] job: No report. Caused by: ${failed}`,
    );
  });

  it("formats a raw error redacted, and keeps the words headers and body", () => {
    const secret = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGRvbiJ9.c2lnbmF0dXJl";
    const error = new Error("invalid headers or body", { cause: new Error(`with ${secret}`) });
    expect(formatAddonError(error, { source: "router" })).toBe(
      "[clockify-addon] router: invalid headers or body Caused by: [redacted]",
    );
  });

  it("visits only data properties, including symbol error lists, with a bounded budget", () => {
    const getter = vi.fn(() => {
      throw Error("private");
    });
    const root = Object.defineProperties(new Error("root"), {
      cause: { get: getter },
      stack: { get: getter },
      [Symbol("errors")]: { value: [new Error("child"), "private"] },
    });
    expect(redactClockifyError(root).errors?.map((child) => child.message)).toEqual([
      "child",
      "[redacted]",
    ]);
    expect(getter).not.toHaveBeenCalled();
  });

  it("bounds cycles, wide lists, deep chains and objects that cannot be inspected", () => {
    const cyclic = new Error("cycle");
    cyclic.cause = cyclic;
    expect(redactClockifyError(cyclic).cause?.message).toBe("[redacted]");
    const many = new AggregateError(Array.from({ length: 100 }, () => new Error("child")));
    expect(redactClockifyError(many).errors).toHaveLength(31);
    let deep = new Error("private");
    for (let i = 0; i < 10; i++) deep = new Error("local", { cause: deep });
    expect(JSON.stringify(redactClockifyError(deep))).not.toContain("private");
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(redactClockifyError(proxy).message).toBe("[redacted]");
    expect(redactClockifyError(null).message).toBe("[redacted]");
  });
});
