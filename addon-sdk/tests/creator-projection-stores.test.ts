import { describe, expect, it } from "vitest";
import { projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { verifyWithoutPlanted } from "./creator-projects";
import { noWorker, tooOldFor } from "./node-needs";
import { declared, project, timeoutMs } from "./projection-project";

// It uses AsyncDisposableStack, which came with Node 24.
const noPostgres = tooOldFor("The generated test of a PostgreSQL project", projectNode);

describe("a new add-on with one projection in another store", () => {
  it(
    "keeps the table on a Worker with D1",
    async ({ skip }) => {
      if (noWorker) return skip(noWorker);
      const verified = verifyWithoutPlanted(
        await project({
          ...declared,
          actions: { refresh: { start: "projection.entries", calledBy: "A script of the owner." } },
          runtime: "worker",
          store: "d1",
        }),
      );
      expect(verified.status, verified.output).toBe(0);
    },
    timeoutMs,
  );

  it.skipIf(!process.env.CLOCKIFY_TEST_POSTGRES_URL)(
    "keeps the table on Node with PostgreSQL",
    async ({ skip }) => {
      if (noPostgres) return skip(noPostgres);
      const verified = verifyWithoutPlanted(await project({ ...declared, store: "postgres" }));
      expect(verified.status, verified.output).toBe(0);
    },
    timeoutMs,
  );
});
