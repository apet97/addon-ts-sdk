import { describe, expect, it, vi } from "vitest";
import { ClockifyApiError } from "@apet97/clockify115-sdk";
import {
  ClockifyConnectionError,
  PartialOperationError,
  RateLimitError,
} from "@apet97/clockify115-sdk/errors";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import { timeEntryUpdate, UnsafeUpdateError } from "@apet97/clockify115-sdk/updates";
import { billableAmount, isAdmin, userNames, writeOnce } from "../src/define";
import { BridgeGuardError } from "../src/clockify115";
import { JobFenceError } from "../src/jobs/fence";

const tag = { id: "tag-1", name: "marker" };
const now = createClockifyLag({ scale: 0 });
/** A 429 from something in front of Clockify: it may follow an applied write. */
const rateLimited = () =>
  new RateLimitError({
    statusCode: 429,
    body: { message: "Rate exceeded" },
    rawResponse: new Response(null, { headers: { "Retry-After": "2" } }),
  });
/** Clockify's own refusal, answered before the write is applied. */
const refused = (message = "Too many requests") =>
  new RateLimitError({
    statusCode: 429,
    body: { message, code: 429 },
    rawResponse: new Response(null, { headers: { "Retry-After": "0" } }),
  });
const answered = (statusCode: number, body: unknown) =>
  new ClockifyApiError({ statusCode, body, rawResponse: new Response(null) });
const neverSent = () =>
  new ClockifyConnectionError({
    cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
  });

describe("writeOnce", () => {
  it("returns an answered write as applied", async () => {
    const write = vi.fn().mockResolvedValue(tag);
    await expect(writeOnce(write)).resolves.toEqual({
      status: "applied",
      value: tag,
      readBack: false,
    });
    expect(write).toHaveBeenCalledOnce();
  });

  it("never sends a write answered with another 429 again, and reads it back instead (AM-4)", async () => {
    const write = vi.fn().mockRejectedValue(rateLimited());
    const readBack = vi.fn().mockResolvedValue(undefined);
    const result = await writeOnce(write, { readBack, lag: now, attempts: 5 });
    expect(result).toMatchObject({
      status: "unresolved",
      cause: "rate-limited",
      statusCode: 429,
      retryAfterMs: 2000,
      readBack: "absent",
    });
    expect(write).toHaveBeenCalledOnce();
    // The first look found nothing, so it looked once more after the absence wait.
    expect(readBack).toHaveBeenCalledTimes(2);
  });

  it("settles a 429 as applied when the read-back finds the record", async () => {
    const write = vi.fn().mockRejectedValue(rateLimited());
    const result = await writeOnce(write, { readBack: async () => tag, lag: now });
    expect(result).toEqual({ status: "applied", value: tag, readBack: true });
    expect(write).toHaveBeenCalledOnce();
  });

  it.each([400, 401, 403, 404, 409])(
    "reports a refusal (%i) at once with Clockify's own message, after one look",
    async (statusCode) => {
      const message = "Tag with name 'marker' already exists";
      const write = vi.fn().mockRejectedValue(answered(statusCode, { message, code: 501 }));
      const readBack = vi.fn().mockResolvedValue(undefined);
      // No wait: this test uses the real clock.
      await expect(writeOnce(write, { readBack })).resolves.toMatchObject({
        status: "refused",
        statusCode,
        message,
      });
      expect(write).toHaveBeenCalledOnce();
      expect(readBack).toHaveBeenCalledOnce();
      await expect(writeOnce(write)).resolves.toMatchObject({ status: "refused", message });
    },
  );

  it("finds after a refusal that somebody else made the same change", async () => {
    const write = vi.fn().mockRejectedValue(answered(400, { message: "Tag exists", code: 501 }));
    await expect(writeOnce(write, { readBack: async () => tag })).resolves.toEqual({
      status: "applied",
      value: tag,
      readBack: true,
    });
  });

  it("keeps the refusal when the look after it fails, but not after a lost lease", async () => {
    const write = vi.fn().mockRejectedValue(answered(403, { message: "Access denied" }));
    const failing = (error: Error) => writeOnce(write, { readBack: () => Promise.reject(error) });
    await expect(failing(answered(403, { message: "No reads" }))).resolves.toMatchObject({
      status: "refused",
      message: "Access denied",
    });
    const fenced = new JobFenceError("lost-lease");
    await expect(failing(fenced)).rejects.toBe(fenced);
  });

  it.each([
    ["a page of something in front of Clockify", answered(403, "<html>Forbidden</html>")],
    ["an answer without a message", answered(400, {})],
    ["a timeout with a message", answered(408, { message: "Request timeout" })],
    [
      "an operation of several calls",
      PartialOperationError.wrap(
        answered(400, { message: "Name is required" }),
        "One of two calls was applied.",
        {
          entity: "project",
          id: "p1",
          applied: ["archive"],
          failed: "delete",
          failedOutcome: "not-applied",
        },
      ),
    ],
  ])("does not call it a refusal: %s", async (_label, error) => {
    const write = vi.fn().mockRejectedValue(error);
    await expect(
      writeOnce(write, { readBack: async () => undefined, lag: now }),
    ).resolves.toMatchObject({ status: "unresolved", cause: "error-reply" });
    expect(write).toHaveBeenCalledOnce();
  });

  it("rethrows an update body that could not be built, since nothing was sent", async () => {
    const write = vi.fn(async () =>
      timeEntryUpdate.body(
        { timeInterval: { start: "2026-11-02T09:00:00Z" } },
        { description: "x" },
      ),
    );
    await expect(writeOnce(write)).rejects.toBeInstanceOf(UnsafeUpdateError);
    expect(write).toHaveBeenCalledOnce();
  });

  it.each(["Too many requests", "Too many requests!"])(
    "sends a write Clockify refused for its rate limit (%s) again, checking beforeResend each time",
    async (message) => {
      const write = vi
        .fn()
        .mockRejectedValueOnce(refused(message))
        .mockRejectedValueOnce(refused(message))
        .mockResolvedValueOnce(tag);
      const beforeResend = vi.fn();
      await expect(writeOnce(write, { beforeResend })).resolves.toEqual({
        status: "applied",
        value: tag,
        readBack: false,
      });
      expect(write).toHaveBeenCalledTimes(3);
      expect(beforeResend).toHaveBeenCalledTimes(2);
    },
  );

  it("reports a write Clockify refused on every send as rate-limited, never read back", async () => {
    const write = vi.fn().mockRejectedValue(refused());
    const readBack = vi.fn();
    await expect(writeOnce(write, { readBack, lag: now })).resolves.toMatchObject({
      status: "rate-limited",
      sends: 11,
      retryAfterMs: 0,
    });
    expect(write).toHaveBeenCalledTimes(11);
    expect(readBack).not.toHaveBeenCalled();
  });

  it("asks beforeResend before it sends again a request that never left the add-on", async () => {
    const fenced = new JobFenceError("lost-lease");
    const write = vi.fn().mockRejectedValue(neverSent());
    await expect(
      writeOnce(write, {
        beforeResend: () => {
          throw fenced;
        },
      }),
    ).rejects.toBe(fenced);
    expect(write).toHaveBeenCalledOnce();
  });

  it("stops at a lost fence between resends without sending again", async () => {
    const fenced = new JobFenceError("lost-lease");
    const write = vi.fn().mockRejectedValue(refused());
    await expect(
      writeOnce(write, {
        beforeResend: () => {
          throw fenced;
        },
      }),
    ).rejects.toBe(fenced);
    expect(write).toHaveBeenCalledOnce();
  });

  it("reports a 429 without a read-back as unresolved, sent once", async () => {
    const write = vi.fn().mockRejectedValue(rateLimited());
    await expect(writeOnce(write)).resolves.toMatchObject({
      status: "unresolved",
      readBack: "skipped",
    });
    expect(write).toHaveBeenCalledOnce();
  });

  it("sends again only a request that never left the add-on, up to attempts", async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn().mockRejectedValueOnce(neverSent()).mockResolvedValueOnce(tag);
      const pending = writeOnce(write, { attempts: 2 });
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toEqual({ status: "applied", value: tag, readBack: false });
      expect(write).toHaveBeenCalledTimes(2);

      const never = vi.fn().mockRejectedValue(neverSent());
      const stopped = writeOnce(never, { attempts: 2 });
      await vi.runAllTimersAsync();
      await expect(stopped).resolves.toMatchObject({ status: "not-sent", attempts: 2 });
      expect(never).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws a lost job lease and a call outside uses instead of returning an outcome", async () => {
    const fenced = new JobFenceError("lost-lease");
    await expect(writeOnce(() => Promise.reject(fenced))).rejects.toBe(fenced);
    const guard = new BridgeGuardError("The handler cannot use this Clockify operation.");
    await expect(writeOnce(() => Promise.reject(guard))).rejects.toBe(guard);
  });

  it("stops before a send when the signal has aborted", async () => {
    const write = vi.fn().mockResolvedValue(tag);
    await expect(writeOnce(write, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("entry helpers", () => {
  it("bills hours at the entry's own rate in major units", () => {
    const entry = {
      billable: true,
      hourlyRate: { amount: 5000 },
      timeInterval: { start: "2026-11-02T09:00:00Z", end: "2026-11-02T11:00:00Z" },
    };
    expect(billableAmount(entry)).toBe(100);
    expect(billableAmount(entry, 0.25)).toBe(12.5);
    expect(billableAmount({ ...entry, billable: false })).toBe(0);
    expect(billableAmount({ ...entry, hourlyRate: null })).toBe(0);
  });

  it("maps every user to a name and reads the viewer's role", async () => {
    const list = vi.fn().mockResolvedValue([{ id: "u1", name: "Ann" }, { id: "u2" }]);
    await expect(userNames({ users: { list } })).resolves.toEqual(
      new Map([
        ["u1", "Ann"],
        ["u2", "u2"],
      ]),
    );
    expect(list.mock.calls[0]?.[0]).toMatchObject({ status: "ALL" });
    expect(isAdmin({ claims: { workspaceRole: "OWNER" } })).toBe(true);
    expect(isAdmin({ claims: { workspaceRole: "REGULAR_USER" } })).toBe(false);
  });
});
