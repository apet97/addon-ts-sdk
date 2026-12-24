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
import { workflowFiles } from "./approval.mjs";
import { invariantsTest, invariantsTestSource } from "./e2e.mjs";
import { envExample, isEnvExample } from "./outside.mjs";
import {
  dependencyOptions,
  pinnedScripts,
  project,
  settingsFile,
  skillFiles,
} from "./project.mjs";
import { refuse } from "./schema.mjs";
import { settingFields } from "./setting-advice.mjs";
import { digest, fingerprint, formatted, listed, sameText } from "./text.mjs";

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

async function load({ spec, directory, operations, source }) {
  const input = typeof spec === "string" ? resolve(spec) : undefined;
  const target = resolve(directory ?? (input ? dirname(input) : "."));
  const file =
    input ?? (spec === undefined ? join(target, specName) : undefined);
  const plan = compileSpec(file ? await readJson(file) : spec, {
    directory: target,
    operations,
    source: source ?? (file && dirname(file)),
  });
  const result = {
    directory: target,
    manifest: plan.manifest,
    scopes: plan.metadata.scopes,
    // A project of the request workflow also has the words of its request, which raise questions too.
    decisions: summarizeDecisions(
      decisionsOf(plan.spec, plan, file && (await requestOf(target))),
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
 * each generated entry of package.json. `ignored` holds the lines of each ignore file. package.json keeps them in
 * `clockifyAddon.generated`. A later run then knows an old text of the generator from an edited one.
 *
 * For a text that the project keeps, the record holds on to the digest of the generator's text that the project
 * started from. It has none when nobody knows who wrote the text. `kept` in the record holds, by item, the digest
 * of the newer version that a `kept` line named, or null when the line said that the generator no longer writes it.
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
  const ignored = Object.fromEntries(
    ignoreFiles.map((name) => [name, output[name].split("\n").filter(Boolean)]),
  );
  return { files, ...Object.fromEntries(entries), ignored };
}

/**
 * The record of a project. A project from before the record gets what this generator writes for the target in its
 * marker, as an assumption: an equal text is the generator's, and nobody knows who wrote another one.
 */
async function recordOf(before, plan) {
  if (before?.generated) return before.generated;
  if (!before) return { files: {}, assumed: true };
  const { runtime, store } = before;
  const spec = { ...plan.spec, runtime, store };
  return { ...(await digests({ ...plan, spec })), assumed: true };
}

/**
 * Who wrote a text that is not what the generator writes now: an older generator, a person, or unknown when
 * package.json has no record of it.
 */
function author(record, base, current) {
  if (base === current) return "generator";
  return base === undefined || record.assumed ? "unknown" : "person";
}

/**
 * Each generated package.json entry that differs from what the generator writes now, who wrote it, and whether
 * the project has not heard of the new value. An entry that the project lacks is new in the generator, unless
 * the record has it: then a person removed it, and it stays removed. `told` says that a `kept` line named the
 * value that the generator writes now.
 */
function packageChanges(pkg, next, record, forced = new Set()) {
  const pinned = new Set(pinnedScripts(next.scripts));
  const changes = [];
  for (const field of Object.keys(packageFields)) {
    const recorded = record[field] ?? {};
    for (const key of new Set([
      ...Object.keys(next[field] ?? {}),
      ...Object.keys(recorded),
    ])) {
      const value = next[field]?.[key];
      const current = pkg[field]?.[key];
      if (current === value) continue;
      const item = `package.json ${packageFields[field]} ${key}`;
      const base = recorded[key];
      const latest = value === undefined ? null : digest(value);
      let by = "generator";
      if (!forced.has(key) && !(field === "scripts" && pinned.has(key))) {
        if (current !== undefined) by = author(record, base, digest(current));
        else if (base !== undefined || record.kept?.[item])
          by = author(record, base, null);
      }
      changes.push({
        item,
        field,
        key,
        value,
        by,
        base,
        latest,
        missing: current === undefined,
        told: record.kept?.[item] === latest,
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

/** Each recorded file that the generator no longer writes and that the project still has, and who wrote its text. */
async function leftovers(directory, expected, record) {
  const found = [];
  for (const [name, base] of Object.entries(record.files)) {
    const file = join(directory, name);
    // The record is project content: it must not lead outside the project.
    if (
      Object.hasOwn(expected, name) ||
      relative(directory, file).startsWith("..")
    )
      continue;
    for (let path = dirname(file); path !== directory; path = dirname(path))
      await exists(path, true);
    if (!(await exists(file))) continue;
    const text = await fingerprint(name, await readFile(file, "utf8"));
    found.push({ name, base, by: author(record, base, text) });
  }
  return found;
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
  const record = await recordOf(pkg && marker(pkg.clockifyAddon), plan);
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
      const by = author(record, record.files[name], found);
      if (
        by === "generator" ||
        (by === "unknown" &&
          !name.startsWith(handlers) &&
          record.kept?.[name] !== now.files[name])
      )
        changed.push(name);
    } else if (ignoreFiles.includes(name)) {
      // A line that the record has was removed by a person.
      const known = record.assumed ? [] : (record.ignored?.[name] ?? []);
      const missing = missingLines(await readFile(file, "utf8"), source);
      for (const line of missing)
        if (!known.includes(line)) changed.push(`${name} line ${line}`);
    }
  }
  for (const { name, by } of await leftovers(directory, expected, record))
    if (by === "generator") changed.push(name);
  // The project owns the rest of package.json and of the Claude settings. The generator owns these parts.
  if (pkg) {
    if (record.assumed) changed.push(recordName);
    for (const { item, by, told } of packageChanges(
      pkg,
      JSON.parse(expected["package.json"]),
      record,
    ))
      if (by === "generator" || (by === "unknown" && !told)) changed.push(item);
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

/** The generated lines that an ignore file of the project lacks. */
function missingLines(text, source) {
  const lines = text.split(/\r?\n/);
  return source.split("\n").filter((line) => line && !lines.includes(line));
}

/** An ignore file of the project, then each generated line that it lacks. */
function mergeLines(text, source) {
  const missing = missingLines(text, source);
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

/** Tells the project about a text that it keeps, although the generator no longer writes it. */
function droppedNotice(item, by) {
  return {
    item,
    message:
      (by === "person"
        ? "you changed it"
        : "package.json has no record of whether you changed it") +
      ", and the generator no longer writes it. Delete it if you do not need it.",
  };
}

/** Refuses to switch the target of a project whose files for the old target can hold a person's work. */
function refuseSwitch(blocked) {
  const names = (by) =>
    blocked.filter((file) => file.by === by).map(({ name }) => name);
  const [edited, unknown] = [names("person"), names("unknown")];
  refuse(
    "E_SPEC_TARGET",
    blocked.map(({ name }) => name).join(", "),
    [
      ...(edited.length ? [`You changed ${edited.join(", ")}.`] : []),
      ...(unknown.length
        ? [
            `package.json has no record of whether you changed ${unknown.join(", ")}.`,
          ]
        : []),
      "These files are for the old target. Move them away, regenerate, then copy back the changes that you still need.",
    ].join(" "),
  );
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

/** What to tell about each setting that seems to have a new ID: one that is gone, beside a new one of its type. */
async function renamedSettings(file, { settings }) {
  // A damaged file is written again and says nothing.
  const before = (await readJson(file).catch(() => undefined))?.settings;
  if (!before?.tabs || !settings?.tabs) return [];
  const [old, now] = [before, settings].map((item) =>
    settingFields(item).map(({ field }) => field),
  );
  const unknownIn = (fields) => (field) =>
    !fields.some(({ id }) => id === field.id);
  const added = now.filter(unknownIn(old));
  return old.filter(unknownIn(now)).flatMap(({ id, type }) => {
    const next = added.find((field) => field.type === type);
    return next
      ? [
          {
            item: `setting ${id}`,
            message: `The add-on does not read the values that workspaces saved under this ID, so ${next.id} starts with its default in every workspace. If ${next.id} is its new name, keep the ID ${id} and change only its name: admins never see the ID.`,
          },
        ]
      : [];
  });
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
        `Choose an empty directory or an existing spec project, or move ${listed(found.sort())}.`,
      );
  }
  const remove = await drift(directory, output);
  const record = await recordOf(before, plan);
  const now = await digests(plan);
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
  const forced = new Set(
    Object.entries(dependencyOptions)
      .filter(([option]) => options[option] !== undefined)
      .map(([, name]) => name),
  );
  const pending = [];
  const kept = [];
  const blocked = [];
  if (before)
    kept.push(...(await renamedSettings(at("manifest.json"), result.manifest)));
  const nextRecord = { ...structuredClone(now), kept: {} };
  /** Records a text that the project keeps: what it started from, and the newer version that it knows of. */
  const keep = (by, field, key, item, base, latest) => {
    if (by === "unknown") delete nextRecord[field][key];
    else nextRecord[field][key] = base;
    if (latest !== undefined && (by === "unknown" || latest !== base))
      nextRecord.kept[item] = latest;
  };
  const pkg = JSON.parse(output["package.json"]);
  const changes = current ? packageChanges(current, pkg, record, forced) : [];
  for (const change of changes) {
    const { item, field, key, value, by, base, latest, missing, told } = change;
    if (by === "generator") continue;
    const removed = by === "person" && missing;
    keep(by, field, key, item, base, removed ? undefined : latest);
    if (by === "unknown" || !(removed || told || base === latest))
      kept.push(
        value === undefined
          ? droppedNotice(item, by)
          : keptNotice(
              item,
              by,
              `The generator writes ${JSON.stringify(value)}.`,
              missing,
            ),
      );
  }
  for (const [name, source] of Object.entries(output)) {
    if (name === "package.json") continue;
    const present = await exists(at(name));
    const text = present && (await readFile(at(name), "utf8"));
    let next = source;
    if (present && name === settingsFile) {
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
      const latest = now.files[name];
      if (found === latest) continue;
      const base = record.files[name];
      const by = author(record, base, found);
      if (by !== "generator") {
        // A written handler replaces its stub for good, so no newer stub is of use.
        const handler = name.startsWith(handlers);
        keep(by, "files", name, name, base, handler ? undefined : latest);
        if (handler) continue;
        const told = base === latest || record.kept?.[name] === latest;
        if (told && by === "person") continue;
        if (switched && !told) {
          blocked.push({ name, by });
          continue;
        }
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
  // Without this test, nothing runs the rules of the project. A person may change it, so an existing one stays. It names
  // the store, so the one of another store would test the old one.
  if (await exists(at(workflowFiles.invariants))) {
    const present = await exists(at(invariantsTest));
    const [content, old] = await Promise.all(
      [plan.spec.store, switched && before.store].map(
        (store) =>
          store && formatted(invariantsTest, invariantsTestSource(store)),
      ),
    );
    const text = present && (await readFile(at(invariantsTest), "utf8"));
    const moved = present && old && old !== content && text !== content;
    if (!present || (moved && (await sameText(invariantsTest, text, old))))
      pending.push({ name: invariantsTest, content, present });
    else if (moved) blocked.push({ name: invariantsTest, by: "person" });
  }
  for (const { name, base, by } of await leftovers(directory, output, record)) {
    // Only a person knows whether an unused handler can go: --check names it.
    const handler = name.startsWith(handlers);
    if (by === "generator" && !handler) remove.push(name);
    else if (name === "wrangler.toml") blocked.push({ name, by });
    else {
      keep(by, "files", name, name, base, handler ? undefined : null);
      if (!handler && record.kept?.[name] !== null)
        kept.push(droppedNotice(name, by));
    }
  }
  if (blocked.length) refuseSwitch(blocked);
  // package.json is last: its marker says that the switch to a target is complete.
  if (!Object.keys(nextRecord.kept).length) delete nextRecord.kept;
  pkg.clockifyAddon.generated = nextRecord;
  const content = await formatted(
    "package.json",
    current
      ? mergePackage(current, pkg, before.name, changes)
      : JSON.stringify(pkg),
  );
  const present = Boolean(current);
  const last =
    present && content === (await readFile(at("package.json"), "utf8"))
      ? []
      : [{ name: "package.json", content, present }];
  for (const item of [...pending, ...remove, ...last])
    if (typeof item !== "string")
      await write(at(item.name), item.content, item.present);
    else
      await unlink(at(item)).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
  return { ...result, kept };
}
