import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { policy as sdkPolicy } from "@apet97/clockify115-sdk/behavior";
import { policy } from "../src/generated/behavior-policy";

const require = createRequire(import.meta.url);

describe("the add-on policy subset", () => {
  it("equals the paired SDK's generated policy, value for value", () => {
    expect(policy.addon).toEqual(sdkPolicy.addon);
    expect(policy.errors.rateStatus).toEqual(sdkPolicy.errors.rateStatus);
    expect(policy.lag).toEqual({
      uncertainCreate: sdkPolicy.lag.uncertainCreate,
      absence: sdkPolicy.lag.absence,
    });
    expect(policy.paging).toEqual({ cap: sdkPolicy.paging.cap });
    expect(Object.isFrozen(policy.addon)).toBe(true);
  });

  it("is the generator's output for the paired model, not a hand-kept copy", async () => {
    const { render } = (await import("../scripts/generate-behavior-policy.mjs")) as {
      render: (bundle: unknown) => string;
    };
    const bundle = JSON.parse(
      readFileSync(require.resolve("@apet97/clockify115-sdk/behavior-model.json"), "utf8"),
    );
    expect(
      readFileSync(new URL("../src/generated/behavior-policy.ts", import.meta.url), "utf8"),
    ).toBe(render(bundle));
  });

  it("brings a changed value of the paired model to the job bridge without an edit by hand", async () => {
    const { render } = (await import("../scripts/generate-behavior-policy.mjs")) as {
      render: (bundle: unknown) => string;
    };
    const model = JSON.parse(
      readFileSync(require.resolve("@apet97/clockify115-sdk/behavior-model.json"), "utf8"),
    ) as { policies: { policies: { id: string; value: unknown }[] } };
    for (const [id, value] of [
      ["addon.waits", 2],
      ["addon.fallback", 25],
    ] as const) {
      const changed = model.policies.policies.find((entry) => entry.id === id);
      expect(changed, id).toBeDefined();
      changed!.value = value;
    }
    const folder = await mkdtemp(join(tmpdir(), "behavior-policy-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const generated = join(folder, "behavior-policy.ts");
    await writeFile(generated, render(model));
    vi.resetModules();
    vi.doMock("../src/generated/behavior-policy", () => import(generated));
    onTestFinished(() => {
      vi.doUnmock("../src/generated/behavior-policy");
      vi.resetModules();
      vi.restoreAllMocks();
    });

    const bridge = await import("../src/clockify115");
    const { ADDON_SCOPE_OPERATIONS: operations } =
      await import("@apet97/clockify115-sdk/addon-scopes");
    const workspaceId = "a12345678901234567890123";
    const origins = bridge.serviceOrigins({
      backendUrl: "https://api.clockify.me/api",
      reportsUrl: "https://reports.api.clockify.me",
      ptoUrl: "https://pto.api.clockify.me",
      workspaceId,
      parentOrigin: "https://app.clockify.me",
    });
    const scopeGuard = bridge.compileManifestScopeGuard({
      operations,
      scopes: ["PROJECT_READ"],
      allowedOperations: ["projects.get"],
    });
    const fetch = vi.fn(async () => new Response("{}", { status: 429 }));
    const repeatFence = vi.fn(async () => {});
    const send = bridge.createBridgeGuard({ workspaceId, origins, scopeGuard, fetch, repeatFence });
    const timer = vi.spyOn(globalThis, "setTimeout");
    const response = await send(
      `${origins.api}/workspaces/${workspaceId}/projects/B12345678901234567890123`,
    );
    expect(response.status).toBe(429);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(repeatFence).toHaveBeenCalledTimes(2);
    expect(timer.mock.calls.map(([, wait]) => wait)).toEqual([25, 25]);
  });
});
