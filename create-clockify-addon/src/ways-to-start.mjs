import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { shapes } from "./shapes.mjs";
import { listed } from "./text.mjs";

/** The options of the creator before 2.0 whose answers stand in the spec now. */
const inSpec = {
  runtime: '"runtime" there',
  features:
    "each page, webhook and lifecycle handler that the spec declares there",
  "schema-version": '"schemaVersion" there',
  plan: '"minimalSubscriptionPlan" there',
};

const quoted = (path) => JSON.stringify(path).replace(/^"([\w./-]+)"$/, "$1");

/**
 * How to start from a shape with the request of a project that exists. A checkout of the kit starts projects with a
 * script of its own, which links the packages: the ones on npm can be of another version.
 */
export function shapeStart(
  directory,
  root = resolve(import.meta.dirname, "../.."),
) {
  const options = `<new directory> --shape <shape> --request @${quoted(join(directory, "workflow/request.md"))}`;
  return existsSync(join(root, "scripts/local-new.mjs"))
    ? `To start from a shape, run this in ${root}: npm run local:new -- ${options}`
    : `To start from a shape, run npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ${options}`;
}

/** What the command prints for a new directory when no option says how to start. It makes nothing then. */
export function waysToStart(directory, options) {
  const command = `create-clockify-addon ${quoted(directory)}`;
  const request = '--request "<what the add-on should do>"';
  const moved = Object.keys(inSpec).filter((name) => options.includes(name));
  return [
    "Nothing was made. A project starts in one of two ways:",
    "",
    `1. ${command} --shape <shape> ${request}`,
    "   A working add-on of one kind, with its tests. Take it when the request is of one of these kinds:",
    ...shapes.map(({ name, take, leave }) => `   ${name}: ${take} ${leave}`),
    "",
    `2. ${command} ${request}`,
    "   A starter spec for every other request.",
    ...(moved.length
      ? [
          "",
          `addon.spec.json holds what ${listed(moved.map((name) => "--" + name))} set${moved.length === 1 ? "s" : ""} before: ${moved.map((name) => `--${name} is ${inSpec[name]}`).join(", ")}. Start in one of the two ways, then set it.`,
        ]
      : []),
    "",
    "create-clockify-addon --help lists every option.",
  ].join("\n");
}
