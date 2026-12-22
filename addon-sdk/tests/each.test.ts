import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";
import { forEachRecord } from "../src/define";
import { JobFenceError } from "../src/jobs/fence";

/** Go over `count` records whose work fails with `error`. Returns how many got their turn. */
async function tried(count: number, error: (record: number) => Error | undefined) {
  let turns = 0;
  const work = forEachRecord(Array(count).keys(), async (record) => {
    turns++;
    const failure = error(record);
    if (failure) throw failure;
  });
  await expect(work).rejects.toBeInstanceOf(Error);
  return turns;
}
const answer = (statusCode: number, message = "No.") =>
  new ClockifyApiError({ statusCode, message });

describe("forEachRecord", () => {
  it("goes on after a record that fails, and then throws its error", async () => {
    const done: [string, number][] = [];
    const work = forEachRecord(new Set(["a", "b", "c", "d"]), async (record, index) => {
      if (record === "a") throw new Error("no tasks");
      if (record === "c") throw new Error("later");
      done.push([record, index]);
    });
    await expect(work).rejects.toThrow("no tasks");
    expect(done).toEqual([
      ["b", 1],
      ["d", 3],
    ]);
    await forEachRecord([], () => Promise.reject(new Error("never")));
  });

  it("reads a record of a generator when its turn comes", async () => {
    const names = ["a", "b"];
    const done: string[] = [];
    async function* read() {
      for (const name of names) yield Promise.resolve(name + names.length);
    }
    await forEachRecord(read(), async (record) => {
      done.push(record);
      if (record === "a2") names.push("c");
    });
    expect(done).toEqual(["a2", "b3", "c3"]);
  });

  it.each([
    ["is down", answer(503)],
    ["asks to wait", answer(429)],
    ["does not take the token", answer(401)],
    ["does not answer", new Error("The names could not be read.", { cause: answer(504) })],
  ])("stops when Clockify %s for five records in a row", async (_what, error) => {
    expect(await tried(20, () => error)).toBe(5);
    // The outage starts later, and one success shows that Clockify answers again.
    expect(await tried(20, (record) => (record < 7 ? undefined : error))).toBe(12);
    expect(await tried(20, (record) => (record === 3 ? undefined : error))).toBe(9);
  });

  it("goes on when records fail for a reason of their own, however many", async () => {
    expect(await tried(20, () => answer(403, "Access Denied"))).toBe(20);
    expect(await tried(20, () => answer(404))).toBe(20);
    expect(await tried(20, () => answer(500))).toBe(20);
    expect(await tried(20, () => new TypeError("Give the message an id."))).toBe(20);
    expect(await tried(20, (record) => answer(record % 5 ? 503 : 403))).toBe(20);
  });

  it("stops at once when the run lost its job", async () => {
    expect(await tried(2, () => new JobFenceError("lost-lease"))).toBe(1);
    expect(
      await tried(2, () => new Error("Not saved.", { cause: new JobFenceError("lost-lease") })),
    ).toBe(1);
  });
});
