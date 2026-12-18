import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { packPeer } from "../create-clockify-addon/scripts/verify-spec-scaffolds.mjs";
import { placeholderKey } from "../create-clockify-addon/src/ready.mjs";
import { startLocalRegistry } from "./local-registry.mjs";
import {
  configuredRegistry,
  readReleasePackages,
  waitForVersionsPublished,
} from "./release-preflight.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const clockifyRoot = resolve(repoRoot, "../clockify-ts-sdk");
const quickStartDocs = [
  "README.md",
  "addon-sdk/README.md",
  "docs/getting-started.md",
  "create-clockify-addon/README.md",
];
const quickStartEnv = {
  PUBLIC_BASE_URL: "https://quick-start.example",
  CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me",
  ALLOW_EPHEMERAL_STORAGE: "true",
  ADDON_KEY: randomBytes(32).toString("base64"),
};
const COMMAND_TIMEOUT_MS = 900_000;
const SERVER_START_TIMEOUT_MS = 180_000;
const SERVER_STOP_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_INTERVAL_MS = 500;

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env ?? process.env,
    stdio: options.stdio ?? "inherit",
  });
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function assertInstalledVersion(root, releasePackage) {
  const manifest = readJson(
    join(root, "node_modules", releasePackage.name, "package.json"),
  );
  if (manifest.version !== releasePackage.version) {
    throw new Error(
      `Expected ${releasePackage.name}@${releasePackage.version}, installed ${manifest.version}`,
    );
  }
}

function verifyConsumerImports(workspace) {
  const esmProbe = join(workspace, "consumer-smoke.mjs");
  writeFileSync(
    esmProbe,
    `import assert from "node:assert/strict";
import { ClockifyAddon, validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters/fetch";
import { scaffoldClockifyAddon } from "create-clockify-addon";

assert.equal(typeof ClockifyAddon, "function");
assert.equal(typeof validateClockifyManifest, "function");
assert.equal(typeof handleFetchRequest, "function");
assert.equal(typeof scaffoldClockifyAddon, "function");
`,
    "utf8",
  );
  run(process.execPath, [esmProbe], { cwd: workspace });

  const cjsProbe = join(workspace, "consumer-smoke.cjs");
  writeFileSync(
    cjsProbe,
    `const assert = require("node:assert/strict");
const sdk = require("@apet97/clockify-addon-sdk");
const nodeAdapter = require("@apet97/clockify-addon-sdk/adapters/node");

assert.equal(typeof sdk.ClockifyAddon, "function");
assert.equal(typeof sdk.validateClockifyManifest, "function");
assert.equal(typeof nodeAdapter.createNodeHttpAddonServer, "function");
`,
    "utf8",
  );
  run(process.execPath, [cjsProbe], { cwd: workspace });
}

function verifyTypeScriptConsumer(workspace) {
  writeJson(join(workspace, "tsconfig.json"), {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      lib: ["ES2022", "DOM"],
      types: ["node"],
      strict: true,
      noEmit: true,
      skipLibCheck: false,
    },
    include: ["consumer-smoke.ts"],
  });
  writeFileSync(
    join(workspace, "consumer-smoke.ts"),
    `import { ClockifyAddon, validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters/fetch";
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";
import { scaffoldClockifyAddon } from "create-clockify-addon";

void ClockifyAddon;
void validateClockifyManifest;
void handleFetchRequest;
void createNodeHttpAddonServer;
void scaffoldClockifyAddon;
`,
    "utf8",
  );
  run("npm", ["exec", "--", "tsc", "-p", "tsconfig.json"], { cwd: workspace });
}

function verifyCreatorCli(workspace, creatorPackage) {
  const creatorBin = join(
    workspace,
    "node_modules",
    ".bin",
    "create-clockify-addon",
  );
  const help = run(process.execPath, [creatorBin, "--help"], {
    cwd: workspace,
    stdio: "pipe",
  });
  if (!help.includes("Usage: create-clockify-addon")) {
    throw new Error(
      "Installed creator CLI did not print its documented help output",
    );
  }

  run(
    "npm",
    [
      "create",
      `clockify-addon@${creatorPackage.version}`,
      "./generated",
      "--",
      "--runtime",
      "node",
      "--features",
      "minimal",
    ],
    {
      cwd: workspace,
      env: { ...process.env, npm_config_yes: "true" },
    },
  );
}

function runtimeProbeSource() {
  return `import assert from "node:assert/strict";
import { once } from "node:events";

import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";

const { startNodeAddon } = await import("./src/index.ts");
assert.equal(typeof startNodeAddon, "function");
assert.throws(() => startNodeAddon({ PORT: "0" }), /PUBLIC_BASE_URL/);

const server = startNodeAddon({
  PORT: "0",
  PUBLIC_BASE_URL: "https://registry-generated.example",
  CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me",
  ALLOW_LOCAL_REQUEST_ORIGIN: "false",
  ALLOW_EPHEMERAL_STORAGE: "false",
});
if (!server.listening) await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");

try {
  const request = (path) => fetch(\`http://127.0.0.1:\${address.port}\${path}\`);
  const manifestResponse = await request("/manifest");
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  const validation = validateClockifyManifest(manifest);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  assert.equal(manifest.components?.length ?? 0, 1);
  assert.equal(manifest.lifecycle?.length ?? 0, 0);
  assert.equal(manifest.webhooks?.length ?? 0, 0);
  assert.equal((await request("/missing")).status, 404);
  assert.equal((await request("/component")).status, 401);
} finally {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
`;
}

export function pinGeneratedSdk(manifest, sdkPackage) {
  const expectedRange = `^${sdkPackage.version}`;
  if (manifest.dependencies?.[sdkPackage.name] !== expectedRange) {
    throw new Error(
      `Generated project must declare ${sdkPackage.name}@${expectedRange} by default`,
    );
  }
  return {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      [sdkPackage.name]: sdkPackage.version,
    },
  };
}

function verifyGeneratedProject(workspace, sdkPackage) {
  const generated = join(workspace, "generated");
  const manifestPath = join(generated, "package.json");
  writeJson(manifestPath, pinGeneratedSdk(readJson(manifestPath), sdkPackage));
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: generated,
  });
  run("npm", ["run", "typecheck"], { cwd: generated });
  assertInstalledVersion(generated, sdkPackage);

  writeFileSync(
    join(generated, "verify-runtime.mjs"),
    runtimeProbeSource(),
    "utf8",
  );
  run("npm", ["exec", "--", "tsx", "verify-runtime.mjs"], { cwd: generated });
}

/** Read CLOCKIFY_TS_SDK_REF from each workflow. All of them must pin one commit. */
export function pinnedClockifyRef(workflows) {
  const refs = workflows.map(
    (text) => /^ {2}CLOCKIFY_TS_SDK_REF: ([0-9a-f]{40})$/m.exec(text)?.[1],
  );
  if (refs.some((ref) => !ref) || new Set(refs).size !== 1)
    throw new Error(
      `Pin one clockify-ts-sdk commit in every workflow, not ${refs.join(", ")}.`,
    );
  return refs[0];
}

/** Read the fenced blocks marked quick-start=<flow> or quick-start=<flow>:<file>, in document order. */
export function quickStartFlows(documents) {
  const flows = new Map();
  for (const [document, text] of Object.entries(documents))
    for (const [, flow, file, body] of text.matchAll(
      /^```\w+ quick-start=([\w-]+)(?::(\S+))?\n([\s\S]*?)^```$/gm,
    )) {
      const steps = file
        ? [{ file, body }]
        : body
            .split("\n")
            .filter((line) => line.trim() && !line.startsWith("#"))
            .map((command) => ({ command }));
      const name = `${document} ${flow}`;
      flows.set(name, [...(flows.get(name) ?? []), ...steps]);
    }
  return flows;
}

const versionParts = (version) =>
  version.split(/[.+-]/).slice(0, 3).map(Number);
const compareVersions = (left, right) =>
  versionParts(left)
    .map((part, index) => part - versionParts(right)[index])
    .find((difference) => difference !== 0) ?? 0;

/** The release line of a version: 0.<minor> before 1.0.0, else its major. */
export function releaseLine(version) {
  const [major, minor] = versionParts(version);
  return major === 0 ? `0.${minor}` : `${major}`;
}

/**
 * Describe a version against the versions on npm and the breaking changes in its changelog
 * sections [Unreleased] and [version]. Under the 0.x minor rule a breaking change needs a new
 * release line, so it refuses a breaking version on the line of an earlier published version.
 */
export function releaseLineReport({ name, version, published, changelog }) {
  const breaking = changelog
    .split(/^## /m)
    .filter(
      (section) =>
        section.startsWith("[Unreleased]") ||
        section.startsWith(`[${version}]`),
    )
    .flatMap((section) => section.split(/^### /m))
    .filter((part) => part.startsWith("Breaking changes"))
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

/** List how a served manifest differs from the public base URL, from a unique key and, for a spec project, from the key fields of its spec. */
export function manifestMismatches(manifest, baseUrl, spec) {
  const listed = (values) => [...values].sort().join(", ") || "none";
  const fields = [["baseUrl is", manifest.baseUrl, baseUrl]];
  if (manifest.key === placeholderKey)
    fields.push(["key is", manifest.key, "a unique key"]);
  if (spec)
    fields.push(
      ["key is", manifest.key, spec.key],
      ["name is", manifest.name, spec.name],
      [
        "component types are",
        listed((manifest.components ?? []).map(({ type }) => type)),
        listed(Object.values(spec.components ?? {}).map(({ type }) => type)),
      ],
      [
        "webhook events are",
        listed(new Set((manifest.webhooks ?? []).map(({ event }) => event))),
        listed(
          new Set(
            Object.values(spec.webhooks ?? {}).flatMap(({ events }) => events),
          ),
        ),
      ],
      [
        "settings are",
        manifest.settings === undefined ? "none" : "declared",
        spec.settings ? "declared" : "none",
      ],
    );
  return fields
    .filter(([, actual, expected]) => actual !== expected)
    .map(([label, actual, expected]) => `${label} ${actual}, not ${expected}.`);
}

function packedPackages(temp) {
  const output = run(
    "npm",
    [
      "pack",
      "--ignore-scripts",
      "--json",
      "--pack-destination",
      temp,
      "-w",
      "@apet97/clockify-addon-sdk",
      "-w",
      "create-clockify-addon",
    ],
    { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] },
  );
  return [
    ...JSON.parse(output).map(({ filename }) => join(temp, filename)),
    packPeer(clockifyRoot, temp, "wrapper"),
    packPeer(clockifyRoot, temp, "testkit"),
  ].map((file) => ({
    file,
    manifest: JSON.parse(
      run("tar", ["-xzOf", file, "package/package.json"], { stdio: "pipe" }),
    ),
  }));
}

function checkInstalled(directory, packages, ranges) {
  const project = readJson(join(directory, "package.json"));
  for (const { manifest } of packages) {
    const range =
      project.dependencies?.[manifest.name] ??
      project.devDependencies?.[manifest.name];
    if (!range) continue;
    assertInstalledVersion(directory, manifest);
    ranges.add(`${manifest.name} ${range}`);
  }
}

function shell(command, cwd, env = {}) {
  const child = spawn("sh", ["-c", command], {
    cwd,
    detached: true,
    env: { ...process.env, ...quickStartEnv, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = { stdout: "", stderr: "" };
  for (const stream of ["stdout", "stderr"])
    child[stream].on("data", (chunk) => {
      output[stream] += chunk;
      process[stream].write(chunk);
    });
  return { child, output };
}

async function runCommand(command, cwd) {
  const { child, output } = shell(command, cwd);
  const timer = setTimeout(() => process.kill(-child.pid), COMMAND_TIMEOUT_MS);
  const [code] = await once(child, "close");
  clearTimeout(timer);
  if (code !== 0) throw new Error(`${command} exited with ${code} in ${cwd}.`);
  return output.stdout;
}

async function startStudio(command, cwd) {
  const server = shell(command, cwd);
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  while (Date.now() < deadline && server.child.exitCode === null) {
    const url = /https?:\/\/(?:localhost|127\.0\.0\.1):\d+\S*/.exec(
      server.output.stdout + server.output.stderr,
    )?.[0];
    if (url) return { ...server, url };
    await sleep(PROBE_INTERVAL_MS);
  }
  await stop(server);
  throw new Error(`${command} printed no local URL in ${cwd}.`);
}

async function stop({ child }) {
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    process.kill(-child.pid, signal);
    await Promise.race([once(child, "exit"), sleep(SERVER_STOP_TIMEOUT_MS)]);
  }
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

const probe = (url) =>
  fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });

async function startProject(project, servers, served) {
  const port = await freePort();
  const worker = existsSync(join(project, "wrangler.toml"));
  if (worker)
    writeFileSync(
      join(project, ".dev.vars"),
      Object.entries(quickStartEnv)
        .map(([name, value]) => `${name}=${value}\n`)
        .join(""),
    );
  const command = worker
    ? `npm start -- --ip 127.0.0.1 --port ${port} --inspector-port ${await freePort()}`
    : "npm start";
  console.log(`$ ${command}`);
  const url = `http://127.0.0.1:${port}`;
  const server = {
    ...shell(command, project, {
      PORT: String(port),
      WRANGLER_SEND_METRICS: "false",
    }),
    url,
  };
  servers.push(server);
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  let manifest;
  while (!manifest) {
    if (server.child.exitCode !== null || Date.now() >= deadline)
      throw new Error(
        `${command} served no ${url}/manifest within ${SERVER_START_TIMEOUT_MS} ms in ${project}.`,
      );
    manifest = await probe(`${url}/manifest`).then(
      (response) => {
        if (!response.ok)
          throw new Error(
            `${url}/manifest answered ${response.status} in ${project}.`,
          );
        return response.json();
      },
      () => sleep(PROBE_INTERVAL_MS),
    );
  }
  const spec = join(project, "addon.spec.json");
  const problems = manifestMismatches(
    manifest,
    quickStartEnv.PUBLIC_BASE_URL,
    existsSync(spec) ? readJson(spec) : undefined,
  );
  if (problems.length)
    throw new Error(`${url}/manifest in ${project}: ${problems.join(" ")}`);
  const health = await probe(`${url}/healthz`);
  if (
    health.status !== 404 &&
    !(health.ok && (await health.json()).status === "ok")
  )
    throw new Error(`${url}/healthz answered ${health.status} in ${project}.`);
  served.push(
    `${manifest.key} on ${worker ? "Wrangler" : "Node"}: /manifest${health.status === 404 ? "" : " and /healthz"}`,
  );
}

export async function runQuickStart(name, steps, temp, packages, report) {
  console.log(`\nQuick start: ${name}`);
  const root = mkdtempSync(join(temp, "flow-"));
  // A bare npm install would otherwise use the nearest enclosing project.
  writeJson(join(root, "package.json"), { private: true });
  let cwd = root;
  const servers = [];
  const started = new Set();
  try {
    for (const step of steps) {
      if (step.file) {
        writeFileSync(join(cwd, step.file), step.body);
        continue;
      }
      const target = /^cd (\S+)$/.exec(step.command)?.[1];
      if (target) {
        cwd = resolve(cwd, target);
        continue;
      }
      const port = servers.at(-1) && new URL(servers.at(-1).url).port;
      const command = port
        ? step.command.replaceAll("localhost:8080", `localhost:${port}`)
        : step.command;
      if (command === "npm start") {
        await startProject(cwd, servers, report.served);
        started.add(cwd);
        continue;
      }
      console.log(`$ ${command}`);
      if (command === "npm run studio") {
        const studio = await startStudio(`${command} -- --port 0`, cwd);
        servers.push(studio);
        const page = await probe(studio.url);
        if (!page.ok) throw new Error(`${studio.url} answered ${page.status}.`);
        continue;
      }
      const output = await runCommand(command, cwd);
      if (command.startsWith("curl ")) JSON.parse(output);
      if (command.startsWith("npm install"))
        checkInstalled(cwd, packages, report.ranges);
    }
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const project = join(root, entry.name);
      const manifest = join(project, "package.json");
      if (
        !entry.isDirectory() ||
        started.has(project) ||
        !existsSync(manifest) ||
        !readJson(manifest).scripts?.start
      )
        continue;
      if (!existsSync(join(project, "node_modules"))) {
        console.log("$ npm install");
        await runCommand("npm install", project);
        checkInstalled(project, packages, report.ranges);
      }
      await startProject(project, servers, report.served);
    }
  } finally {
    for (const server of servers) await stop(server);
  }
}

async function verifyPacked() {
  const workflows = ["ci.yml", "workers-compat.yml"].map((name) =>
    readFileSync(join(repoRoot, ".github/workflows", name), "utf8"),
  );
  const ref = pinnedClockifyRef(workflows);
  const head = run("git", ["-C", clockifyRoot, "rev-parse", "HEAD"], {
    stdio: "pipe",
  }).trim();
  if (head !== ref)
    throw new Error(
      `${clockifyRoot} is at ${head}. Check out ${ref}, the commit that the workflows pin.`,
    );
  const temp = mkdtempSync(join(tmpdir(), "clockify-addon-quick-start-"));
  const upstream = configuredRegistry();
  let registry;
  try {
    const packages = packedPackages(temp);
    registry = await startLocalRegistry(packages, upstream);
    Object.assign(process.env, {
      npm_config_registry: registry.url,
      npm_config_cache: join(temp, "npm-cache"),
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
      npm_config_yes: "true",
    });
    const documents = Object.fromEntries(
      quickStartDocs.map((name) => [
        name,
        readFileSync(join(repoRoot, name), "utf8"),
      ]),
    );
    const report = { ranges: new Set(), served: [] };
    for (const [name, steps] of quickStartFlows(documents))
      await runQuickStart(name, steps, temp, packages, report);
    const consumer = join(temp, "consumer");
    mkdirSync(consumer);
    verifyConsumer(readReleasePackages(repoRoot), consumer);
    const client = packages.find(
      ({ manifest }) => manifest.name === "@apet97/clockify115-sdk",
    ).manifest;
    console.log(
      `\nQuick starts and consumers OK with packed packages from ${upstream} and clockify-ts-sdk ${ref}:\n${[
        ...packages
          .filter(({ manifest }) => manifest !== client)
          .map(
            ({ manifest }) =>
              `${manifest.name} ${manifest.version}; npm has ${registry.published[manifest.name].sort(compareVersions).at(-1) ?? "no version"}.`,
          ),
        releaseLineReport({
          name: client.name,
          version: client.version,
          published: registry.published[client.name],
          changelog: readFileSync(
            join(clockifyRoot, "wrapper/CHANGELOG.md"),
            "utf8",
          ),
        }),
        `The quick starts resolved these ranges to the packed versions: ${[...report.ranges].join(", ")}.`,
        `The quick-start projects served ${report.served.join("; ")}.`,
        ...packages
          .filter(({ manifest }) => manifest.peerDependencies)
          .map(
            ({ manifest }) =>
              `${manifest.name} accepts the peers ${Object.entries(
                manifest.peerDependencies,
              )
                .map(([peer, range]) => `${peer} ${range}`)
                .join(", ")}.`,
          ),
      ]
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  } finally {
    await registry?.close();
    rmSync(temp, { recursive: true, force: true });
  }
}

function printHelp() {
  console.log(`Usage: npm run verify:registry
       npm run verify:quick-start

Install the exact SDK and creator workspace versions from the configured npm
registry, exercise ESM/CommonJS/TypeScript consumers, and execute a generated
Node minimal add-on. This command performs registry network requests.

With --packed (npm run verify:quick-start), pack the SDK, the creator and the
built client and testkit of ../clockify-ts-sdk at the commit that the workflows
pin. Serve them from a local registry as the latest versions, run each
documented quick start and the consumer checks in a temporary folder, and
report the release line of the client.`);
}

async function main(args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    printHelp();
    return;
  }
  if (args.length === 1 && args[0] === "--packed") {
    await verifyPacked();
    return;
  }
  if (args.length > 0) {
    throw new Error(`Unknown argument: ${args[0]}`);
  }

  const packages = readReleasePackages(repoRoot);
  await waitForVersionsPublished(packages, {
    onRetry: ({ attempt, maxAttempts, missing, retryDelayMs }) => {
      console.log(
        `Registry propagation pending after attempt ${attempt}/${maxAttempts}; retrying in ${retryDelayMs / 1_000}s:\n${missing
          .map(({ name, version }) => `- ${name}@${version}`)
          .join("\n")}`,
      );
    },
  });
  const workspace = mkdtempSync(
    join(tmpdir(), "clockify-addon-registry-consumer-"),
  );
  try {
    verifyConsumer(packages, workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function verifyConsumer(packages, workspace) {
  const sdkPackage = packages.find(
    ({ directory }) => directory === "addon-sdk",
  );
  const creatorPackage = packages.find(
    ({ directory }) => directory === "create-clockify-addon",
  );
  if (sdkPackage == null || creatorPackage == null) {
    throw new Error("Expected SDK and creator release package metadata");
  }

  const typescriptVersion = sdkPackage.manifest.devDependencies?.typescript;
  const nodeTypesVersion = sdkPackage.manifest.devDependencies?.["@types/node"];
  if (
    typeof typescriptVersion !== "string" ||
    typeof nodeTypesVersion !== "string"
  ) {
    throw new Error(
      "SDK manifest must declare TypeScript and @types/node development ranges",
    );
  }

  writeJson(join(workspace, "package.json"), {
    private: true,
    type: "module",
    dependencies: Object.fromEntries(
      packages.map((releasePackage) => [
        releasePackage.name,
        releasePackage.version,
      ]),
    ),
    devDependencies: {
      "@types/node": nodeTypesVersion,
      typescript: typescriptVersion,
    },
  });
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: workspace,
  });
  for (const releasePackage of packages) {
    assertInstalledVersion(workspace, releasePackage);
  }

  verifyConsumerImports(workspace);
  verifyTypeScriptConsumer(workspace);
  verifyCreatorCli(workspace, creatorPackage);
  verifyGeneratedProject(workspace, sdkPackage);

  console.log(
    `Registry verification OK:\n${packages
      .map(
        (releasePackage) =>
          `- ${releasePackage.name}@${releasePackage.version}`,
      )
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
