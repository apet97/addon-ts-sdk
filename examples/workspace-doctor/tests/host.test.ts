import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const creator = join(
  dirname(fileURLToPath(import.meta.resolve("create-clockify-addon"))),
  "../bin/create-clockify-addon.mjs",
);

// The local Clockify host installs the doctor in a simulated workspace, opens and screenshots its
// page, uninstalls it and checks that no data remains. On macOS --offline also denies the network.
test("the local host installs, shows, screenshots and removes the doctor offline", async (t) => {
  const shots = await mkdtemp(join(tmpdir(), "doctor-shots-"));
  t.after(() => rm(shots, { recursive: true, force: true }));
  const { stdout } = await run(
    process.execPath,
    [
      creator,
      "--host",
      ...(process.platform === "darwin" ? ["--offline"] : []),
      "--time-zone",
      "America/Los_Angeles",
      "--currency",
      "EUR",
      "--screenshots",
      shots,
    ],
    { cwd: join(import.meta.dirname, ".."), timeout: 240_000 },
  );
  const report = JSON.parse(stdout) as {
    ok: boolean;
    pages: { path: string; status: number; outside?: unknown[] }[];
    uninstall: { status: number; residual: Record<string, number> };
    blocked: unknown[];
    errors: unknown[];
  };
  assert.equal(report.ok, true, stdout);
  assert.deepEqual(
    report.pages.map(({ path, status, outside }) => ({
      path,
      status,
      outside,
    })),
    [{ path: "/components/doctor", status: 200, outside: [] }],
  );
  assert.deepEqual(report.uninstall.residual, {});
  assert.deepEqual(report.blocked, []);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(await readdir(shots), ["components-doctor.png"]);
});
