import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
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
});
