import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toMethodName, toClassName } from "../scripts/naming";

describe("published generator names", () => {
  const realSurface: ReadonlyArray<readonly [string, string]> = [
    ["on_NEW_TIME_ENTRY", "onNewTimeEntry"],
    ["on_TIME_OFF_REQUEST_WITHDRAWN", "onTimeOffRequestWithdrawn"],
    ["on_TIME_OFF_REQUEST_STARTED", "onTimeOffRequestStarted"],
    ["timeentries.action.uiblocks", "timeentriesActionUiblocks"],
    ["as_USER_DROPDOWN_MULTIPLE", "asUserDropdownMultiple"],
    ["allow_ADMINS", "allowAdmins"],
    ["as_DROPDOWN_SINGLE", "asDropdownSingle"],
    ["require_BASIC_plan", "requireBasicPlan"],
    ["timeoff.tab", "timeoffTab"],
    ["invoices.action", "invoicesAction"],
    ["baseUrl", "baseUrl"],
    ["readOnly", "readOnly"],
    ["minimalSubscriptionPlan", "minimalSubscriptionPlan"],
  ];
  for (const [input, expected] of realSurface) {
    it(`toMethodName(${JSON.stringify(input)}) === ${JSON.stringify(expected)}`, () => {
      expect(toMethodName(input)).toBe(expected);
    });
  }

  const leadingCapitals: ReadonlyArray<readonly [string, string]> = [
    ["Name", "Name"],
    ["Éclair", "Éclair"],
    ["XMLParser", "XMLParser"],
    ["Foo", "Foo"],
    ["NewProject", "NewProject"],
    ["Standard", "Standard"],
  ];
  for (const [input, expected] of leadingCapitals) {
    it(`preserves published casing: toMethodName(${JSON.stringify(input)}) === ${JSON.stringify(expected)}`, () => {
      expect(toMethodName(input)).toBe(expected);
    });
  }

  const classNames: ReadonlyArray<readonly [string, string]> = [
    ["Clockify_scope", "ClockifyScope"],
    ["Clockify_minimalSubscriptionPlan", "ClockifyMinimalSubscriptionPlan"],
    ["Clockify_lifecycleEvent", "ClockifyLifecycleEvent"],
    ["Clockify_settingsTab", "ClockifySettingsTab"],
  ];
  for (const [input, expected] of classNames) {
    it(`toClassName(${JSON.stringify(input)}) === ${JSON.stringify(expected)}`, () => {
      expect(toClassName(input)).toBe(expected);
    });
  }

  it("committed webhook helpers in generated/v1_4.ts match toMethodName('on_' + EVENT)", () => {
    const generated = readFileSync(
      join(process.cwd(), "src", "clockify", "generated", "v1_4.ts"),
      "utf-8",
    );
    const events = [
      "NEW_PROJECT",
      "NEW_TIME_ENTRY",
      "TIME_OFF_REQUEST_WITHDRAWN",
      "APPROVAL_REQUEST_STATUS_UPDATED",
      "BALANCE_UPDATED",
    ];
    for (const event of events) {
      const method = toMethodName("on_" + event);
      expect(generated).toContain(`${method}(): ClockifyWebhookBuilder_path;`);
    }
  });
});
