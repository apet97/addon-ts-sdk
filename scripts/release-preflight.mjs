import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { clockifyRanges } from "../create-clockify-addon/src/project.mjs";

const defaultRoot = fileURLToPath(new URL("..", import.meta.url));
const defaultRegistry = "https://registry.npmjs.org/";

function readManifest(root, directory) {
  const manifestPath = resolve(root, directory, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  if (
    typeof manifest.name !== "string" ||
    typeof manifest.version !== "string"
  ) {
    throw new Error(
      `${manifestPath} must contain string name and version fields`,
    );
  }

  return {
    directory,
    manifest,
    name: manifest.name,
    version: manifest.version,
  };
}

export function readReleasePackages(root = defaultRoot) {
  return [
    readManifest(root, "addon-sdk"),
    readManifest(root, "create-clockify-addon"),
  ];
}

const versionParts = (version) =>
  version.split(/[.+-]/).slice(0, 3).map(Number);
export const compareVersions = (left, right) =>
  versionParts(left)
    .map((part, index) => part - versionParts(right)[index])
    .find((difference) => difference !== 0) ?? 0;

/** The release line of a version: 0.<minor> before 1.0.0, else its major. */
export function releaseLine(version) {
  const [major, minor] = versionParts(version);
  return major === 0 ? `0.${minor}` : `${major}`;
}

/** The first word of a changelog heading, without brackets: Unreleased, a version, Breaking. */
const headingWord = (text) => text.split(/[\]\s]/, 1)[0].replace("[", "");

/**
 * Describe a version against the versions on npm and the breaking changes in its changelog, which
 * stand under Unreleased or under the version. A breaking change needs a new release line, so it
 * refuses a breaking version on the line of an earlier published version.
 */
export function releaseLineReport({ name, version, published, changelog }) {
  const breaking = changelog
    .split(/^## /m)
    .filter((section) => ["Unreleased", version].includes(headingWord(section)))
    .flatMap((section) => section.split(/^### /m))
    .filter((part) => headingWord(part) === "Breaking")
    .flatMap((part) =>
      part.split("\n").filter((line) => line.startsWith("- ")),
    );
  const earlier = published
    .filter((other) => compareVersions(other, version) < 0)
    .sort(compareVersions)
    .at(-1);
  const line = releaseLine(version);
  const state = published.includes(version) ? "published" : "local candidate";
  if (
    breaking.length &&
    (state === "published" || (earlier && releaseLine(earlier) === line))
  )
    throw new Error(
      `${name} ${version} has ${breaking.length} breaking changes. Release them on a new line after ${state === "published" ? version : earlier}.`,
    );
  return `${name} ${version} (${state}, line ${line}): ${breaking.length} breaking changes; ${earlier ? `npm has ${earlier} on line ${releaseLine(earlier)}` : "no earlier version on npm"}.`;
}

/** Whether a caret range accepts a version. The creator writes no other kind of range for these packages. */
function rangeAccepts(range, version) {
  const least = /^\^(\d+\.\d+\.\d+)$/.exec(range)?.[1];
  return (
    least !== undefined &&
    releaseLine(least) === releaseLine(version) &&
    compareVersions(least, version) <= 0
  );
}

/** The creator writes its peer range of the kit into every project, so that range must accept the kit. */
export function assertCreatorRange([kit, creator]) {
  const range = creator.manifest.peerDependencies?.[kit.name];
  if (!rangeAccepts(range, kit.version))
    throw new Error(
      `${creator.name} writes ${kit.name} ${range} into every project, and that range does not accept ${kit.version}. Set the peer dependency in create-clockify-addon/package.json to ^${kit.version}.`,
    );
}

export function configuredRegistry(environment = process.env) {
  const configured =
    environment.npm_config_registry ??
    environment.NPM_CONFIG_REGISTRY ??
    defaultRegistry;
  const registry = new URL(configured);
  registry.pathname = registry.pathname.endsWith("/")
    ? registry.pathname
    : `${registry.pathname}/`;
  return registry.href;
}

function packageEndpoint(registry, packageName) {
  return new URL(encodeURIComponent(packageName), registry);
}

async function readRegistryVersions(releasePackage, options) {
  const registry = options.registry ?? configuredRegistry();
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  const endpoint = packageEndpoint(registry, releasePackage.name);
  const response = await fetchImplementation(endpoint, {
    headers: { accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) return null;
    throw new Error(
      `Registry lookup failed for ${releasePackage.name}: HTTP ${response.status}`,
    );
  }

  let metadata;
  try {
    metadata = await response.json();
  } catch {
    throw new Error(
      `Registry returned invalid JSON for ${releasePackage.name}`,
    );
  }

  if (
    metadata == null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    metadata.versions == null ||
    typeof metadata.versions !== "object" ||
    Array.isArray(metadata.versions)
  ) {
    throw new Error(
      `Registry returned malformed metadata for ${releasePackage.name}`,
    );
  }

  return metadata.versions;
}

async function inspectExactVersions(packages, options = {}) {
  return Promise.all(
    packages.map(async (releasePackage) => {
      const versions = await readRegistryVersions(releasePackage, options);
      return {
        ...releasePackage,
        versions: Object.keys(versions ?? {}),
        published:
          versions != null &&
          Object.prototype.hasOwnProperty.call(
            versions,
            releasePackage.version,
          ),
      };
    }),
  );
}

function packageVersion(releasePackage) {
  return `${releasePackage.name}@${releasePackage.version}`;
}

function missingVersionsError(missing) {
  return new Error(
    `Registry verification failed; exact version is not published:\n${missing
      .map((releasePackage) => `- ${packageVersion(releasePackage)}`)
      .join("\n")}`,
  );
}

export async function assertVersionsUnpublished(packages, options = {}) {
  const results = await inspectExactVersions(packages, options);
  const conflicts = results.filter((result) => result.published);
  if (conflicts.length > 0) {
    throw new Error(
      `Release preflight failed; exact version already published:\n${conflicts
        .map((releasePackage) => `- ${packageVersion(releasePackage)}`)
        .join("\n")}`,
    );
  }
  return results;
}

/**
 * The creator writes these ranges into every project, so npm install fails there while npm has no version in one of
 * them. A caret range does not accept a prerelease of a later version, so a prerelease does not count.
 */
export async function assertRangesPublished(ranges, options = {}) {
  const lines = await Promise.all(
    Object.entries(ranges).map(async ([name, range]) => {
      const versions = Object.keys(
        (await readRegistryVersions({ name }, options)) ?? {},
      ).sort(compareVersions);
      return {
        accepted: versions.some(
          (version) => !version.includes("-") && rangeAccepts(range, version),
        ),
        text: `${name} ${range}: npm has ${versions.at(-1) ?? "nothing"}`,
      };
    }),
  );
  const missing = lines.filter(({ accepted }) => !accepted);
  if (missing.length > 0)
    throw new Error(
      `Release preflight failed; the creator writes these ranges into every project, and npm has no version in them:\n${missing
        .map(({ text }) => `- ${text}`)
        .join(
          "\n",
        )}\nPublish these packages from clockify-ts-sdk first, or change clockifyRanges in create-clockify-addon/src/project.mjs.`,
    );
  return lines.map(({ text }) => text);
}

export async function waitForVersionsPublished(packages, options = {}) {
  const maxAttempts = options.maxAttempts ?? 7;
  const retryDelayMs = options.retryDelayMs ?? 5_000;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error("maxAttempts must be a positive integer");
  }
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) {
    throw new Error("retryDelayMs must be a non-negative finite number");
  }

  let attempt = 1;
  while (true) {
    const results = await inspectExactVersions(packages, options);
    const missing = results.filter((result) => !result.published);
    if (missing.length === 0) {
      return results;
    }
    if (attempt >= maxAttempts) {
      throw missingVersionsError(missing);
    }

    options.onRetry?.({
      attempt,
      maxAttempts,
      missing,
      retryDelayMs,
    });
    await sleep(
      retryDelayMs,
      undefined,
      options.signal == null ? undefined : { signal: options.signal },
    );
    attempt += 1;
  }
}

function printHelp() {
  console.log(`Usage: npm run release:preflight

Fail unless the exact SDK and creator workspace versions are absent from the
configured npm registry. Fail also when CHANGELOG.md has breaking changes and a
version stays on the line of the last release, when the range that the creator
writes does not accept the SDK, and when npm has no version in a range that the
creator writes for a package of clockify-ts-sdk. This command performs registry
network requests.`);
}

async function main(args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    printHelp();
    return;
  }
  if (args.length > 0) {
    throw new Error(`Unknown argument: ${args[0]}`);
  }

  const packages = await assertVersionsUnpublished(readReleasePackages());
  const changelog = readFileSync(resolve(defaultRoot, "CHANGELOG.md"), "utf8");
  const lines = packages.map(({ name, version, versions }) =>
    releaseLineReport({ name, version, published: versions, changelog }),
  );
  assertCreatorRange(packages);
  lines.push(...(await assertRangesPublished(clockifyRanges)));
  console.log(
    `Release preflight OK; exact versions are unpublished:\n${[
      ...packages.map(packageVersion),
      ...lines,
    ]
      .map((line) => `- ${line}`)
      .join("\n")}`,
  );
}

const isDirectExecution =
  process.argv[1] != null &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
