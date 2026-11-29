import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  applyClockifyLanguage,
  CLOCKIFY_WINDOW_EVENTS,
  type ClockifyBridge,
  createClockifyDateFormatter,
  applyClockifyTheme,
  createClockifyBridge,
  formatClockifyDate,
  isClockifyAdminRole,
} from "../src/ui";

describe("Clockify UI bridge", () => {
  it("accepts messages only from the configured parent source and origin", () => {
    const parent = { postMessage: vi.fn() };
    let listener: ((event: { origin: string; source: unknown; data: unknown }) => void) | undefined;
    const windowLike = {
      parent,
      addEventListener: (_name: "message", next: typeof listener) => {
        listener = next;
      },
      removeEventListener: vi.fn(),
    };
    const bridge = createClockifyBridge({
      window: windowLike,
      parentOrigin: "https://app.clockify.me",
    });
    const handler = vi.fn();
    bridge.subscribe("TIME_ENTRY_UPDATED", handler);

    listener?.({
      origin: "https://evil.example",
      source: parent,
      data: { title: "TIME_ENTRY_UPDATED", body: 1 },
    });
    listener?.({
      origin: "https://app.clockify.me",
      source: {},
      data: { title: "TIME_ENTRY_UPDATED", body: 2 },
    });
    listener?.({
      origin: "https://app.clockify.me",
      source: parent,
      data: { title: "TIME_ENTRY_UPDATED", body: 3 },
    });

    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith(3);
    listener?.({ origin: "https://app.clockify.me", source: parent, data: "not-json" });
    listener?.({
      origin: "https://app.clockify.me",
      source: parent,
      data: JSON.stringify({ title: "TIME_ENTRY_UPDATED", body: 4 }),
    });
    expect(handler).toHaveBeenLastCalledWith(4);
  });

  it("reports invalid messages via onInvalidMessage without changing the drop behavior", () => {
    const parent = { postMessage: vi.fn() };
    let listener: ((event: { origin: string; source: unknown; data: unknown }) => void) | undefined;
    const windowLike = {
      parent,
      addEventListener: (_name: "message", next: typeof listener) => {
        listener = next;
      },
      removeEventListener: vi.fn(),
    };
    const onInvalidMessage = vi.fn();
    const bridge = createClockifyBridge({
      window: windowLike,
      parentOrigin: "https://app.clockify.me",
      onInvalidMessage,
    });
    const handler = vi.fn();
    bridge.subscribe("TIME_ENTRY_UPDATED", handler);

    listener?.({ origin: "https://app.clockify.me", source: parent, data: "not-json{" });
    expect(onInvalidMessage).toHaveBeenCalledExactlyOnceWith("not-json{", "invalid-json");

    listener?.({ origin: "https://app.clockify.me", source: parent, data: { body: 1 } });
    expect(onInvalidMessage).toHaveBeenLastCalledWith({ body: 1 }, "missing-title");

    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps dropping an invalid message even when onInvalidMessage itself throws", () => {
    const parent = { postMessage: vi.fn() };
    let listener: ((event: { origin: string; source: unknown; data: unknown }) => void) | undefined;
    const windowLike = {
      parent,
      addEventListener: (_name: "message", next: typeof listener) => {
        listener = next;
      },
      removeEventListener: vi.fn(),
    };
    createClockifyBridge({
      window: windowLike,
      parentOrigin: "https://app.clockify.me",
      onInvalidMessage: () => {
        throw new Error("observer boom");
      },
    });

    expect(() =>
      listener?.({ origin: "https://app.clockify.me", source: parent, data: "not-json{" }),
    ).not.toThrow();
  });

  it("dispatches typed actions without wildcard postMessage targets", () => {
    const parent = { postMessage: vi.fn() };
    const windowLike = { parent, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const bridge = createClockifyBridge({
      window: windowLike,
      parentOrigin: "https://app.clockify.me",
    });
    bridge.showToast("success", "Saved");
    bridge.refreshAddonToken();
    bridge.preview();
    bridge.navigate("tracker");
    expect(parent.postMessage).toHaveBeenNthCalledWith(
      1,
      JSON.stringify({ action: "toastrPop", payload: { type: "success", message: "Saved" } }),
      "https://app.clockify.me",
    );
    expect(parent.postMessage.mock.calls.flat()).not.toContain("*");
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      JSON.stringify({ action: "navigate", payload: { type: "tracker" } }),
      "https://app.clockify.me",
    );
  });

  it("fails closed when the parent origin is not explicit HTTPS", () => {
    const windowLike = {
      parent: { postMessage: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    expect(() => createClockifyBridge({ window: windowLike, parentOrigin: "*" })).toThrow(
      /origin/i,
    );
    expect(() =>
      createClockifyBridge({ window: windowLike, parentOrigin: "http://app.clockify.me" }),
    ).toThrow(/HTTPS/i);
  });

  it("applies user theme/language and formats dates", () => {
    const root = { dataset: {} as Record<string, string>, lang: "" };
    applyClockifyTheme("DARK", root);
    applyClockifyLanguage("DE", root);
    expect(root.dataset.clockifyTheme).toBe("dark");
    expect(root.lang).toBe("de");
    expect(
      formatClockifyDate(new Date("2026-01-02T00:00:00Z"), "en-GB", { timeZone: "UTC" }),
    ).toContain("02");
    applyClockifyTheme(undefined, root);
    applyClockifyLanguage(undefined, root);
    expect(root.dataset.clockifyTheme).toBe("default");
    expect(root.lang).toBe("en");
  });

  it("converts every underscore in a multi-part language tag, not only the first", () => {
    const root = { dataset: {} as Record<string, string>, lang: "" };
    applyClockifyLanguage("ZH_HANS_CN", root);
    expect(root.lang).toBe("zh-hans-cn");
  });

  it("falls back to English formatting for a locale Intl.DateTimeFormat rejects", () => {
    expect(() =>
      formatClockifyDate(new Date("2026-01-02T00:00:00Z"), "not a locale!", { timeZone: "UTC" }),
    ).not.toThrow();
    expect(
      formatClockifyDate(new Date("2026-01-02T00:00:00Z"), "not a locale!", { timeZone: "UTC" }),
    ).toBe(
      new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(
        new Date("2026-01-02T00:00:00Z"),
      ),
    );
  });

  it("accepts explicit date components without adding a conflicting dateStyle", () => {
    const value = new Date("2026-01-02T00:00:00Z");
    const options: Intl.DateTimeFormatOptions = {
      timeZone: "UTC",
      weekday: "short",
      year: "numeric",
    };

    expect(formatClockifyDate(value, "en-GB", options)).toBe(
      new Intl.DateTimeFormat("en-GB", options).format(value),
    );
    expect(formatClockifyDate(value, "not a locale!", options)).toBe(
      new Intl.DateTimeFormat("en", options).format(value),
    );
  });

  it("does not add a date when the caller requests timeStyle only", () => {
    const value = new Date("2026-01-02T09:30:00Z");
    const options: Intl.DateTimeFormatOptions = { timeStyle: "short", timeZone: "UTC" };

    expect(formatClockifyDate(value, "en-GB", options)).toBe(
      new Intl.DateTimeFormat("en-GB", options).format(value),
    );
  });

  it("exports the runtime-neutral admin-role check from the browser entrypoint", () => {
    expect(isClockifyAdminRole(" admin ")).toBe(true);
    expect(isClockifyAdminRole("USER")).toBe(false);
  });

  it("unsubscribes and disposes its listener", () => {
    const parent = { postMessage: vi.fn() };
    let listener: ((event: { origin: string; source: unknown; data: unknown }) => void) | undefined;
    const removeEventListener = vi.fn();
    const windowLike = {
      parent,
      addEventListener: (_name: "message", next: typeof listener) => {
        listener = next;
      },
      removeEventListener,
    };
    const bridge = createClockifyBridge({
      window: windowLike,
      parentOrigin: "http://localhost:3000",
    });
    const handler = vi.fn();
    const unsubscribe = bridge.subscribe("EVENT", handler);
    unsubscribe();
    listener?.({ origin: "http://localhost:3000", source: parent, data: { title: "EVENT" } });
    expect(handler).not.toHaveBeenCalled();
    bridge.dispose();
    expect(removeEventListener).toHaveBeenCalledOnce();
  });
});

it("validates documented URL events, isolates subscribers and closes disposed bridges", () => {
  const origin = "https://app.example";
  const parent = { postMessage: vi.fn() };
  const addEventListener = vi.fn();
  const window = { parent, addEventListener, removeEventListener: vi.fn() };
  const error = new Error("subscriber");
  const onError = vi.fn(() => {
    throw new Error("observer");
  });
  const onInvalidMessage = vi.fn();
  const bridge = createClockifyBridge({ parentOrigin: origin, window, onError, onInvalidMessage });
  expect(Object.values(CLOCKIFY_WINDOW_EVENTS)).toEqual([
    "URL_CHANGED",
    "TIME_ENTRY_STARTED",
    "TIME_ENTRY_CREATED",
    "TIME_ENTRY_STOPPED",
    "TIME_ENTRY_DELETED",
    "TIME_ENTRY_UPDATED",
    "TIME_TRACKING_SETTINGS_UPDATED",
    "WORKSPACE_SETTINGS_UPDATED",
    "PROFILE_UPDATED",
    "USER_SETTINGS_UPDATED",
  ]);
  const send = (body: unknown) =>
    addEventListener.mock.calls[0][1]({
      source: parent,
      origin,
      data: { title: CLOCKIFY_WINDOW_EVENTS.URL_CHANGED, body },
    });
  const received = vi.fn();
  const stale = bridge.subscribe("URL_CHANGED", received);
  stale();
  bridge.subscribe("URL_CHANGED", () => {
    throw error;
  });
  bridge.subscribe("URL_CHANGED", (url) => received(url.toUpperCase()));
  stale();
  send({});
  expect(received).not.toHaveBeenCalled();
  expect(onInvalidMessage).toHaveBeenCalledWith(expect.any(Object), "invalid-body");
  send("/settings");
  expect(onError).toHaveBeenCalledExactlyOnceWith(error);
  expect(received).toHaveBeenCalledExactlyOnceWith("/SETTINGS");
  bridge.dispose();
  bridge.dispose();
  send("/other");
  expect(received).toHaveBeenCalledOnce();
  expect(window.removeEventListener).toHaveBeenCalledOnce();
  expect(() => bridge.preview()).toThrow(/disposed/);
  expect(() => bridge.subscribe("EVENT", received)).toThrow(/disposed/);
  expect(parent.postMessage).not.toHaveBeenCalled();
});
it("reuses a date formatter and constructs it once for invalid options", () => {
  const options = { timeZone: "UTC", year: "numeric" } as const;
  const formatter = createClockifyDateFormatter("en", options);
  expect(formatter.format(0)).toBe("1970");
  const getZone = vi.fn(() => "Invalid/Zone");
  expect(() =>
    formatClockifyDate(0, "en", {
      dateStyle: "medium",
      get timeZone() {
        return getZone();
      },
    }),
  ).toThrow(RangeError);
  expect(getZone).toHaveBeenCalledOnce();
});

it("types each dispatch action with its documented payload", () => {
  type Args = Parameters<ClockifyBridge["dispatch"]>;
  expectTypeOf<["navigate", { type: "tracker" }]>().toExtend<Args>();
  expectTypeOf<["navigate"]>().not.toExtend<Args>();
  expectTypeOf<["preview", { type: "tracker" }]>().not.toExtend<Args>();
  expectTypeOf<["toastrPop", { type: "success"; message: string }]>().toExtend<Args>();
  expectTypeOf<["toastrPop", { message: string }]>().not.toExtend<Args>();
});
