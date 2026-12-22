import { expect, it } from "vitest";
import { slowRequests } from "../../create-clockify-addon/src/response-times.mjs";

const times = (label: string, ...all: readonly number[]) => all.map((ms) => ({ label, ms }));

it("names a request that was slow twice, and not one that was slow once among others", () => {
  const timings = [
    ...times("GET /components/report", 2_300, 40, 2_100.4, 50),
    ...times("GET /components/panel", 40, 2_900, 50),
    ...times("lifecycle INSTALLED", 2_000),
    ...times("webhook NEW_TIME_ENTRY", 2_001),
  ];
  expect(slowRequests(timings, 2_000)).toEqual([
    "GET /components/report (2100 ms)",
    // The check sent this one only once, so nothing says that the machine was the cause.
    "webhook NEW_TIME_ENTRY (2001 ms)",
  ]);
});
