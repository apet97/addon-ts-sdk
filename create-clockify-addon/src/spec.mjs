import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { format } from "prettier";
import { compileSpec, targets } from "./compile.mjs";
import { decisionsOf, summarizeDecisions } from "./decisions.mjs";
import { envExample, isEnvExample } from "./outside.mjs";
import {
  dependencyOptions,
  pinnedScripts,
  project,
  settingsFile,
  skillFiles,
} from "./project.mjs";
import { refuse } from "./schema.mjs";

const specName = "addon.spec.json";
const generated = "src/generated/";
const handlers = "src/handlers/";
/** The blocks of a spec that change the text of the files that a project may edit. The text depends on which are there. */
const sample = {
  outside: { sample: { address: { typedBy: "ADMINS" }, sends: ["text"] } },
  variables: { SAMPLE: { type: "text", description: "text" } },
};
const outsideBlocks = [
  {},
  { variables: sample.variables },
  sample,
  {
    outside: {
      sample: { ...sample.outside.sample, variables: sample.variables },
    },
  },
];
const owned = (name) =>
  name.startsWith(generated) ||
  name === "manifest.json" ||
  name === envExample ||
  skillFiles.includes(name);
// The request workflow keeps its request, proposal, approval and invariants in workflow/.
const kept = new Set([".git", ".gitignore", "node_modules", "workflow"]);
const foreignListed = 5;
const ignoreFiles = [".gitignore", ".prettierignore"];
/** Files that hold project content beside generated content. The generator updates its part and keeps the rest. */
const merged = new Set([
  specName,
  "package.json",
  settingsFile,
  ...ignoreFiles,
]);

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    refuse(
      "E_SPEC_SCHEMA",
      path,
      error instanceof SyntaxError ? "Invalid JSON." : error.message,
    );
  }
}

/** The request that the workflow stored beside a spec, if there is one. */
async function requestOf(directory) {
  try {
    return await readFile(join(directory, "workflow/request.md"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function load({ spec, directory, operations }) {
  const input = typeof spec === "string" ? resolve(spec) : undefined;
  const target = resolve(directory ?? (input ? dirname(input) : "."));
  const file =
    input ?? (spec === undefined ? join(target, specName) : undefined);
  const plan = compileSpec(file ? await readJson(file) : spec, {
    directory: target,
    operations,
    source: file && dirname(file),
  });
  const result = {
    directory: target,
    manifest: plan.manifest,
    scopes: plan.metadata.scopes,
    // A project of the request workflow also has the words of its request, which raise questions too.
    decisions: summarizeDecisions(
      decisionsOf(plan.spec, plan.slots, file && (await requestOf(target))),
    ),
    handlers: plan.slots
      .filter((slot) => !slot.start)
      .map(({ id }) => handlers + id + ".ts"),
  };
  return { directory: target, file, plan, result };
}

async function files(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function handlerFiles(directory, expected) {
  const entries = await files(join(directory, handlers));
  for (const name of expected) {
    const base = name.slice(handlers.length);
    const match = entries.find(
      (entry) =>
        entry.name !== base && entry.name.toLowerCase() === base.toLowerCase(),
    );
    if (match)
      refuse(
        "E_SPEC_TARGET",
        handlers + match.name,
        `The spec renames this handler to ${base} by letter case only. Rename the file through a temporary name, update its handler ID, then regenerate.`,
      );
  }
  return entries;
}

async function inspect({ directory, result }) {
  for (const name of ["src", handlers, generated])
    await exists(resolve(directory, name), true);
  const expected = new Set(result.handlers);
  const found = new Set();
  const unused = [];
  for (const entry of await handlerFiles(directory, expected)) {
    const name = handlers + entry.name;
    if (entry.isDirectory()) unused.push(name + "/");
    else if (expected.has(name)) found.add(name);
    else if (name.endsWith(".ts")) unused.push(name);
    await exists(join(directory, name), entry.isDirectory());
  }
  const missing = [...expected].filter((name) => !found.has(name));
  if (missing.length)
    refuse(
      "E_MISSING_HANDLER",
      missing.join(", "),
      "Run the generator to create the missing handlers.",
    );
  if (unused.length)
    refuse(
      "E_UNUSED_HANDLER",
      unused.join(", "),
      "No slot uses these files. Move shared code to src/lib, or delete the file.",
    );
}

async function formatted(name, source) {
  if (!/\.(?:mjs|ts|json|md)$/.test(name)) return source;
  return format(source, { filepath: name });
}

async function drift(directory, expected) {
  const stale = [];
  for (const entry of await files(join(directory, generated))) {
    const name = generated + entry.name;
    if (entry.isDirectory())
      refuse(
        "E_SPEC_TARGET",
        name,
        "The generator owns src/generated. Move this folder to src/lib.",
      );
    if (!Object.hasOwn(expected, name)) stale.push(name);
  }
  const example = join(directory, envExample);
  if (
    !Object.hasOwn(expected, envExample) &&
    (await exists(example)) &&
    isEnvExample(await readFile(example, "utf8"))
  )
    stale.push(envExample);
  return stale;
}

export async function doctorAddonSpec(options = {}) {
  const target = await load(options);
  if (options.directory || typeof options.spec !== "object")
    await inspect(target);
  return target.result;
}

export async function checkGeneratedAddon(options = {}) {
  const target = await load({ ...options, operations: undefined });
  const { directory, plan, result } = target;
  await inspect(target);
  const expected = project(plan, {});
  const changed = await drift(directory, expected);
  for (const [name, source] of Object.entries(expected)) {
    if (name.startsWith(handlers)) continue;
    const file = join(directory, name);
    if (
      !(await exists(file)) ||
      (owned(name) &&
        (await readFile(file, "utf8")) !== (await formatted(name, source)))
    )
      changed.push(name);
  }
  // The project owns the rest of package.json and of the Claude settings. The generator owns these parts.
  if (!changed.includes("package.json")) {
    const { scripts } = JSON.parse(expected["package.json"]);
    const current = (await readJson(join(directory, "package.json"))).scripts;
    for (const name of pinnedScripts(scripts))
      if (current?.[name] !== scripts[name])
        changed.push(`package.json script ${name}`);
  }
  if (
    !changed.includes(settingsFile) &&
    !isDeepStrictEqual(
      (await readJson(join(directory, settingsFile))).hooks?.Stop,
      JSON.parse(expected[settingsFile]).hooks.Stop,
    )
  )
    changed.push(`${settingsFile} Stop hook`);
  if (changed.length)
    refuse(
      "E_GENERATED_DRIFT",
      changed.join(", "),
      "Run create-clockify-addon --regenerate (npm run regenerate) to restore what the generator writes for this spec.",
    );
  return result;
}

async function exists(path, directory = false) {
  const stat = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return false;
  if (directory ? !stat.isDirectory() : !stat.isFile())
    refuse(
      "E_SPEC_TARGET",
      path,
      "Expected a regular project path without symbolic links.",
    );
  return true;
}

async function write(path, content, replace) {
  await mkdir(dirname(path), { recursive: true });
  if (!replace) return writeFile(path, content, { flag: "wx" });
  const temp = path + "." + crypto.randomUUID();
  try {
    await writeFile(temp, content, { flag: "wx" });
    await rename(temp, path);
  } catch (error) {
    if (error.code !== "EEXIST") await unlink(temp).catch(() => {});
    throw error;
  }
}

function marker(value) {
  if (value === undefined) return;
  const { runtime, store, once, name, generated, ...rest } = value ?? {};
  if (
    !Object.hasOwn(targets, runtime) ||
    !targets[runtime].includes(store) ||
    typeof once !== "boolean" ||
    typeof name !== "string" ||
    (generated !== undefined &&
      !(
        typeof generated === "object" &&
        generated !== null &&
        Object.values(generated).every(
          (keys) =>
            Array.isArray(keys) && keys.every((key) => typeof key === "string"),
        )
      )) ||
    Object.keys(rest).length
  )
    refuse(
      "E_SPEC_TARGET",
      "package.json",
      "The clockifyAddon field is not a generator marker. Choose an empty directory.",
    );
  return value;
}

/** An ignore file of the project, then each generated line that it lacks. */
function mergeLines(text, source) {
  const lines = text.split("\n");
  const missing = source
    .split("\n")
    .filter((line) => line && !lines.includes(line));
  if (!missing.length) return text;
  const end = text && !text.endsWith("\n") ? "\n" : "";
  return text + end + missing.join("\n") + "\n";
}

function mergePackage(current, next, previous, forced) {
  const result = { ...current, clockifyAddon: next.clockifyAddon };
  if (current.name === previous.name) result.name = next.name;
  const { generated } = current.clockifyAddon;
  const pinned = new Set(pinnedScripts(next.scripts));
  for (const field of [
    "scripts",
    "dependencies",
    "devDependencies",
    "engines",
  ]) {
    const values = { ...current[field] };
    const written = new Set(
      generated ? generated[field] : Object.keys(previous[field] ?? {}),
    );
    for (const [key, value] of Object.entries(previous[field] ?? {}))
      if (values[key] === value && !next[field]?.[key]) delete values[key];
    for (const [key, value] of Object.entries(next[field] ?? {}))
      if (
        forced.has(key) ||
        (field === "scripts" && pinned.has(key)) ||
        (values[key] === undefined
          ? !written.has(key)
          : values[key] === previous[field]?.[key])
      )
        values[key] = value;
    if (Object.keys(values).length) result[field] = values;
    else delete result[field];
  }
  return JSON.stringify(result);
}

async function foreign(directory, output, file, prefix = "") {
  const found = [];
  for (const entry of await files(join(directory, prefix))) {
    const name = prefix + entry.name;
    if (!prefix && kept.has(name)) continue;
    if (entry.isDirectory())
      found.push(...(await foreign(directory, output, file, name + "/")));
    else if (
      join(directory, name) !== file &&
      (!Object.hasOwn(output, name) ||
        (await readFile(join(directory, name), "utf8")) !==
          (await formatted(name, output[name])))
    )
      found.push(name);
  }
  return found;
}

function listed(paths) {
  const named = paths.sort().slice(0, foreignListed);
  const rest = paths.length - named.length;
  return named.join(", ") + (rest ? ` and ${rest} more` : "");
}

export async function generateFromSpec(options = {}) {
  for (const option of Object.keys(dependencyOptions))
    if (
      options[option] !== undefined &&
      (typeof options[option] !== "string" || !options[option].trim())
    )
      refuse("E_SPEC_SCHEMA", option, "Supply a nonempty dependency spec.");
  const { directory, file, plan, result } = await load({
    ...options,
    operations: undefined,
  });
  const at = (name) => join(directory, name);
  if (
    file &&
    file !== at(specName) &&
    !relative(directory, file).startsWith("..")
  )
    refuse(
      "E_SPEC_TARGET",
      file,
      "Name the spec addon.spec.json or keep it outside the project.",
    );
  const output = project(plan, options);
  const directories = new Set([directory]);
  for (const name of Object.keys(output)) {
    for (let path = dirname(at(name)); path !== directory; path = dirname(path))
      directories.add(path);
  }
  for (const path of [...directories].sort()) await exists(path, true);
  await handlerFiles(directory, result.handlers);
  const current =
    (await exists(at("package.json"))) && (await readJson(at("package.json")));
  const before = marker(current ? current.clockifyAddon : undefined);
  if (before && !(await exists(at(specName))))
    refuse(
      "E_SPEC_TARGET",
      at(specName),
      "The project has no addon.spec.json. Restore it, then regenerate.",
    );
  if (!before) {
    const found = await foreign(directory, output, file);
    if (found.length)
      refuse(
        "E_SPEC_TARGET",
        directory,
        `Choose an empty directory or an existing spec project, or move ${listed(found)}.`,
      );
  }
  const remove = await drift(directory, output);
  const previous = before && project(plan, {}, before);
  // The first or last outside service or operator variable changes the generated tests and AGENTS.md. A file that is
  // still the text for a spec with another set of them follows.
  const others = before
    ? outsideBlocks.map((block) =>
        project(
          {
            ...plan,
            spec: {
              ...plan.spec,
              outside: undefined,
              variables: undefined,
              ...block,
            },
          },
          {},
        ),
      )
    : [];
  const follows = async (name) => {
    const texts = new Set(others.map((other) => other[name]));
    texts.delete(output[name]);
    texts.delete(undefined);
    if (!texts.size) return false;
    const text = await readFile(at(name), "utf8");
    for (const other of texts)
      if (text === (await formatted(name, other))) return true;
    return false;
  };
  if (
    output[envExample] &&
    (await exists(at(envExample))) &&
    !isEnvExample(await readFile(at(envExample), "utf8"))
  )
    refuse(
      "E_SPEC_TARGET",
      envExample,
      "This file is your own, and the generator writes one with this name. Declare its variables in `variables` in addon.spec.json, then delete or rename the file.",
    );
  const switched =
    before &&
    (before.runtime !== plan.spec.runtime || before.store !== plan.spec.store);
  if (switched && previous["wrangler.toml"] && !output["wrangler.toml"])
    remove.push("wrangler.toml");
  const forced = new Set(
    Object.entries(dependencyOptions)
      .filter(([option]) => options[option] !== undefined)
      .map(([, name]) => name),
  );
  const pending = [];
  for (const [name, source] of Object.entries(output)) {
    const present = await exists(at(name));
    let next = source;
    if (present && name === "package.json") {
      next = mergePackage(
        current,
        JSON.parse(source),
        JSON.parse(previous[name]),
        forced,
      );
    } else if (present && name === settingsFile) {
      const settings = await readJson(at(name));
      const { Stop } = JSON.parse(source).hooks;
      next = JSON.stringify({
        ...settings,
        hooks: { ...settings.hooks, Stop },
      });
    } else if (present && ignoreFiles.includes(name)) {
      next = mergeLines(await readFile(at(name), "utf8"), source);
    } else if (
      present &&
      !owned(name) &&
      name !== specName &&
      (name.startsWith(handlers) || !previous || previous[name] === source) &&
      !(await follows(name))
    )
      continue;
    const content = await formatted(name, next);
    const text = present && (await readFile(at(name), "utf8"));
    if (text === content) continue;
    if (present && !owned(name) && !merged.has(name) && !(await follows(name)))
      if (!previous[name] || text !== (await formatted(name, previous[name]))) {
        if (!switched) continue;
        refuse(
          "E_SPEC_TARGET",
          name,
          "This file has local changes. Keep a copy before switching targets.",
        );
      }
    pending.push({ name, content, present });
  }
  for (const name of remove)
    if (
      name === "wrangler.toml" &&
      (await exists(at(name))) &&
      (await readFile(at(name), "utf8")) !== previous[name]
    )
      refuse(
        "E_SPEC_TARGET",
        name,
        "Keep your Worker configuration before switching targets.",
      );
  const ordered = [
    ...pending.filter(({ name }) => name !== "package.json"),
    ...remove,
    ...pending.filter(({ name }) => name === "package.json"),
  ];
  for (const item of ordered)
    if (typeof item !== "string")
      await write(at(item.name), item.content, item.present);
    else
      await unlink(at(item)).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
  return result;
}
