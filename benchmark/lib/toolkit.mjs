// Build the node_modules folder each condition starts with, by copying the dependency closure of
// a few packages out of this repository's install. Copies, not links, so an agent in a scratch
// folder never resolves a path back into the repository (where the hidden tests live).
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

/**
 * What each condition gets installed. The raw conditions have no Clockify SDK; raw-twin adds only
 * the testkit twin, for trying the add-on before finishing.
 */
export const CONDITION_PACKAGES = Object.freeze({
  platform: [
    "@apet97/clockify-addon-sdk",
    "@apet97/clockify115-sdk",
    "@apet97/clockify115-testkit",
    "create-clockify-addon",
    "@noble/hashes",
    "tsx",
    "typescript",
    "@types/node",
    // The generated project's lint step (npm run verify), as its devDependencies install them.
    "eslint",
    "typescript-eslint",
  ],
  raw: ["tsx", "typescript", "@types/node"],
  "raw-twin": [
    "tsx",
    "typescript",
    "@types/node",
    "@apet97/clockify115-testkit",
  ],
});

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Node's lookup: the nearest node_modules/<name> from `from` upward. */
function locate(name, from) {
  let dir = from;
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json")))
      return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function copyPackage(source, target) {
  const manifest = readJson(join(source, "package.json"));
  mkdirSync(target, { recursive: true });
  // A workspace package (one with its own source tree) ships what its `files` field lists.
  if (
    Array.isArray(manifest.files) &&
    !source.includes(`${"/"}node_modules${"/"}`)
  ) {
    if (manifest.files.includes("dist") && !existsSync(join(source, "dist")))
      throw new Error(
        `${manifest.name} is not built; run npm run build and npm run pair:build.`,
      );
    for (const entry of [
      "package.json",
      ...manifest.files,
      "README.md",
      "LICENSE",
    ]) {
      const from = join(
        source,
        entry.replace(/^\.\//, "").replace(/\/\*\*.*$/, ""),
      );
      if (existsSync(from))
        cpSync(from, join(target, relative(source, from)), {
          recursive: true,
          dereference: true,
          filter: (path) =>
            !path.includes("/node_modules/") && !path.endsWith("/node_modules"),
        });
    }
  } else {
    cpSync(source, target, { recursive: true, dereference: true });
  }
  return manifest;
}

/**
 * Copy `names` and everything they need from `root`'s install into `destination/node_modules`.
 * Returns the copied package names and versions.
 */
export function buildToolkit(root, names, destination) {
  const modules = join(destination, "node_modules");
  const placed = new Map(); // name -> version at the top level
  const queue = names.map((name) => ({ name, from: root, into: modules }));
  const seen = new Set();
  while (queue.length) {
    const { name, from, into } = queue.shift();
    const source = locate(name, from);
    if (!source)
      throw new Error(
        `Cannot find ${name} from ${from}; run npm ci and npm run pair:build.`,
      );
    const key = source + "->" + into;
    if (seen.has(key)) continue;
    seen.add(key);
    const version = readJson(join(source, "package.json")).version;
    let target;
    if (!placed.has(name)) {
      placed.set(name, version);
      target = join(modules, name);
    } else if (placed.get(name) === version) {
      continue;
    } else {
      target = join(into, name);
      if (existsSync(join(target, "package.json"))) continue;
    }
    const manifest = copyPackage(source, target);
    const optionalPeers = manifest.peerDependenciesMeta ?? {};
    const deps = {
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...Object.fromEntries(
        Object.entries(manifest.peerDependencies ?? {}).filter(
          ([peer]) => !optionalPeers[peer]?.optional,
        ),
      ),
    };
    for (const dep of Object.keys(deps)) {
      if (!locate(dep, source)) {
        if (manifest.optionalDependencies?.[dep]) continue;
        throw new Error(`${name} needs ${dep}, which is not installed.`);
      }
      queue.push({
        name: dep,
        from: source,
        into: join(target, "node_modules"),
      });
    }
    if (target === join(modules, name)) linkBins(modules, name, manifest);
  }
  return Object.fromEntries(placed);
}

function linkBins(modules, name, manifest) {
  const bins =
    typeof manifest.bin === "string"
      ? { [name.split("/").pop()]: manifest.bin }
      : (manifest.bin ?? {});
  const binDir = join(modules, ".bin");
  for (const [command, file] of Object.entries(bins)) {
    mkdirSync(binDir, { recursive: true });
    const link = join(binDir, command);
    if (!existsSync(link)) symlinkSync(join("..", name, file), link);
  }
}
