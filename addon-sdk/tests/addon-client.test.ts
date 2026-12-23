import { describe, expect, it, vi } from "vitest";
import { ClockifyAddonClient, ClockifyAddonHttpError } from "../src/client";

describe("ClockifyAddonClient", () => {
  it("rejects unsafe configuration", () => {
    expect(
      () => new ClockifyAddonClient({ token: " ", backendUrl: "https://api.example/api" }),
    ).toThrow(/token/i);
    expect(
      () => new ClockifyAddonClient({ token: "token", backendUrl: "http://api.example/api" }),
    ).toThrow(new Error("Clockify backendUrl must use HTTPS outside canonical loopback hosts."));
    expect(
      () =>
        new ClockifyAddonClient({
          token: "token",
          backendUrl: "https://api.example/api",
          maxAttempts: 0,
        }),
    ).toThrow(/positive integer/i);
    expect(
      () =>
        new ClockifyAddonClient({
          token: "token",
          backendUrl: "https://user:password@api.example/api",
        }),
    ).toThrow(/credentials/i);
    expect(
      () =>
        new ClockifyAddonClient({
          token: "token",
          backendUrl: "http://user:password@127.1:8080/api",
        }),
    ).toThrow(new Error("Clockify backendUrl must not include credentials."));
  });

  it.each(["http://127.0.0.1:8080/api", "http://[::1]:8080/api"])(
    "accepts canonical loopback backendUrl %s",
    (backendUrl) => {
      expect(() => new ClockifyAddonClient({ token: "token", backendUrl })).not.toThrow();
    },
  );

  it.each([
    ["http://localhost\\api", "http://localhost/api/v1"],
    ["http://localhost:8080\\api", "http://localhost:8080/api/v1"],
  ])(
    "normalizes a special-URL backslash path in backendUrl %s",
    async (backendUrl, expectedUrl) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response("ok", { status: 200 }));
      const client = new ClockifyAddonClient({ token: "token", backendUrl, fetch });

      await client.request(["v1"]);

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(String(fetch.mock.calls[0][0])).toBe(expectedUrl);
    },
  );

  it.each([
    "http://127.0.0.1.:8080/api",
    "http://127.1:8080/api",
    "http://2130706433:8080/api",
    "http://0x7f000001:8080/api",
    "http://[0:0:0:0:0:0:0:1]:8080/api",
    "http://LOCALHOST:8080/api",
    "http://localhost.:8080/api",
  ])("rejects noncanonical loopback backendUrl spelling %s", (backendUrl) => {
    expect(() => new ClockifyAddonClient({ token: "token", backendUrl })).toThrow(
      new Error("Clockify backendUrl must use HTTPS outside canonical loopback hosts."),
    );
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, 2_147_483_648])(
    "rejects invalid timeoutMs %s",
    (timeoutMs) => {
      expect(
        () =>
          new ClockifyAddonClient({
            token: "token",
            backendUrl: "https://api.example/api",
            timeoutMs,
          }),
      ).toThrow(new Error("timeoutMs must be an integer between 1 and 2147483647."));
    },
  );

  it.each([1, 15_000, 2_147_483_647])("accepts timeoutMs %s", (timeoutMs) => {
    expect(
      () =>
        new ClockifyAddonClient({
          token: "token",
          backendUrl: "https://api.example/api",
          timeoutMs,
        }),
    ).not.toThrow();
  });

  it("uses claim-derived URLs, X-Addon-Token, and encoded path segments", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ tabs: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = new ClockifyAddonClient({
      token: "user-token",
      backendUrl: "https://regional.example/api",
      fetch,
    });

    await client.getSettings("workspace/../?secret=true");

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe(
      "https://regional.example/api/addon/workspaces/workspace%2F..%2F%3Fsecret%3Dtrue/settings",
    );
    expect(new Headers(init?.headers).get("x-addon-token")).toBe("user-token");
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    expect(init?.redirect).toBe("manual");
  });

  it("rejects redirects without retrying or forwarding the add-on token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://attacker.example/collect" },
      }),
    );
    const onRetry = vi.fn();
    const client = new ClockifyAddonClient({
      token: "installation-secret",
      backendUrl: "https://api.example/api",
      fetch,
      onRetry,
    });

    await expect(client.request(["v1"])).rejects.toThrow(/redirect/i);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]![1]?.redirect).toBe("manual");
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("rejects a redirect even when response-body cancellation never settles", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        status: 302,
        headers: { location: "https://attacker.example/collect" },
      }),
    );
    const client = new ClockifyAddonClient({
      token: "installation-secret",
      backendUrl: "https://api.example/api",
      fetch,
      maxAttempts: 1,
      timeoutMs: 10_000,
    });

    // A request that waited for the cancellation would end with the error of its own time limit.
    await expect(client.request(["v1"])).rejects.toThrow(/redirect/i);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects redirect follow mode before dispatch", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const client = new ClockifyAddonClient({
      token: "installation-secret",
      backendUrl: "https://api.example/api",
      fetch,
    });

    await expect(client.request(["v1"], { redirect: "follow" })).rejects.toThrow(/redirect/i);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("handles explicit redirect error mode without fetch-specific redirect behavior", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 307 }));
    const client = new ClockifyAddonClient({
      token: "installation-secret",
      backendUrl: "https://api.example/api",
      fetch,
    });

    await expect(client.request(["v1"], { redirect: "error" })).rejects.toThrow(/redirect/i);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]![1]?.redirect).toBe("manual");
  });

  it.each(["", ".", ".."])(
    "rejects exact %j path segments before fetching or sleeping",
    async (segment) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response("ok", { status: 200 }));
      const sleep = vi.fn(async () => undefined);
      const client = new ClockifyAddonClient({
        token: "token",
        backendUrl: "https://api.example/api",
        fetch,
        sleep,
      });
      const error = new Error(
        "Clockify API path segments must be non-empty and must not be '.' or '..'.",
      );

      await expect(client.request([segment])).rejects.toThrowError(error);
      await expect(client.exchangeUserToken(segment)).rejects.toThrowError(error);
      expect(fetch).not.toHaveBeenCalled();
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  it.each(["%2e", "%2e%2e", "%252e"])(
    "rejects a %j segment that decodes to '.' or '..' before fetching",
    async (segment) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response("ok", { status: 200 }));
      const sleep = vi.fn(async () => undefined);
      const client = new ClockifyAddonClient({
        token: "token",
        backendUrl: "https://api.example/api",
        fetch,
        sleep,
      });

      if (segment === "%252e") {
        await expect(client.request([segment])).resolves.toBeInstanceOf(Response);
        return;
      }

      await expect(client.request([segment])).rejects.toThrowError(
        new Error("Clockify API path segments must be non-empty and must not be '.' or '..'."),
      );
      expect(fetch).not.toHaveBeenCalled();
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  it("still safely encodes a segment containing literal path-separator-like characters", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("ok", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
    });

    await client.request(["a/b"]);
    expect(String(fetch.mock.calls[0]![0])).toBe("https://api.example/api/a%2Fb");
  });

  it("rejects a dot-dot segment before it can escape the configured API base path", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("ok", { status: 200 }));
    const sleep = vi.fn(async () => undefined);
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep,
    });

    await expect(client.request(["..", "admin"])).rejects.toThrowError(
      new Error("Clockify API path segments must be non-empty and must not be '.' or '..'."),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("exchanges an installation token for a user token", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("user-token", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "install-token",
      backendUrl: "https://api.example/api",
      fetch,
    });
    await expect(client.exchangeUserToken("user/1")).resolves.toBe("user-token");
    expect(String(fetch.mock.calls[0][0])).toContain("/addon/user/user%2F1/token");
  });

  it("retries safe reads but never a mutation after a 429 or a 5xx (AM-4)", async () => {
    const readFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const readClient = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: readFetch,
      sleep: async () => undefined,
    });
    await readClient.getSettings("w1");
    expect(readFetch).toHaveBeenCalledTimes(2);

    const rateLimitedFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const rateLimited = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: rateLimitedFetch,
      sleep: async () => undefined,
    });
    await expect(
      rateLimited.updateSettings("w1", [{ id: "one", value: true }]),
    ).rejects.toMatchObject({ status: 429 });
    expect(rateLimitedFetch).toHaveBeenCalledOnce();

    const mutationFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("failed", { status: 503 }));
    const mutation = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: mutationFetch,
    });
    await expect(mutation.updateSettings("w1", [])).rejects.toBeInstanceOf(ClockifyAddonHttpError);
    expect(mutationFetch).toHaveBeenCalledTimes(1);
  });

  it("retries transient read statuses but not permanent server errors", async () => {
    const timedOutFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("timed out", { status: 408 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const timedOutClient = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: timedOutFetch,
      sleep: async () => undefined,
    });

    await expect(timedOutClient.getSettings("w1")).resolves.toEqual({});
    expect(timedOutFetch).toHaveBeenCalledTimes(2);

    const notImplementedFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("not implemented", { status: 501 }));
    const notImplementedClient = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: notImplementedFetch,
      sleep: async () => undefined,
    });

    await expect(notImplementedClient.getSettings("w1")).rejects.toMatchObject({ status: 501 });
    expect(notImplementedFetch).toHaveBeenCalledOnce();
  });

  it("retries a transient OPTIONS failure as a safe request", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async () => undefined,
    });

    await expect(client.request(["v1"], { method: "OPTIONS" })).resolves.toMatchObject({
      status: 204,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("notifies onRetry for both a status-based retry and a network-error retry", async () => {
    const onRetry = vi.fn();
    const statusFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const statusClient = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: statusFetch,
      sleep: async () => undefined,
      onRetry,
    });
    await statusClient.getSettings("w1");
    expect(onRetry).toHaveBeenCalledExactlyOnceWith({
      attempt: 1,
      status: 429,
      delayMs: expect.any(Number),
    });

    onRetry.mockClear();
    const networkError = new TypeError("network down");
    const errorFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const errorClient = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: errorFetch,
      sleep: async () => undefined,
      onRetry,
    });
    await errorClient.getSettings("w1");
    expect(onRetry).toHaveBeenCalledExactlyOnceWith({
      attempt: 1,
      error: networkError,
      delayMs: expect.any(Number),
    });
  });

  it("does not let a throwing onRetry observer affect retry behavior", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async () => undefined,
      onRetry: () => {
        throw new Error("observer boom");
      },
    });
    await expect(client.getSettings("w1")).resolves.toEqual({});
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("propagates a rejecting retry delay exactly once", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }));
    const sleepError = new Error("injected sleep failed");
    const sleep = vi.fn(() => Promise.reject(sleepError));
    const onRetry = vi.fn();
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      signal: new AbortController().signal,
      sleep,
      onRetry,
    });

    await expect(client.request(["v1"])).rejects.toBe(sleepError);
    expect(sleep).toHaveBeenCalledOnce();
    expect(onRetry).toHaveBeenCalledExactlyOnceWith({
      attempt: 1,
      status: 429,
      delayMs: expect.any(Number),
    });
  });

  it("removes its abort listener when an injected retry delay throws", async () => {
    const { signal } = new AbortController();
    const addEventListener = vi.spyOn(signal, "addEventListener");
    const removeEventListener = vi.spyOn(signal, "removeEventListener");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }));
    const sleepError = new Error("injected sleep threw");
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      signal,
      sleep: () => {
        throw sleepError;
      },
    });

    await expect(client.request(["v1"])).rejects.toBe(sleepError);
    expect(addEventListener).toHaveBeenCalled();
    expect(removeEventListener.mock.calls.map(([type, listener]) => [type, listener])).toStrictEqual(
      addEventListener.mock.calls.map(([type, listener]) => [type, listener]),
    );
  });

  it("cancels a discarded retry response before sleeping and ignores cancellation failures", async () => {
    const events: string[] = [];
    const discardedBody = new ReadableStream({
      cancel: () => {
        events.push("cancel");
        return Promise.reject(new Error("cleanup failed"));
      },
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => {
        events.push("fetch first");
        return new Response(discardedBody, { status: 429 });
      })
      .mockImplementationOnce(async () => {
        events.push("fetch second");
        return new Response('{"updated":true}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async () => {
        events.push("sleep");
      },
    });

    await expect(
      client.request(["v1", "workspaces", "w1"]).then((response) => response.json()),
    ).resolves.toEqual({ updated: true });
    events.push("success");

    expect(events).toEqual(["fetch first", "cancel", "sleep", "fetch second", "success"]);
  });

  it("retries a safe network failure and exposes generic authenticated requests", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "http://localhost:8080/api/",
      fetch,
      sleep: async () => undefined,
    });
    const response = await client.request(["v1", "workspaces", "w/1"]);
    expect(await response.text()).toBe("ok");
    expect(String(fetch.mock.calls[1][0])).toContain("w%2F1");
  });

  it("strips query and fragment data from the configured backend URL", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("ok", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api?discard=true#fragment",
      fetch,
    });

    await client.request(["workspaces"]);

    expect(String(fetch.mock.calls[0][0])).toBe("https://api.example/api/workspaces");
  });

  it("adds encoded repeated query parameters without forwarding a nonstandard fetch option", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("ok", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
    });
    const query = new URLSearchParams([
      ["page", "2"],
      ["tag", "one/two"],
      ["tag", "three"],
    ]);

    await client.request(["workspaces", "w1", "items"], { query });

    expect(String(fetch.mock.calls[0][0])).toBe(
      "https://api.example/api/workspaces/w1/items?page=2&tag=one%2Ftwo&tag=three",
    );
    expect(fetch.mock.calls[0][1]).not.toHaveProperty("query");
  });

  it("treats caller aborts as terminal", async () => {
    const controller = new AbortController();
    controller.abort(new Error("caller stopped"));
    const fetch = vi.fn<typeof globalThis.fetch>();
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      signal: controller.signal,
    });
    await expect(client.getSettings("w1")).rejects.toThrow("caller stopped");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses bounded default backoff and enforces request timeouts", async () => {
    const retryingFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response("busy", { status: 503, headers: { "retry-after": "invalid" } }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const retrying = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: retryingFetch,
      maxAttempts: 2,
    });
    await retrying.getSettings("w1");
    expect(retryingFetch).toHaveBeenCalledTimes(2);

    const hangingFetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const timed = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch: hangingFetch,
      maxAttempts: 1,
      timeoutMs: 1,
    });
    await expect(timed.getSettings("w1")).rejects.toThrow(/timed out/i);
  });

  it("enforces request timeouts when an injected fetch ignores AbortSignal", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => undefined));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      maxAttempts: 1,
      timeoutMs: 1,
    });

    await expect(client.getSettings("w1")).rejects.toThrow(/timed out/i);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("retries an attempt timeout for a replayable safe request", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            const rejectWithReason = () => reject(init?.signal?.reason);
            if (init?.signal?.aborted) rejectWithReason();
            else init?.signal?.addEventListener("abort", rejectWithReason, { once: true });
          }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const sleep = vi.fn(async () => undefined);
    const onRetry = vi.fn();
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      maxAttempts: 2,
      onRetry,
      sleep,
      timeoutMs: 1,
    });

    await expect(client.getSettings("w1")).resolves.toEqual({});
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(100);
    expect(onRetry).toHaveBeenCalledWith({
      attempt: 1,
      delayMs: 100,
      error: expect.objectContaining({ message: "Clockify add-on request timed out." }),
    });
  });

  it("does not retry an attempt timeout for a mutation", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          const rejectWithReason = () => reject(init?.signal?.reason);
          if (init?.signal?.aborted) rejectWithReason();
          else init?.signal?.addEventListener("abort", rejectWithReason, { once: true });
        }),
    );
    const sleep = vi.fn(async () => undefined);
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      maxAttempts: 2,
      sleep,
      timeoutMs: 1,
    });

    await expect(client.updateSettings("w1", [])).rejects.toThrow(/timed out/i);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace-only", " \t "],
  ])("uses bounded default backoff when retry-after is %s", async (_label, retryAfter) => {
    let attempt = 0;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
      attempt += 1;
      if (attempt < 7) {
        return new Response("busy", {
          status: 503,
          headers: retryAfter === undefined ? undefined : { "retry-after": retryAfter },
        });
      }
      return new Response("{}", { status: 200 });
    });
    const delays: number[] = [];
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      maxAttempts: 7,
      sleep: async (delay) => {
        delays.push(delay);
      },
    });

    await client.getSettings("w1");

    expect(fetch).toHaveBeenCalledTimes(7);
    expect(delays).toEqual([100, 200, 400, 800, 1_600, 2_000]);
  });

  it("honors a zero retry-after header", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 503, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const delays: number[] = [];
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      maxAttempts: 2,
      sleep: async (delay) => {
        delays.push(delay);
      },
    });

    await client.getSettings("w1");

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([0]);
  });

  it("aborts an in-flight request when the caller aborts", async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      signal: controller.signal,
    });
    const pending = client.getSettings("w1");
    controller.abort(new Error("caller stopped in flight"));
    await expect(pending).rejects.toThrow("caller stopped in flight");
  });

  it("honors the AbortSignal supplied to a generic request", async () => {
    const controller = new AbortController();
    const reason = new Error("request stopped in flight");
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      timeoutMs: 20,
    });

    const pending = client.request(["v1"], { signal: controller.signal });
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
  });

  it("keeps an SDK timeout when the transport triggers a later caller abort", async () => {
    const caller = new AbortController();
    const laterCallerReason = new Error("caller aborted after timeout");
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const timeoutReason = init.signal?.reason;
            caller.abort(laterCallerReason);
            reject(timeoutReason);
          });
        }),
    );
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      signal: caller.signal,
      maxAttempts: 1,
      timeoutMs: 1,
    });

    await expect(client.getSettings("w1")).rejects.toThrow(/timed out/i);
  });

  it("rejects an empty pathSegments array before fetching", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
    });

    await expect(client.request([])).rejects.toThrow(
      "Clockify API path segments must contain at least one segment.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts during the retry-delay sleep instead of waiting out the full delay", async () => {
    const controller = new AbortController();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response("busy", { status: 429, headers: { "retry-after": "30" } }),
      );
    let notifySleepStarted!: () => void;
    const sleepStarted = new Promise<void>((resolve) => {
      notifySleepStarted = resolve;
    });
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      signal: controller.signal,
      sleep: () => {
        notifySleepStarted();
        return new Promise(() => {});
      },
    });

    const pending = client.request(["v1"]);
    await sleepStarted;
    controller.abort(new Error("caller stopped during backoff"));

    await expect(pending).rejects.toThrow("caller stopped during backoff");
  });

  it.each(["client", "request"])(
    "ends the body that the caller reads when the signal of the %s aborts",
    async (place) => {
      const controller = new AbortController();
      const reason = new Error("caller stopped while reading");
      const client = new ClockifyAddonClient({
        token: "token",
        backendUrl: "https://api.example/api",
        ...(place === "client" && { signal: controller.signal }),
        // As the global fetch does, the signal of the request also ends the body of its answer.
        fetch: async (_input, init) =>
          new Response(
            new ReadableStream({
              start(stream) {
                stream.enqueue(new TextEncoder().encode('{"items":'));
                init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason));
              },
            }),
          ),
      });

      const response = await client.request(
        ["v1"],
        place === "request" ? { signal: controller.signal } : {},
      );
      const body = response.json();
      controller.abort(reason);
      await expect(body).rejects.toBe(reason);
    },
  );

  it("caps a Retry-After HTTP-date (RFC 7231's other allowed form) at 30 seconds", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response("busy", {
          status: 503,
          headers: { "retry-after": "Thu, 01 Jan 2099 00:00:00 GMT" },
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const delays: number[] = [];
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async (delay) => {
        delays.push(delay);
      },
    });

    await client.getSettings("w1");

    expect(delays).toEqual([30_000]);
  });

  it("uses X-RateLimit-Reset when Retry-After is absent", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response("busy", {
          status: 429,
          headers: { "x-ratelimit-reset": "4102444800" },
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const delays: number[] = [];
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async (delay) => {
        delays.push(delay);
      },
    });

    await client.getSettings("w1");

    expect(delays).toEqual([30_000]);
  });

  it("retries immediately for a Retry-After HTTP-date already in the past", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response("busy", {
          status: 503,
          headers: { "retry-after": "Thu, 01 Jan 1970 00:00:00 GMT" },
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const delays: number[] = [];
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async (delay) => {
        delays.push(delay);
      },
    });

    await client.getSettings("w1");

    expect(delays).toEqual([0]);
  });

  it("does not retry a 429 whose request body is a non-replayable stream", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 429 }));
    const sleep = vi.fn(async () => undefined);
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep,
    });

    await expect(
      client.request(["v1"], { method: "PATCH", body: new ReadableStream() }),
    ).rejects.toBeInstanceOf(ClockifyAddonHttpError);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does not retry a network failure when a safe read body is not replayable", async () => {
    const networkError = new Error("network failed after consuming the body");
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(networkError);
    const sleep = vi.fn(async () => undefined);
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep,
    });

    await expect(
      client.request(["v1"], { method: "GET", body: new ReadableStream() }),
    ).rejects.toBe(networkError);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ["a string", "{}"],
    ["a Uint8Array", new TextEncoder().encode("{}")],
    ["URLSearchParams", new URLSearchParams({ a: "1" })],
    ["null", null],
  ])(
    "never repeats a PATCH answered with a 429 that is not Clockify's own, whatever its body (%s) (AM-4)",
    async (_label, body) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response("busy", { status: 429 }))
        .mockResolvedValueOnce(new Response("{}", { status: 200 }));
      const client = new ClockifyAddonClient({
        token: "token",
        backendUrl: "https://api.example/api",
        fetch,
        sleep: async () => undefined,
      });

      await expect(client.request(["v1"], { method: "PATCH", body })).rejects.toMatchObject({
        status: 429,
      });
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it.each(["Too many requests!", "Too many requests"])(
    "sends a PATCH again after Clockify's own 429 (%s), which applied nothing, through the peer SDK",
    async (message) => {
      const refusal = () =>
        Response.json({ message, code: 429 }, { status: 429, headers: { "retry-after": "0" } });
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(refusal())
        .mockResolvedValueOnce(refusal())
        .mockResolvedValueOnce(new Response("{}", { status: 200 }));
      const client = new ClockifyAddonClient({
        token: "token",
        backendUrl: "https://api.example/api",
        fetch,
        sleep: async () => undefined,
      });

      await expect(client.request(["v1"], { method: "PATCH", body: "{}" })).resolves.toMatchObject({
        status: 200,
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      for (const [, init] of fetch.mock.calls) expect(init?.body).toBe("{}");
    },
  );

  it.each([
    ["the start of a timer", "POST", ["time-entries"], { start: "2026-11-02T08:00:00Z" }],
    [
      "the start of a person's timer",
      "POST",
      ["user", "u1", "time-entries"],
      { start: "2026-11-02T08:00:00Z", end: null },
    ],
    [
      "the stop of a timer",
      "PATCH",
      ["user", "u1", "time-entries"],
      { end: "2026-11-02T09:00:00Z" },
    ],
    ["the delete of an invoice line", "DELETE", ["invoices", "i1", "items", "2"], undefined],
    // It names its place in time, so it is the same entry after a pause.
    [
      "an entry with an end",
      "POST",
      ["time-entries"],
      { start: "2026-11-02T08:00:00Z", end: "2026-11-02T09:00:00Z" },
    ],
  ])(
    "sends a write once when Clockify's rate limit refuses it and it does not name its record: %s",
    async (label, method, path, body) => {
      const refusal = Response.json(
        { message: "Too many requests", code: 429 },
        { status: 429, headers: { "retry-after": "0" } },
      );
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(refusal)
        .mockImplementation(async () => Response.json({ id: "e1" }));
      const client = new ClockifyAddonClient({
        token: "token",
        backendUrl: "https://api.example/api",
        fetch,
      });

      const sent = client.request(["v1", "workspaces", "w1", ...path], {
        method,
        ...(body && { body: JSON.stringify(body) }),
      });
      if (label === "an entry with an end") {
        await expect(sent).resolves.toMatchObject({ status: 200 });
        expect(fetch).toHaveBeenCalledTimes(2);
        return;
      }
      const record = method === "DELETE" ? "invoice line" : "running timer";
      await expect(sent).rejects.toMatchObject({
        name: "ClockifyAddonHttpError",
        status: 429,
        retryAfterMs: 0,
        message: expect.stringContaining(
          `Nothing was applied. The ${record} can be another one now: read it before you send the write again`,
        ),
      });
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("gives up a write Clockify refused on every send after ten resends, and sends a stream body once", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () =>
        Response.json(
          { message: "Too many requests" },
          { status: 429, headers: { "retry-after": "0" } },
        ),
      );
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
      sleep: async () => undefined,
    });

    await expect(client.request(["v1"], { method: "POST", body: "{}" })).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 0,
    });
    expect(fetch).toHaveBeenCalledTimes(11);

    fetch.mockClear();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    });
    await expect(
      client.request(["v1"], { method: "POST", body: stream, duplex: "half" } as RequestInit),
    ).rejects.toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("wraps a malformed JSON response body with a clear message and cause instead of an unattributed SyntaxError", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("not-json{", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "token",
      backendUrl: "https://api.example/api",
      fetch,
    });

    await expect(client.getSettings("w1")).rejects.toMatchObject({
      message: "Clockify add-on response is not valid JSON.",
      cause: expect.any(Error),
    });
  });

  it("strips a caller-supplied Authorization header before setting X-Addon-Token", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("ok", { status: 200 }));
    const client = new ClockifyAddonClient({
      token: "installation-token",
      backendUrl: "https://api.example/api",
      fetch,
    });

    await client.request(["v1"], { headers: { authorization: "Bearer caller-supplied" } });

    const sentHeaders = new Headers(fetch.mock.calls[0][1]?.headers);
    expect(sentHeaders.has("authorization")).toBe(false);
    expect(sentHeaders.get("x-addon-token")).toBe("installation-token");
  });

  it("constructs from the verified installation backend and reports missing fields", async () => {
    const record = {
      workspaceId: "workspace",
      addonId: "addon",
      addonUserId: "addon-user",
      asUser: "owner",
      installedAt: 1,
      authToken: "installation",
      apiUrl: "https://entity.example/api",
      backendUrl: "https://market.example/api",
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ tabs: [] }));
    const client = ClockifyAddonClient.fromInstallation(record, { fetch });
    expect((await client.getSettings(record.workspaceId)).tabs).toEqual([]);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://market.example/api/addon/workspaces/workspace/settings");
    expect(new Headers(init?.headers).get("x-addon-token")).toBe("installation");
    expect(() =>
      ClockifyAddonClient.fromInstallation({ ...record, backendUrl: undefined }),
    ).toThrow(/backendUrl.*INSTALLED/);
    for (const field of ["workspaceId", "addonId", "authToken"]) {
      expect(() => ClockifyAddonClient.fromInstallation({ ...record, [field]: " " })).toThrow(
        field,
      );
    }
  });

  it("accepts empty settings updates and preserves stream errors separately from JSON syntax errors", async () => {
    const reason = new TypeError("read interrupted");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(""))
      .mockResolvedValueOnce(new Response(" "))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(reason);
            },
          }),
        ),
      );
    const client = new ClockifyAddonClient({
      token: "fixture",
      backendUrl: "https://example.invalid",
      fetch,
    });
    await expect(client.updateSettings("w", [])).resolves.toBeUndefined();
    await expect(client.updateSettings("w", [])).resolves.toBeUndefined();
    await expect(client.updateSettings("w", [])).rejects.toMatchObject({
      cause: expect.any(SyntaxError),
    });
    await expect(client.updateSettings("w", [])).rejects.toBe(reason);
  });

  it("sends a JSON content type on token exchange and rejects a blank token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("  "));
    const client = new ClockifyAddonClient({
      token: "fixture",
      backendUrl: "https://example.invalid",
      fetch,
    });
    await expect(client.exchangeUserToken("u")).rejects.toThrow(/empty user token/);
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get("content-type")).toBe(
      "application/json",
    );
  });

  it.each(["timeout", "abort"])(
    "cancels a stalled PATCH response reader on %s even when the transport ignores the signal",
    async (stop) => {
      vi.useFakeTimers();
      try {
        let signalStarted!: () => void;
        const reading = new Promise<void>((resolve) => {
          signalStarted = resolve;
        });
        const cancel = vi.fn(() => new Promise<void>(() => {}));
        const fetch = vi.fn<typeof globalThis.fetch>(
          async () =>
            new Response(new ReadableStream({ pull: signalStarted, cancel }, { highWaterMark: 0 })),
        );
        const controller = new AbortController();
        const client = new ClockifyAddonClient({
          token: "fixture",
          backendUrl: "https://example.invalid",
          fetch,
          signal: controller.signal,
          timeoutMs: 10,
        });
        const pending = client.updateSettings("w", []);
        await reading;
        const error = new Error("caller stopped");
        if (stop === "abort") {
          controller.abort(error);
          await expect(pending).rejects.toBe(error);
        } else {
          vi.advanceTimersByTime(10);
          await expect(pending).rejects.toThrow(/timed out/);
        }
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("truncates an oversized error body and immediately cancels its stream", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(9000)));
        },
        cancel,
      }),
      { status: 400 },
    );
    const client = new ClockifyAddonClient({
      token: "fixture",
      backendUrl: "https://example.invalid",
      fetch: async () => response,
    });
    await expect(client.request(["item"])).rejects.toMatchObject({
      status: 400,
      responseBody: "x".repeat(8192) + "… [truncated]",
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a late response after a caller abort", async () => {
    let respond!: (response: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    );
    const controller = new AbortController();
    const client = new ClockifyAddonClient({
      token: "fixture",
      backendUrl: "https://example.invalid",
      fetch,
    });
    const pending = client.request(["item"], { signal: controller.signal });
    const reason = new Error("stop");
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    let notify!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      notify = resolve;
    });
    respond(new Response(new ReadableStream({ cancel: notify })));
    await cancelled;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("discards headers delivered by the timeout event and retries the safe request", async () => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockImplementationOnce(
          (_url, init) =>
            new Promise((resolve) => {
              init!.signal!.addEventListener("abort", () =>
                resolve(new Response(new ReadableStream({ cancel }))),
              );
            }),
        )
        .mockResolvedValueOnce(Response.json({ tabs: [] }));
      const client = new ClockifyAddonClient({
        token: "fixture",
        backendUrl: "https://example.invalid",
        fetch,
        timeoutMs: 10,
        sleep: async () => {},
      });
      const pending = client.getSettings("w");
      vi.advanceTimersByTime(10);
      expect(await pending).toEqual({ tabs: [] });
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the default backoff timer when the caller aborts", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let notify!: () => void;
      const backingOff = new Promise<void>((resolve) => {
        notify = resolve;
      });
      const client = new ClockifyAddonClient({
        token: "fixture",
        backendUrl: "https://example.invalid",
        fetch: async () => new Response(null, { status: 429, headers: { "retry-after": "30" } }),
        onRetry: notify,
        signal: controller.signal,
      });
      const pending = client.request(["item"]);
      await backingOff;
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();
      expect(vi.getTimerCount()).toBe(0);
      await expect(pending).rejects.toBe(controller.signal.reason);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a DataView body's own bytes once, and never again after a 429 (AM-4)", async () => {
    const bytes = new Uint8Array([10, 20, 30, 40]);
    const body = new DataView(bytes.buffer, 1, 2);
    const received: number[][] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      received.push([...new Uint8Array(await new Response(init?.body).arrayBuffer())]);
      return new Response(null, { status: received.length === 1 ? 429 : 200 });
    });
    const client = new ClockifyAddonClient({
      token: "fixture",
      backendUrl: "https://example.invalid",
      fetch,
      sleep: async () => {
        bytes.fill(0);
      },
    });
    await expect(client.request(["item"], { method: "POST", body })).rejects.toMatchObject({
      status: 429,
    });
    expect(received).toEqual([[20, 30]]);
  });

  it.each(["1.5", "-1", "+1", "1e3", "0x10"])(
    "ignores malformed Retry-After delay %s",
    async (value) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(null, { status: 429, headers: { "retry-after": value } }),
        )
        .mockResolvedValueOnce(new Response(null));
      const sleep = vi.fn(async () => {});
      const client = new ClockifyAddonClient({
        token: "fixture",
        backendUrl: "https://example.invalid",
        fetch,
        sleep,
      });
      await client.request(["item"]);
      expect(sleep).toHaveBeenCalledWith(100);
    },
  );

  it("rejects attempts above the safe integer range", () => {
    expect(
      () =>
        new ClockifyAddonClient({
          token: "fixture",
          backendUrl: "https://example.invalid",
          maxAttempts: Number.MAX_SAFE_INTEGER + 1,
        }),
    ).toThrow(/maxAttempts/);
  });
});
