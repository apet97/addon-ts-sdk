import { brandClass } from "../shared/brand";
import { assertNever } from "../shared/assert-never";
import type { ClockifyManifest, ClockifyManifestSchemaVersion } from "./clockify-manifest";
import type { ClockifySetting } from "./clockify-models";
import {
  validateManifest1_2,
  validateManifest1_3,
  validateManifest1_4,
  validateManifest1_5,
  validateManifest1_5_1,
  validateManifest1_6,
} from "./generated/manifest-validators";

export interface ClockifyManifestValidationIssue {
  readonly instancePath: string;
  readonly schemaPath: string;
  readonly keyword: string;
  readonly message: string;
}

export type ClockifyManifestValidationResult =
  | { readonly ok: true; readonly value: ClockifyManifest<ClockifyManifestSchemaVersion> }
  | { readonly ok: false; readonly issues: readonly ClockifyManifestValidationIssue[] };

export class ClockifyManifestValidationError extends Error {
  static {
    brandClass(this, "ClockifyManifestValidationError");
  }

  readonly issues: readonly ClockifyManifestValidationIssue[];

  constructor(issues: readonly ClockifyManifestValidationIssue[]) {
    const described = issues.map(({ instancePath, message }) =>
      instancePath ? `${instancePath} ${message}` : message,
    );
    super(`Invalid Clockify manifest: ${described.join("; ")}`);
    this.name = "ClockifyManifestValidationError";
    this.issues = issues;
  }
}

interface GeneratedManifestValidationError {
  readonly instancePath: string;
  readonly schemaPath: string;
  readonly keyword: string;
  readonly message?: string;
}

interface GeneratedManifestValidator {
  (value: unknown): boolean;
  readonly errors?: readonly GeneratedManifestValidationError[] | null;
}

const validatorsByVersion: Readonly<
  Record<ClockifyManifestSchemaVersion, GeneratedManifestValidator>
> = {
  "1.2": validateManifest1_2 as GeneratedManifestValidator,
  "1.3": validateManifest1_3 as GeneratedManifestValidator,
  "1.4": validateManifest1_4 as GeneratedManifestValidator,
  "1.5": validateManifest1_5 as GeneratedManifestValidator,
  "1.5.1": validateManifest1_5_1 as GeneratedManifestValidator,
  "1.6": validateManifest1_6 as GeneratedManifestValidator,
};

function isSchemaVersion(value: unknown): value is ClockifyManifestSchemaVersion {
  return typeof value === "string" && Object.hasOwn(validatorsByVersion, value);
}

function normalizeIssue(error: GeneratedManifestValidationError): ClockifyManifestValidationIssue {
  return {
    instancePath: error.instancePath,
    schemaPath: error.schemaPath,
    keyword: error.keyword,
    message: error.message ?? "schema validation failed",
  };
}

function validateSchema(value: unknown): ClockifyManifestValidationResult {
  if (typeof value !== "object" || value === null || !("schemaVersion" in value)) {
    return {
      ok: false,
      issues: [
        {
          instancePath: "",
          schemaPath: "#/schemaVersion",
          keyword: "required",
          message: "schemaVersion is required",
        },
      ],
    };
  }

  const version = (value as { readonly schemaVersion?: unknown }).schemaVersion;
  if (!isSchemaVersion(version)) {
    return {
      ok: false,
      issues: [
        {
          instancePath: "/schemaVersion",
          schemaPath: "#/schemaVersion",
          keyword: "enum",
          message: "schemaVersion must be one of 1.2, 1.3, 1.4, 1.5, 1.5.1, or 1.6",
        },
      ],
    };
  }

  const validator = validatorsByVersion[version];
  if (validator(value))
    return { ok: true, value: value as ClockifyManifest<ClockifyManifestSchemaVersion> };
  return { ok: false, issues: (validator.errors ?? []).map(normalizeIssue) };
}

export function assertClockifyManifest(
  value: unknown,
): asserts value is ClockifyManifest<ClockifyManifestSchemaVersion> {
  const result = validateClockifyManifest(value);
  if (!result.ok) throw new ClockifyManifestValidationError(result.issues);
}

export { assertClockifyManifest as assertValidClockifyManifest };

function unreadableManifest(): ClockifyManifestValidationResult {
  return {
    ok: false,
    issues: [
      {
        instancePath: "",
        schemaPath: "#",
        keyword: "type",
        message: "Manifest properties must be readable as JSON data",
      },
    ],
  };
}

export function validateClockifyManifest(value: unknown): ClockifyManifestValidationResult {
  try {
    return validateSchema(value);
  } catch {
    return unreadableManifest();
  }
}

function checkManifestRecord(manifest: unknown) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest))
    throw new TypeError("Expected a manifest object");
  const prototype = Object.getPrototypeOf(manifest);
  if (prototype !== null && prototype !== Object.prototype)
    throw new TypeError("Expected a manifest record");
}

export function normalizeClockifyManifestSchemaVersion<T extends Record<string, unknown>>(
  manifest: T,
  schemaVersion: ClockifyManifestSchemaVersion,
): T & { schemaVersion: ClockifyManifestSchemaVersion } {
  checkManifestRecord(manifest);
  if (!isSchemaVersion(schemaVersion)) throw new TypeError("Unsupported manifest schema version");
  if ("schemaVersion" in manifest && manifest.schemaVersion !== schemaVersion) {
    throw new TypeError("Conflicting manifest schemaVersion");
  }
  return { ...manifest, schemaVersion };
}

type ReportIssue = (path: string, keyword: string, message: string) => void;

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

type SettingInput = Omit<ClockifySetting, "value"> & { readonly value?: unknown };

function checkChoices(
  choices: unknown,
  labeled: boolean,
  setting: SettingInput,
  path: string,
  report: ReportIssue,
) {
  const choicePath = path + (labeled ? "/options" : "/allowedValues");
  if (!Array.isArray(choices) || choices.length === 0) {
    report(choicePath, "minItems", "Dropdown settings require at least one option");
    return;
  }
  const allowed = new Set<string>();
  for (const [index, choice] of choices.entries()) {
    if (labeled && !nonBlank(choice?.label)) {
      report(`${choicePath}/${index}/label`, "type", "Option label must be a non-blank string");
    }
    const value = labeled ? choice?.value : choice;
    if (nonBlank(value)) allowed.add(value);
    else
      report(
        `${choicePath}/${index}${labeled ? "/value" : ""}`,
        "type",
        "Option value must be a non-blank string",
      );
  }
  const defaults = Array.isArray(setting.value) ? setting.value : [setting.value];
  if (setting.value !== undefined && defaults.some((value) => !allowed.has(value))) {
    report(path + "/value", "enum", "Dropdown default must match the available options");
  }
}

function checkSetting(setting: SettingInput, path: string, ids: Set<string>, report: ReportIssue) {
  if (ids.has(setting.id))
    report(path + "/id", "unique", "Setting IDs must be unique across tabs and groups");
  ids.add(setting.id);
  const { type, value } = setting;
  if (type === "DROPDOWN_SINGLE" || type === "DROPDOWN_MULTIPLE") {
    if ("options" in setting) checkChoices(setting.options, true, setting, path, report);
    if (!("options" in setting) || setting.allowedValues !== undefined) {
      checkChoices(setting.allowedValues, false, setting, path, report);
    }
  }
  if (value === undefined) return;
  let valid: boolean;
  switch (type) {
    case "CHECKBOX":
      valid = typeof value === "boolean";
      break;
    case "NUMBER":
      valid = Number.isFinite(value);
      break;
    case "USER_DROPDOWN_MULTIPLE":
    case "DROPDOWN_MULTIPLE":
      valid = Array.isArray(value) && value.every((item) => typeof item === "string");
      break;
    case "DROPDOWN_SINGLE":
    case "USER_DROPDOWN_SINGLE":
    case "LINK":
    case "TXT":
      valid = typeof value === "string";
      break;
    default:
      return assertNever(type);
  }
  if (!valid) report(path + "/value", "type", `Default value is incompatible with ${type}`);
}

export function validateClockifyMarketplaceRules(
  manifest: unknown,
): ClockifyManifestValidationResult {
  try {
    const result = validateSchema(manifest);
    if (!result.ok) return result;
    const issues: ClockifyManifestValidationIssue[] = [];
    const report: ReportIssue = (instancePath, keyword, message) => {
      issues.push({ instancePath, schemaPath: "#/marketplace/" + keyword, keyword, message });
    };
    const { webhooks, components, settings } = result.value;
    if (webhooks && webhooks.length > 20)
      report("/webhooks", "maxItems", "At most 20 webhooks are allowed");
    if (components && components.filter((item) => item.type === "sidebar").length > 1) {
      report("/components", "maxItems", "At most one sidebar component is allowed");
    }
    if (settings && typeof settings === "object") {
      const ids = new Set<string>();
      for (const [i, tab] of settings.tabs.entries()) {
        const path = `/settings/tabs/${i}`;
        if (!tab.settings?.length && !tab.groups?.some((group) => group.settings.length)) {
          report(path, "minItems", "A tab must contain at least one setting or a non-empty group");
        }
        tab.settings?.forEach((setting, j) =>
          checkSetting(setting, `${path}/settings/${j}`, ids, report),
        );
        tab.groups?.forEach((group, j) =>
          group.settings.forEach((setting, k) =>
            checkSetting(setting, `${path}/groups/${j}/settings/${k}`, ids, report),
          ),
        );
      }
    }
    return issues.length ? { ok: false, issues } : result;
  } catch {
    return unreadableManifest();
  }
}
