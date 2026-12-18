import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { validateClockifyMarketplaceRules } from "@apet97/clockify-addon-sdk";
import { manifest } from "./manifest.ts";

const schema = JSON.parse(
  readFileSync(
    new URL(
      "../../addon-sdk/schemas/clockify-manifests/1.6.json",
      import.meta.url,
    ),
    "utf8",
  ),
).definitions;

test("the development add-on covers the entire 1.6 surface within the event limit", () => {
  const a = manifest("original");
  assert.equal(a.schemaVersion, "1.6");
  assert.equal(a.baseUrl, "https://es-addon.wrongendpoint.com");
  assert.equal(a.scopes.length, 30);
  assert.deepEqual([...a.scopes].sort(), schema.scope.enum.toSorted());
  assert.deepEqual(
    a.components.map((c) => c.type).sort(),
    schema.component.properties.type.enum.toSorted(),
  );
  assert.deepEqual(
    a.lifecycle.map((l) => l.type).sort(),
    schema.lifecycle.properties.type.enum.toSorted(),
  );
  assert.ok(a.settings.tabs[0].settings.length);
  const required = [
    "NEW_TIME_ENTRY",
    "TIME_ENTRY_UPDATED",
    "TIME_ENTRY_DELETED",
    "TIME_ENTRY_RESTORED",
    "TIME_ENTRY_SPLIT",
    "NEW_TIMER_STARTED",
    "TIMER_STOPPED",
    "NEW_APPROVAL_REQUEST",
    "APPROVAL_REQUEST_STATUS_UPDATED",
    "BILLABLE_RATE_UPDATED",
    "COST_RATE_UPDATED",
    ...["PROJECT", "CLIENT", "TASK"].flatMap((entity) => [
      "NEW_" + entity,
      entity + "_UPDATED",
      entity + "_DELETED",
    ]),
  ];
  assert.deepEqual(a.webhooks.map((w) => w.event).sort(), required.sort());
  const paths = [...a.components, ...a.lifecycle, ...a.webhooks].map(
    (r) => r.path,
  );
  assert.equal(new Set(paths).size, 35);
  assert.deepEqual(validateClockifyMarketplaceRules(a), { ok: true, value: a });
  const tooMany = {
    ...a,
    webhooks: [...a.webhooks, { event: "NEW_TAG", path: "/overflow" }],
  };
  const result = validateClockifyMarketplaceRules(tooMany);
  assert.ok(!result.ok);
  assert.ok(
    result.issues.some(
      (issue) =>
        issue.instancePath === "/webhooks" && issue.keyword === "maxItems",
    ),
  );
});

test("the upgrade observation changes only the visible sidebar label", () => {
  const a = manifest("original");
  const b = manifest("revision");
  assert.deepEqual(validateClockifyMarketplaceRules(b), { ok: true, value: b });
  const sidebar = a.components.find((c) => c.type === "sidebar")!;
  assert.equal(sidebar.label, "Platform checks");
  assert.deepEqual(b, {
    ...a,
    components: a.components.map((c) =>
      c === sidebar ? { ...c, label: "Platform checks B" } : c,
    ),
  });
  assert.deepEqual(manifest("original"), a);
});
