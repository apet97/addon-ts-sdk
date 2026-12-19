import { source, deferred } from "./harness.mjs";
const { ClockifyAddonClient } = source("client/index");
const make = (options) =>
  new ClockifyAddonClient({
    backendUrl: "https://example.invalid",
    token: "fixture",
    maxAttempts: 2,
    sleep: async () => {},
    ...options,
  });
const turn = () => new Promise((resolve) => setImmediate(resolve));

async function matrix(r, expire) {
  const bodies = {
    absent: () => undefined,
    null: () => null,
    string: () => "value",
    bytes: () => new Uint8Array([1]),
    buffer: () => new ArrayBuffer(1),
    params: () => new URLSearchParams("a=b"),
    stream: () => new ReadableStream(),
    blob: () => new Blob(["value"]),
    form: () => new FormData(),
  };
  for (const method of [
    "GET",
    "HEAD",
    "OPTIONS",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
  ]) {
    for (const [kind, body] of Object.entries(bodies)) {
      for (const status of [
        200,
        302,
        304,
        307,
        308,
        400,
        401,
        408,
        429,
        500,
        501,
        502,
        503,
        504,
        "error",
        "timeout",
      ]) {
        const steps = [method + " with " + kind, "transport returns " + status];
        const safe = ["GET", "HEAD", "OPTIONS"].includes(method);
        const replayable = !["stream", "form", "blob"].includes(kind);
        // AM-4: only a read repeats, after a 429 or a transient failure. A write is never sent again.
        const retry =
          replayable &&
          safe &&
          [408, 429, 500, 502, 503, 504, "error", "timeout"].includes(status);
        const redirect = status >= 300 && status < 400;
        let calls = 0,
          cancels = 0,
          manual = true,
          cleanupAtBackoff;
        const client = make({
          timeoutMs: 37,
          fetch: async (_url, init) => {
            calls++;
            manual &&= init.redirect === "manual";
            if (calls > 1) return new Response(null);
            if (status === "timeout") {
              queueMicrotask(expire);
              return new Promise(() => {});
            }
            if (status === "error") throw Error("fixture transport");
            const response = new Response(status === 304 ? null : "body", {
              status,
            });
            if (response.body) {
              const cancel = response.body.cancel.bind(response.body);
              response.body.cancel = () => {
                cancels++;
                return cancel();
              };
            }
            return response;
          },
          sleep: async () => {
            cleanupAtBackoff = cancels;
          },
        });
        const result = await client
          .request(["fixture"], { method, body: body() })
          .then(
            (response) => response.status,
            (error) =>
              redirect && /redirect/i.test(error.message)
                ? "redirect"
                : /timed out/i.test(error.message)
                  ? "timeout"
                  : (error.status ?? "error"),
          );
        r.equal("dispatch count", steps, calls, retry ? 2 : 1);
        r.equal(
          "terminal response",
          steps,
          result,
          retry ? 200 : redirect ? "redirect" : status,
        );
        r.equal("redirect mode", steps, manual, true);
        if (retry && typeof status === "number")
          r.equal("discard before backoff", steps, cleanupAtBackoff, 1);
        if (redirect && status !== 304)
          r.equal("discard redirect", steps, cancels, 1);
        r.count("transport cases");
      }
    }
  }
}

async function withTimers(work) {
  const originalSet = globalThis.setTimeout,
    originalClear = globalThis.clearTimeout;
  const callbacks = new Map();
  globalThis.setTimeout = (fn, ms) => {
    const id = {};
    callbacks.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = (id) => callbacks.delete(id);
  try {
    await work(() => {
      for (const [id, { fn, ms }] of [...callbacks])
        if (ms === 37) {
          callbacks.delete(id);
          fn();
        }
    });
  } finally {
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
}

async function bodyRead(r, operation, stop) {
  await withTimers(async (expire) => {
    const caller = new AbortController();
    let stream,
      reading = false,
      closed = false;
    const client = make({
      timeoutMs: 37,
      maxAttempts: 1,
      signal: caller.signal,
      fetch: async () => {
        const body = new ReadableStream(
          {
            start(controller) {
              stream = controller;
            },
            pull() {
              reading = true;
            },
            cancel() {
              closed = true;
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(body, {
          status: operation === "error body" ? 400 : 200,
        });
      },
    });
    let state = "pending";
    const request =
      operation === "getSettings"
        ? client.getSettings("W")
        : operation === "updateSettings"
          ? client.updateSettings("W", [])
          : operation === "exchangeUserToken"
            ? client.exchangeUserToken("U")
            : client.request(["item"]);
    const done = request.then(
      () => {
        state = "resolved";
      },
      () => {
        state = "rejected";
      },
    );
    await turn();
    if (!reading) throw Error("fixture did not enter SDK body read");
    if (stop === "abort") caller.abort();
    else expire();
    await turn();
    r.equal(
      operation + " honors " + stop,
      [
        "receive headers",
        "begin SDK read for " + operation,
        stop + " before EOF",
      ],
      { state, closed },
      { state: "rejected", closed: true },
    );
    if (!closed) {
      stream.enqueue(new TextEncoder().encode("{}"));
      stream.close();
    }
    await done;
  });
}

async function installationClient(r) {
  const record = {
    workspaceId: "W",
    addonId: "X",
    authToken: "fixture",
    backendUrl: "https://market.invalid/base",
    apiUrl: "https://api.invalid",
  };
  for (const field of ["workspaceId", "addonId", "authToken", "backendUrl"]) {
    for (const value of [undefined, " ", ""]) {
      let error;
      try {
        ClockifyAddonClient.fromInstallation({ ...record, [field]: value });
      } catch (cause) {
        error = cause.message;
      }
      r.equal(
        "fromInstallation requires " + field,
        ["construct with " + field + " = " + JSON.stringify(value)],
        error?.includes("missing " + field),
        true,
      );
    }
  }
  for (const backendUrl of [
    "http://market.invalid",
    "https://user@market.invalid",
  ]) {
    let rejected = false;
    try {
      ClockifyAddonClient.fromInstallation({ ...record, backendUrl });
    } catch {
      rejected = true;
    }
    r.equal(
      "fromInstallation validates service URL",
      [backendUrl],
      rejected,
      true,
    );
  }
  const calls = [];
  const client = ClockifyAddonClient.fromInstallation(record, {
    fetch: async (url, init) => {
      calls.push([
        String(url),
        init.method,
        init.headers.get("x-addon-token"),
        init.body,
      ]);
      return new Response(null, { status: 204 });
    },
  });
  const result = await client
    .updateSettings("W", [])
    .catch((error) => error.message);
  r.equal(
    "fromInstallation uses stored Marketplace credentials",
    ["construct from W/X", "update W settings"],
    calls,
    [
      [
        "https://market.invalid/base/addon/workspaces/W/settings",
        "PATCH",
        "fixture",
        "[]",
      ],
    ],
  );
  r.equal(
    "empty settings update succeeds",
    ["PATCH settings", "204 with no body"],
    result,
    undefined,
  );
}

async function retryAfter(r) {
  for (const [header, expected] of [
    ["2", 2000],
    ["0", 0],
    ["999", 30000],
    ["1.5", 100],
    ["-1", 100],
    ["1e2", 100],
    ["Thu, 01 Jan 1970 00:00:00 GMT", 0],
  ]) {
    const waits = [];
    const client = make({
      fetch: async () =>
        waits.length
          ? new Response(null)
          : new Response(null, {
              status: 429,
              headers: { "retry-after": header },
            }),
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await client.request(["item"]);
    r.equal("Retry-After delay", [header], waits, [expected]);
  }
  const caller = new AbortController();
  const sleeping = deferred();
  let calls = 0;
  const client = make({
    signal: caller.signal,
    fetch: async () => {
      calls++;
      return new Response(null, { status: 429 });
    },
    sleep: () => sleeping.promise,
  });
  let state = "pending";
  const done = client.request(["item"]).then(
    () => {
      state = "resolved";
    },
    (error) => {
      state = error === caller.signal.reason ? "aborted" : "other";
    },
  );
  await turn();
  caller.abort();
  await turn();
  r.equal(
    "abort interrupts pending backoff",
    ["429", "suspend backoff", "caller abort"],
    [state, calls],
    ["aborted", 1],
  );
  sleeping.resolve();
  await done;
}

export async function run(r) {
  await withTimers((expire) => matrix(r, expire));
  await installationClient(r);
  await retryAfter(r);
  let followed = 0;
  const rejecting = make({
    fetch: async () => {
      followed++;
      return new Response(null);
    },
  });
  const refused = await rejecting
    .request(["item"], { redirect: "follow" })
    .then(
      () => false,
      () => true,
    );
  r.equal(
    "explicit redirect follow rejected before dispatch",
    ["request with redirect follow"],
    [refused, followed],
    [true, 0],
  );
  for (const operation of [
    "getSettings",
    "updateSettings",
    "exchangeUserToken",
    "error body",
  ]) {
    for (const stop of ["abort", "timeout"]) await bodyRead(r, operation, stop);
  }
  await withTimers(async (expire) => {
    const delayed = deferred();
    let calls = 0,
      cancelled = false;
    const client = make({
      timeoutMs: 37,
      fetch: () =>
        ++calls === 1 ? delayed.promise : Promise.resolve(new Response(null)),
    });
    const done = client.request(["fixture"]);
    expire();
    await turn();
    const late = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    );
    delayed.resolve(late);
    await done;
    await turn();
    r.equal(
      "cancel late timed-out response",
      [
        "dispatch GET",
        "expire first attempt",
        "retry succeeds",
        "first transport returns body",
      ],
      cancelled,
      true,
    );
    if (!cancelled) await late.body.cancel();
  });
  for (const kind of ["URLSearchParams", "Uint8Array"]) {
    const body =
      kind === "URLSearchParams"
        ? new URLSearchParams("v=1")
        : new Uint8Array([49]);
    const bytes = [];
    const client = make({
      fetch: async (_url, init) => {
        bytes.push(
          Buffer.from(await new Response(init.body).arrayBuffer()).toString(
            "hex",
          ),
        );
        return new Response(null, { status: bytes.length === 1 ? 429 : 200 });
      },
      sleep: async () => {
        if (kind === "URLSearchParams") body.set("v", "2");
        else body[0] = 50;
      },
    });
    const failed = await client.request(["item"], { method: "POST", body }).then(
      () => undefined,
      (error) => error.status,
    );
    r.equal(
      kind + " POST is sent once after a 429 (AM-4)",
      ["POST fixture", "receive 429", "never retry POST"],
      [bytes.length, failed],
      [1, 429],
    );
  }
}
