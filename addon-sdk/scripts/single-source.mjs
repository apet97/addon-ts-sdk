#!/usr/bin/env node
// npm run model:single-source: change the paired Clockify SDK model once, in
// memory, regenerate the add-on policy subset into a scratch copy of the
// source, and show that the job bridge follows without a hand edit. The
// checkout and the paired SDK are not touched.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { modelPath, render } from "./generate-behavior-policy.mjs";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const CHANGES = { "addon.waits": 2, "addon.fallback": 25 };

const PROBE = `import { ADDON_SCOPE_OPERATIONS as operations } from "@apet97/clockify115-sdk/addon-scopes";
import { compileManifestScopeGuard, createBridgeGuard } from "./src/clockify115/guard";
import { serviceOrigins } from "./src/clockify115/origins";
const workspaceId = "a12345678901234567890123";
const origins = serviceOrigins({ backendUrl: "https://api.clockify.me/api", reportsUrl: "https://reports.api.clockify.me", ptoUrl: "https://pto.api.clockify.me", workspaceId, parentOrigin: "https://app.clockify.me" });
const scopes = [...new Set(operations.flatMap(({ addonScope }) => ("scope" in addonScope ? [addonScope.scope] : [])))];
const scopeGuard = compileManifestScopeGuard({ operations, scopes, allowedOperations: ["projects.get"] });
let sends = 0, fences = 0;
const send = createBridgeGuard({
  workspaceId, origins, scopeGuard,
  fetch: async () => { sends++; return new Response("{}", { status: 429 }); },
  repeatFence: async () => { fences++; },
});
const started = Date.now();
const res = await send(origins.api + "/workspaces/" + workspaceId + "/projects/B12345678901234567890123");
console.log(JSON.stringify({ status: res.status, sends, fences, elapsedMs: Date.now() - started }));
`;

function probe(bundle) {
  const root = mkdtempSync(join(tmpdir(), "addon-single-source-"));
  try {
    cpSync(join(PACKAGE, "src"), join(root, "src"), { recursive: true });
    symlinkSync(join(PACKAGE, "../node_modules"), join(root, "node_modules"));
    const generated = render(bundle);
    writeFileSync(join(root, "src/generated/behavior-policy.ts"), generated);
    writeFileSync(join(root, "probe.mts"), PROBE);
    const out = execFileSync(join(PACKAGE, "../node_modules/.bin/tsx"), ["probe.mts"], {
      cwd: root,
      encoding: "utf8",
    });
    return { generated, seen: JSON.parse(out.trim().split("\n").at(-1)) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const model = JSON.parse(readFileSync(modelPath(), "utf8"));
const before = probe(model);
assert.equal(
  before.generated,
  readFileSync(join(PACKAGE, "src/generated/behavior-policy.ts"), "utf8"),
  "the committed subset is the paired model's",
);
console.log("Bridge before: " + JSON.stringify(before.seen));
const changed = structuredClone(model);
for (const [id, value] of Object.entries(CHANGES)) {
  const policy = changed.policies.policies.find((p) => p.id === id);
  assert.ok(policy, id);
  policy.value = value;
}
console.log(
  "Changed in the paired model only: " +
    Object.entries(CHANGES)
      .map(([id, v]) => id + " = " + v)
      .join(", "),
);
const after = probe(changed);
console.log("Bridge after:  " + JSON.stringify(after.seen));
assert.deepEqual(before.seen.sends, 6, "one send and policy.addon.waits (5) repeats");
assert.deepEqual(
  after.seen,
  { ...after.seen, status: 429, sends: 3, fences: 2 },
  "one send and two repeats, each after the fence",
);
assert.ok(after.seen.elapsedMs >= 2 * CHANGES["addon.fallback"], "each wait is the new fallback");
assert.ok(after.seen.elapsedMs < before.seen.elapsedMs, "the shorter fallback shortens the waits");
console.log(
  "model:single-source passed: one model edit reached the generated add-on policy and the job bridge.",
);
