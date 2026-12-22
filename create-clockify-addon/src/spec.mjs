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
import { digest, fingerprint, formatted, sameText } from "./text.mjs";

const specName = "addon.spec.json";
const generated = "src/generated/";
const handlers = "src/handlers/";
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

/** The generated fields of package.json, each with the name of one entry. */
const packageFields = {
  scripts: "script",
  dependencies: "dependency",
  devDependencies: "devDependency",
  engines: "engine",
};
const recordName = "package.json clockifyAddon.generated";

/**
 * The digests of what the generator writes for a plan: each file that it leaves to the project afterwards, and
 * each generated entry of package.json. package.json keeps them in `clockifyAddon.generated`. A later run then
 * knows an old text of the generator from an edited one.
 */
async function digests(plan) {
  const output = project(plan, {});
  const files = {};
  for (const [name, source] of Object.entries(output))
    if (!owned(name) && !merged.has(name) && name !== plan.icon?.file)
      files[name] = await fingerprint(name, await formatted(name, source));
  const pkg = JSON.parse(output["package.json"]);
  const entries = Object.keys(packageFields).map((field) => [
    field,
    Object.fromEntries(
      Object.entries(pkg[field] ?? {}).map(([key, value]) => [
        key,
        digest(value),
      ]),
    ),
  ]);
  return { files, ...Object.fromEntries(entries) };
}

/**
 * Who wrote a text that is not what the generator writes now: an older generator, a person, or unknown when
 * package.json has no record of it.
 */
function author(recorded, current) {
  if (recorded === undefined) return "unknown";
  return recorded === current ? "generator" : "person";
}

/**
 * Each generated package.json entry that differs from what the generator writes now, who wrote it, and whether
 * the project has not heard of the new value. An entry that the project lacks is new in the generator, unless
 * the record has it: then a person removed it, and it stays removed.
 */
function packageChanges(pkg, next, record, forced = new Set()) {
  const pinned = new Set(pinnedScripts(next.scripts));
  const changes = [];
  for (const field of Object.keys(packageFields)) {
    const recorded = record?.[field] ?? {};
    for (const key of new Set([
      ...Object.keys(next[field] ?? {}),
      ...Object.keys(recorded),
    ])) {
      const value = next[field]?.[key];
      const current = pkg[field]?.[key];
      if (current === value) continue;
      let by = "generator";
      if (!forced.has(key) && !(field === "scripts" && pinned.has(key))) {
        if (current !== undefined) by = author(recorded[key], digest(current));
        else if (!record) by = "unknown";
        else if (Object.hasOwn(recorded, key)) by = "person";
      }
      changes.push({
        item: `package.json ${packageFields[field]} ${key}`,
        field,
        key,
        value,
        by,
        missing: current === undefined,
        news:
          value !== undefined &&
          (by === "unknown" ||
            (current !== undefined && recorded[key] !== digest(value))),
      });
    }
  }
  return changes;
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
  const pkg =
    (await exists(join(directory, "package.json"))) &&
    (await readJson(join(directory, "package.json")));
  const record = pkg && marker(pkg.clockifyAddon)?.generated;
  const now = await digests(plan);
  for (const [name, source] of Object.entries(expected)) {
    const file = join(directory, name);
    if (!(await exists(file))) {
      changed.push(name);
      continue;
    }
    if (owned(name)) {
      const text = await readFile(file, "utf8");
      if (!(await sameText(name, text, await formatted(name, source))))
        changed.push(name);
    } else if (now.files[name]) {
      const found = await fingerprint(name, await readFile(file, "utf8"));
      if (found === now.files[name]) continue;
      const by = author(record?.files[name], found);
      if (
        by === "generator" ||
        (by === "unknown" && !name.startsWith(handlers))
      )
        changed.push(name);
    }
  }
  // The project owns the rest of package.json and of the Claude settings. The generator owns these parts.
  if (pkg) {
    if (!record) changed.push(recordName);
    for (const { item, by } of packageChanges(
      pkg,
      JSON.parse(expected["package.json"]),
      record,
    ))
      if (by !== "person") changed.push(item);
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
      "Run create-clockify-addon --regenerate (npm run regenerate) to restore what the generator writes for this spec. It keeps the files that you edited.",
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

const isMap = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The generator's part of package.json. A record in another form, as an older generator wrote it, is no record. */
function marker(value) {
  if (value === undefined) return;
  const { runtime, store, name, generated } = value ?? {};
  if (
    !Object.hasOwn(targets, runtime) ||
    !targets[runtime].includes(store) ||
    typeof name !== "string"
  )
    refuse(
      "E_SPEC_TARGET",
      "package.json",
      "The clockifyAddon field is not a generator marker. Choose an empty directory.",
    );
  const recorded = isMap(generated) && isMap(generated.files);
  return { runtime, store, name, ...(recorded && { generated }) };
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

function mergePackage(current, next, name, changes) {
  const result = { ...current, clockifyAddon: next.clockifyAddon };
  if (current.name === name) result.name = next.name;
  for (const { field, key, value, by } of changes) {
    if (by !== "generator") continue;
    const values = { ...result[field] };
    if (value === undefined) delete values[key];
    else values[key] = value;
    if (Object.keys(values).length) result[field] = values;
    else delete result[field];
  }
  return JSON.stringify(result);
}

/** Tells the project about a generated text that it keeps, although the generator now writes another one. */
function keptNotice(item, by, advice, missing = false) {
  return {
    item,
    message:
      (by === "person"
        ? "you changed it, and the generator now writes a newer version."
        : `it ${missing ? "is missing" : "differs from what the generator writes"}, and package.json has no record of whether you changed it.`) +
      " " +
      advice,
  };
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
        !(await sameText(
          name,
          await readFile(join(directory, name), "utf8"),
          await formatted(name, output[name]),
        )))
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
  const record = before?.generated;
  const now = await digests(plan);
  const switched =
    before &&
    (before.runtime !== plan.spec.runtime || before.store !== plan.spec.store);
  if (switched && before.runtime === "worker" && !output["wrangler.toml"])
    remove.push("wrangler.toml");
  const forced = new Set(
    Object.entries(dependencyOptions)
      .filter(([option]) => options[option] !== undefined)
      .map(([, name]) => name),
  );
  const pending = [];
  const kept = [];
  for (const [name, source] of Object.entries(output)) {
    const present = await exists(at(name));
    const text = present && (await readFile(at(name), "utf8"));
    let next = source;
    if (name === "package.json") {
      const pkg = JSON.parse(source);
      pkg.clockifyAddon.generated = now;
      next = JSON.stringify(pkg);
      if (present) {
        const changes = packageChanges(current, pkg, record, forced);
        next = mergePackage(current, pkg, before.name, changes);
        for (const { item, value, by, missing, news } of changes)
          if (by !== "generator" && news)
            kept.push(
              keptNotice(
                item,
                by,
                `The generator writes ${JSON.stringify(value)}.`,
                missing,
              ),
            );
      }
    } else if (present && name === settingsFile) {
      const settings = await readJson(at(name));
      const { Stop } = JSON.parse(source).hooks;
      next = JSON.stringify({
        ...settings,
        hooks: { ...settings.hooks, Stop },
      });
    } else if (present && ignoreFiles.includes(name)) {
      next = mergeLines(text, source);
    } else if (present && now.files[name]) {
      const found = await fingerprint(name, text);
      if (found === now.files[name]) continue;
      const known = record?.files[name];
      const by = author(known, found);
      if (by !== "generator") {
        // A written handler replaces its stub for good, and an equal record means that this text was told before.
        if (name.startsWith(handlers) || known === now.files[name]) continue;
        if (switched)
          refuse(
            "E_SPEC_TARGET",
            name,
            "This file has local changes. Keep a copy before switching targets.",
          );
        kept.push(
          keptNotice(
            name,
            by,
            "To take that version, move your file away, run npm run regenerate and copy your changes back.",
          ),
        );
        continue;
      }
    }
    const content = await formatted(name, next);
    if (
      text === content ||
      (present && owned(name) && (await sameText(name, text, content)))
    )
      continue;
    pending.push({ name, content, present });
  }
  for (const name of remove)
    if (
      name === "wrangler.toml" &&
      (await exists(at(name))) &&
      (await fingerprint(name, await readFile(at(name), "utf8"))) !==
        record?.files[name]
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
  return { ...result, kept };
}
