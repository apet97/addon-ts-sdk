import { expect, it } from "vitest";
import { peopleCheck } from "../../create-clockify-addon/src/worker-load.mjs";

const run = (queries: number) => ({ queries, calls: [], status: "succeeded" });
const job = (name: string, queries: number, kept = false) => ({
  job: name,
  kept,
  worked: true,
  runs: [run(3), run(queries)],
});

it("fails a job of the add-on that sends more queries than D1 takes from one run", () => {
  expect(peopleCheck([job("store", 1_000)])).toMatchObject({ status: "pass" });
  expect(peopleCheck([job("store", 1_001)])).toMatchObject({
    status: "fail",
    message: expect.stringContaining("too many queries to D1: store (1,001 queries and "),
  });
});

it("only warns about the job with which the SDK keeps a projection, because no code of the project can change it", () => {
  const kept = job("projection.time_entries", 1_526, true);
  expect(peopleCheck([job("store", 10), kept])).toMatchObject({
    status: "warn",
    message: expect.stringMatching(
      /^The SDK's own job .*: projection\.time_entries \(1,526 queries and .*newer version of @apet97\/clockify-addon-sdk/,
    ),
  });
  const { message, status } = peopleCheck([job("store", 1_001), kept]);
  expect(status).toBe("fail");
  expect(message).toContain("too many queries to D1: store (1,001 queries and 0 requests). ");
  expect(message).toContain("The SDK's own job");
});
