import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response as WorkerResponse } from "miniflare";
import { expect, it, onTestFinished, vi } from "vitest";
import { JOB_PERIOD_MS } from "../src/define/schedules";
import { DEFAULT_JOB_LEASE_MS } from "../src/jobs/options";
import { setupAddon } from "./installation-worker";

it.each([
  ["whose Worker ended while it waited for the token", "the next event"],
  ["whose Worker ended while it waited for the token", "the cron trigger"],
  ["that failed because a scope was missing", "the next event"],
  ["that failed because a scope was missing", "the cron trigger"],
])("finishes a set-up %s, at %s", { timeout: 60_000 }, async (how, at) => {
  const failed = how.startsWith("that failed");
  const refusal = failed
    ? { code: 401, message: "Addon with id 64a does not have permission WORKSPACE_READ." }
    : { code: 4017, message: "Token is not valid" };
  const { manifest } = await setupAddon.compile();
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), "installation-job-"));
  let refused = 0;
  let works = false;
  let runtime: Miniflare | undefined;
  const emulator = emulateAddon({
    manifest,
    async handler(request) {
      const response = await runtime!.dispatchFetch(request.url, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: request.body && (await request.arrayBuffer()),
      });
      return new Response(response.body && (await response.arrayBuffer()), {
        status: response.status,
        headers: Object.fromEntries(response.headers),
      });
    },
  });
  onTestFinished(async () => {
    await runtime?.dispose();
    await emulator.close();
    await rm(resourcePersistencePath, { recursive: true, force: true });
  });
  const bundle = await build({
    bundle: true,
    format: "esm",
    write: false,
    target: "es2022",
    external: ["cloudflare:workers"],
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `import { env } from "cloudflare:workers";
          import { worker } from "../src/runtime/worker";
          import { setupAddon } from "./installation-worker";
          const now = () => Date.now() + env.LATER;
          export default worker(setupAddon, { publicKey: env.PUBLIC_KEY, now });`,
    },
  });
  /** A new Worker on the same database, with its clock this much later. */
  const start = (later: number) =>
    new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: "2026-08-01",
        bindings: {
          PUBLIC_BASE_URL: manifest.baseUrl,
          CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me",
          PUBLIC_KEY: emulator.publicKeyPem,
          LATER: later,
        },
        d1Databases: { DB: "installation-job" },
        resourcePersistencePath,
        unsafeTriggerHandlers: true,
        async outboundService(request) {
          if (!works) {
            refused++;
            return WorkerResponse.json(refusal, { status: 401 });
          }
          const answer = await emulator.fetch(request.url, {
            headers: Object.fromEntries(request.headers),
          });
          return WorkerResponse.json(await answer.json(), { status: answer.status });
        },
      }),
    );
  const receipts = async () => {
    const db = await runtime!.getD1Database("DB");
    const { results } = await db
      .prepare("SELECT status FROM clockify_job_receipts ORDER BY started_at")
      .all<{ status: string }>();
    return results.map(({ status }) => status);
  };

  runtime = start(0);
  expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
  await vi.waitFor(() => expect(refused).toBeGreaterThan(0), { timeout: 10_000 });
  await vi.waitFor(async () => expect(await receipts()).toEqual([failed ? "failed" : "running"]), {
    timeout: 10_000,
  });
  // The Worker ends without a word, and an open run stays open until its lease is over.
  await runtime.dispose();
  works = true;
  const later = failed ? JOB_PERIOD_MS.day : DEFAULT_JOB_LEASE_MS + 1_000;
  runtime = start(later);
  if (at === "the cron trigger") {
    // The time of the trigger is that of the Worker's clock, as at Cloudflare.
    const trigger = `http://localhost/cdn-cgi/local/scheduled?time=${Date.now() + later}`;
    expect((await runtime.dispatchFetch(trigger)).status).toBe(200);
  } else
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(204);
  await vi.waitFor(
    async () => expect(await receipts()).toEqual([failed ? "failed" : "interrupted", "succeeded"]),
    { timeout: 10_000 },
  );
});
