import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { format } from "prettier";
import { compileSpec } from "./compile.mjs";
import { project } from "./project.mjs";
import { refuse } from "./schema.mjs";

const specName = "addon.spec.json";
const generated = "src/generated/";
const handlers = "src/handlers/";
const owned = (name) => name.startsWith(generated) || name === "manifest.json";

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

async function load(options) {
  const input =
    typeof options.spec === "string" ? options.spec : options.specFile;
  const directory = resolve(
    options.directory ?? (input ? dirname(input) : "."),
  );
  const file = input ? resolve(input) : join(directory, specName);
  const spec =
    input || options.spec === undefined ? await readJson(file) : options.spec;
  const plan = compileSpec(spec, { directory, operations: options.operations });
  const result = {
    directory,
    manifest: plan.manifest,
    scopes: plan.metadata.scopes,
    handlers: plan.slots.map(({ id }) => handlers + id + ".ts"),
  };
  return { directory, file, plan, result };
}

async function files(path) {
  try {
    return await readdir(path);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function inspect({ directory, result }) {
  for (const name of ["src", handlers, generated])
    await exists(resolve(directory, name), true);
  const expected = new Set(result.handlers);
  const found = new Set(
    (await files(join(directory, handlers)))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => handlers + f),
  );
  for (const name of found) await exists(join(directory, name));
  const missing = [...expected].filter((name) => !found.has(name));
  const unused = [...found].filter((name) => !expected.has(name));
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
      "No slot uses these handlers. Review them before removing them.",
    );
}

async function formatted(name, source) {
  if (!/\.(?:mjs|ts|json|md)$/.test(name)) return source;
  return format(source, { filepath: name });
}

async function drift(directory, expected) {
  const names = (await files(join(directory, generated))).map(
    (f) => generated + f,
  );
  return names.filter((name) => !Object.hasOwn(expected, name));
}

export async function doctorAddonSpec(options = {}) {
  const target = await load(options);
  if (options.directory || !options.spec || typeof options.spec === "string")
    await inspect(target);
  return target.result;
}

export async function checkGeneratedAddon(options = {}) {
  const target = await load(options);
  const { directory, plan, result } = target;
  await inspect(target);
  const expected = project(plan, options);
  const changed = await drift(directory, expected);
  for (const [name, source] of Object.entries(expected)) {
    if (!owned(name)) continue;
    const file = join(directory, name);
    if (
      !(await exists(file)) ||
      (await readFile(file, "utf8")) !== (await formatted(name, source))
    )
      changed.push(name);
  }
  if (changed.length)
    refuse(
      "E_GENERATED_DRIFT",
      changed.join(", "),
      "Run the generator to restore the files for this spec.",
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

function mergePackage(current, next, previous) {
  const result = { ...current, clockifyAddon: next.clockifyAddon };
  for (const field of [
    "scripts",
    "dependencies",
    "devDependencies",
    "engines",
  ]) {
    const values = { ...current[field] };
    for (const [key, value] of Object.entries(previous[field] ?? {}))
      if (values[key] === value && !next[field]?.[key]) delete values[key];
    for (const [key, value] of Object.entries(next[field] ?? {}))
      if (values[key] === undefined || values[key] === previous[field]?.[key])
        values[key] = value;
    if (Object.keys(values).length) result[field] = values;
    else delete result[field];
  }
  return JSON.stringify(result);
}

export async function generateFromSpec(options = {}) {
  const { directory, file, plan, result } = await load(options);
  const at = (name) => join(directory, name);
  const output = project(plan, options);
  const directories = new Set([directory]);
  for (const name of Object.keys(output)) {
    for (let path = dirname(at(name)); path !== directory; path = dirname(path))
      directories.add(path);
  }
  for (const path of [...directories].sort()) await exists(path, true);
  const current =
    (await exists(at("package.json"))) && (await readJson(at("package.json")));
  const before = current?.clockifyAddon;
  if (!before) {
    const foreign = (await files(directory)).filter(
      (entry) =>
        ![".git", ".gitignore", "node_modules"].includes(entry) &&
        at(entry) !== file,
    );
    if (foreign.length)
      refuse(
        "E_SPEC_TARGET",
        directory,
        "Choose an empty directory or an existing spec project.",
      );
  }
  const remove = await drift(directory, output);
  const previous = before && project(plan, options, before);
  const changedTarget =
    before &&
    (before.runtime !== plan.spec.runtime || before.store !== plan.spec.store);
  if (
    changedTarget &&
    previous["wrangler.toml"] &&
    !output["wrangler.toml"] &&
    (await exists(at("wrangler.toml")))
  )
    remove.push("wrangler.toml");
  const pending = [];
  for (const [name, source] of Object.entries(output)) {
    const present = await exists(at(name));
    let next = source;
    if (present && name === "package.json") {
      next = mergePackage(
        current,
        JSON.parse(source),
        JSON.parse(previous[name]),
      );
      if (JSON.stringify(current) === next) continue;
    } else if (present && !owned(name) && name !== specName) {
      if (
        !changedTarget ||
        name.startsWith(handlers) ||
        previous[name] === source
      )
        continue;
      if (
        !previous[name] ||
        (await readFile(at(name), "utf8")) !==
          (await formatted(name, previous[name]))
      )
        refuse(
          "E_SPEC_TARGET",
          name,
          "This file has local changes. Keep a copy before switching targets.",
        );
    }
    const content = await formatted(name, next);
    if (!present || (await readFile(at(name), "utf8")) !== content)
      pending.push({ name, content, present });
  }
  for (const name of remove) {
    await exists(at(name));
    if (
      name === "wrangler.toml" &&
      (await readFile(at(name), "utf8")) !== previous[name]
    )
      refuse(
        "E_SPEC_TARGET",
        name,
        "Keep your Worker configuration before switching targets.",
      );
  }
  for (const { name, content, present } of pending)
    await write(at(name), content, present);
  for (const name of remove) await unlink(at(name));
  return result;
}
