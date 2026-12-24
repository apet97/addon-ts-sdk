import { peopleDropdownAdvice } from "./setting-advice.mjs";
import schema from "../addon.spec.schema.json" with { type: "json" };

export class AddonSpecError extends Error {
  constructor(code, item, reason) {
    super(`${code} ${item} — ${reason}`);
    this.name = "AddonSpecError";
    this.code = code;
    this.item = item;
    this.reason = reason;
  }
}

export function refuse(code, item, reason) {
  throw new AddonSpecError(code, item, reason);
}

/** Whether a text gives a reason: it has a letter or a digit, and is not the `<…>` placeholder of an advice, copied as it is. */
export const givesReason = (text) =>
  /[\p{L}\p{N}]/u.test(text) && !/^\s*<[^<>]*>\s*$/.test(text);

const types = {
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  integer: Number.isInteger,
  number: Number.isFinite,
  null: (value) => value === null,
  array: Array.isArray,
  object: (value) =>
    value !== null &&
    typeof value === "object" &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)),
};

function branchMatch(choice, value) {
  const rule = choice.$ref
    ? schema.definitions[choice.$ref.split("/").at(-1)]
    : choice;
  if (!types[rule.type](value)) return 0;
  let matches = 1;
  for (const [key, field] of Object.entries(rule.properties ?? {})) {
    if (!Object.hasOwn(value, key)) continue;
    if (field.const !== undefined && field.const !== value[key]) return 0;
    matches++;
  }
  return matches;
}

function issue(rule, value, path) {
  const invalid = (reason, item = path) =>
    new AddonSpecError("E_SPEC_SCHEMA", item, reason);
  if (rule === false) return invalid("This field is not allowed here.");
  if (rule.$ref) {
    const name = rule.$ref.split("/").at(-1);
    const error = issue(schema.definitions[name], value, path);
    if (error && name === "event" && typeof value === "string")
      return new AddonSpecError(
        "E_WEBHOOK_EVENT_UNKNOWN",
        path,
        `Unknown webhook event ${value}.`,
      );
    return error;
  }
  if (rule.anyOf) {
    let best;
    let bestScore = -1;
    for (const choice of rule.anyOf) {
      const error = issue(choice, value, path);
      if (!error) return;
      const score = branchMatch(choice, value);
      if (score > bestScore) {
        best = error;
        bestScore = score;
      }
    }
    return best;
  }
  if (rule.type && !types[rule.type](value))
    return invalid(`Expected ${rule.type}.`);
  if ("const" in rule && value !== rule.const)
    return invalid(`Expected ${rule.const}.`);
  if (rule.enum && !rule.enum.includes(value))
    return invalid(`Expected one of ${rule.enum.join(", ")}.`);
  if (typeof value === "string") {
    if (rule.pattern && !new RegExp(rule.pattern, "u").test(value))
      return invalid(`Invalid text or path ${JSON.stringify(value)}.`);
    if (
      rule.maxLength &&
      ([...value].length < (rule.minLength ?? 0) ||
        [...value].length > rule.maxLength)
    )
      return invalid(
        `Expected ${rule.minLength ?? 1} to ${rule.maxLength} characters.`,
      );
  }
  if (
    typeof value === "number" &&
    (value < rule.minimum || value > rule.maximum)
  )
    return invalid(
      `Expected a number from ${rule.minimum} to ${rule.maximum}.`,
    );
  if (Array.isArray(value) && rule.items) {
    if (value.length < rule.minItems) return invalid("Supply a nonempty list.");
    if (value.length > rule.maxItems)
      return invalid(`At most ${rule.maxItems} items are allowed.`);
    if (rule.uniqueItems && new Set(value).size !== value.length)
      return invalid("Each item must be unique.");
    for (const [i, item] of value.entries()) {
      const error = issue(rule.items, item, `${path}[${i}]`);
      if (error) return error;
    }
  }
  if (types.object(value)) {
    if (Object.keys(value).length > rule.maxProperties)
      return invalid(`At most ${rule.maxProperties} entries are allowed.`);
    const required = new Set(rule.required);
    for (const [key, keys] of Object.entries(rule.dependencies ?? {}))
      if (Object.hasOwn(value, key))
        for (const name of keys) required.add(name);
    for (const key of required)
      if (!Object.hasOwn(value, key))
        return invalid("Missing required field.", path + "." + key);
    for (const [key, field] of Object.entries(value)) {
      const item = path + "." + key;
      const misnamed =
        rule.propertyNames && issue(rule.propertyNames, key, item);
      if (misnamed) return misnamed;
      const shape =
        rule.properties && Object.hasOwn(rule.properties, key)
          ? rule.properties[key]
          : Object.entries(rule.patternProperties ?? {}).find(([pattern]) =>
              new RegExp(pattern, "u").test(key),
            )?.[1];
      if (shape === undefined) {
        if (rule.additionalProperties !== false) continue;
        for (const [id, { code, reason, advice }] of Object.entries(clientless))
          if (item === `$.${id}.uses`)
            return new AddonSpecError(code, item, `${reason} ${advice}`.trim());
        if (/\.body\.[^.]+:clear$/.test(item))
          return invalid(
            "A body cannot declare the box that clears a secret. Leave body out of this action: parseForm with the secret field then reads the new secret and the box.",
            item,
          );
        const patterns = Object.keys(rule.patternProperties ?? {});
        return invalid(
          patterns.length
            ? `The ID must match ${patterns.join(" or ")}.`
            : "Unknown field.",
          item,
        );
      }
      const error = issue(shape, field, item);
      if (error) return error;
    }
  }
  for (const part of rule.allOf ?? []) {
    const error = issue(part, value, path);
    if (error) return error;
  }
  if (rule.if) {
    const branch = issue(rule.if, value, path) ? rule.else : rule.then;
    if (branch) return issue(branch, value, path);
  }
}

/** The hooks that Clockify calls while the installation token does not work, so that they have no client. */
export const clientless = {
  "lifecycle.installed": {
    code: "E_HANDLER_INSTALL_CLOCKIFY",
    reason:
      "Clockify refuses the new installation token until the add-on has answered INSTALLED, so a call in this hook fails the installation.",
    advice:
      'Remove uses, declare the operations on a job, and start it with "installed": { "start": "<job>" }.',
    callAdvice:
      'Do the work in a job, and start it with "installed": { "start": "<job>" }.',
  },
  "lifecycle.deleted": {
    code: "E_HANDLER_DELETE_CLOCKIFY",
    reason: "DELETED runs after the credentials have been removed.",
    advice: "",
    callAdvice: "Remove the call.",
  },
};

export function validateSpec(spec) {
  const error = issue(schema, spec, "$");
  if (!error) return;
  const advice = peopleDropdownAdvice(spec, error.item);
  if (advice) refuse(error.code, error.item, advice);
  throw error;
}
