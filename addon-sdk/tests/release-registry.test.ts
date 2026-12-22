import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";

import { pinGeneratedSdk } from "../../scripts/verify-registry-consumer.mjs";
import { clockifyRanges } from "../../create-clockify-addon/src/project.mjs";
import {
  assertRangesPublished,
  waitForVersionsPublished,
} from "../../scripts/release-preflight.mjs";
import { ciSteps } from "./ci-steps.js";

const execFileAsync = promisify(execFile);
const packageRoot = process.cwd();
const repoRoot = resolve(packageRoot, "..");
const scriptPath = resolve(repoRoot, "scripts", "release-preflight.mjs");
const registryVerifierPath = resolve(repoRoot, "scripts", "verify-registry-consumer.mjs");
const registryVerifierSource = readFileSync(registryVerifierPath, "utf8");
const rootPackageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
const sdkPackageJson = JSON.parse(
  readFileSync(resolve(repoRoot, "addon-sdk", "package.json"), "utf8"),
);
const creatorPackageJson = JSON.parse(
  readFileSync(resolve(repoRoot, "create-clockify-addon", "package.json"), "utf8"),
);

function listen(server: Server): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (address == null || typeof address === "string") {
        reject(new Error("expected server to listen on a TCP port"));
        return;
      }
      resolvePort(address.port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolveClose, reject) => {
    server.close((error) => (error ? reject(error) : resolveClose()));
  });
}

async function runPreflight(server: Server, script = scriptPath) {
  const port = await listen(server);
  try {
    return await execFileAsync(process.execPath, [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, NPM_CONFIG_REGISTRY: `http://127.0.0.1:${port}/` },
    });
  } finally {
    await close(server);
  }
}

/** The versions that npm needs for the ranges that the creator writes: the first one of each. */
const clockifyVersions: Record<string, string> = Object.fromEntries(
  Object.entries(clockifyRanges).map(([name, range]) => [name, range.slice(1)]),
);

function packageName(requestUrl: string | undefined): string {
  const pathname = new URL(requestUrl ?? "/", "http://registry").pathname;
  return decodeURIComponent(pathname.slice(1));
}

describe("release registry verification", () => {
  it("checks the generated default range before pinning the consumer", () => {
    const sdk = { name: "sdk", version: "1.2.3" };
    const generated = { dependencies: { sdk: "^1.2.3", other: "2" } };
    expect(pinGeneratedSdk(generated, sdk).dependencies).toEqual({ sdk: "1.2.3", other: "2" });
    expect(generated.dependencies.sdk).toBe("^1.2.3");
    expect(() => pinGeneratedSdk({ dependencies: { sdk: "1.2.3" } }, sdk)).toThrow(/default/);
  });

  it("retains the timeout when a caller supplies a signal", async () => {
    await expect(
      waitForVersionsPublished([sdkPackageJson], {
        signal: new AbortController().signal,
        timeoutMs: 10,
        fetchImplementation: (_url: string, { signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it.each([404, 503])("cancels discarded HTTP %i bodies", async (status) => {
    let cancelled = false;
    await expect(
      waitForVersionsPublished([sdkPackageJson], {
        maxAttempts: 1,
        fetchImplementation: async () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelled = true;
              },
            }),
            { status },
          ),
      }),
    ).rejects.toThrow();
    expect(cancelled).toBe(true);
  });

  it("waits for an exact version that appears during bounded registry propagation", async () => {
    const releasePackage = {
      directory: "addon-sdk",
      manifest: {},
      name: "@example/addon-sdk",
      version: "1.2.3",
    };
    let lookups = 0;
    const retries: string[][] = [];

    const results = await waitForVersionsPublished([releasePackage], {
      fetchImplementation: async () => {
        lookups += 1;
        return new Response(
          JSON.stringify({
            versions: lookups === 1 ? {} : { [releasePackage.version]: {} },
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
      maxAttempts: 2,
      onRetry: ({ missing }: { missing: { name: string; version: string }[] }) => {
        retries.push(missing.map(({ name, version }) => `${name}@${version}`));
      },
      retryDelayMs: 0,
    });

    expect(lookups).toBe(2);
    expect(retries).toEqual([[`${releasePackage.name}@${releasePackage.version}`]]);
    expect(results).toMatchObject([{ published: true }]);
  });

  it("returns immediately when the exact version is already visible", async () => {
    const releasePackage = {
      directory: "addon-sdk",
      manifest: {},
      name: "@example/addon-sdk",
      version: "1.2.3",
    };
    let lookups = 0;
    let retries = 0;

    const results = await waitForVersionsPublished([releasePackage], {
      fetchImplementation: async () => {
        lookups += 1;
        return new Response(JSON.stringify({ versions: { [releasePackage.version]: {} } }), {
          headers: { "content-type": "application/json" },
        });
      },
      onRetry: () => {
        retries += 1;
      },
    });

    expect(lookups).toBe(1);
    expect(retries).toBe(0);
    expect(results).toMatchObject([{ published: true }]);
  });

  it("fails with every missing exact version after the bounded attempts", async () => {
    const packages = [
      {
        directory: "addon-sdk",
        manifest: {},
        name: "@example/addon-sdk",
        version: "1.2.3",
      },
      {
        directory: "create-clockify-addon",
        manifest: {},
        name: "create-example-addon",
        version: "4.5.6",
      },
    ];
    let lookups = 0;
    let retries = 0;

    await expect(
      waitForVersionsPublished(packages, {
        fetchImplementation: async () => {
          lookups += 1;
          return new Response(JSON.stringify({ versions: {} }), {
            headers: { "content-type": "application/json" },
          });
        },
        maxAttempts: 3,
        onRetry: ({ missing }: { missing: unknown[] }) => {
          expect(missing).toHaveLength(2);
          retries += 1;
        },
        retryDelayMs: 0,
      }),
    ).rejects.toThrow(
      `${packages[0].name}@${packages[0].version}\n- ${packages[1].name}@${packages[1].version}`,
    );

    expect(lookups).toBe(6);
    expect(retries).toBe(2);
  });

  it("uses seven attempts by default", async () => {
    const releasePackage = {
      directory: "addon-sdk",
      manifest: {},
      name: "@example/addon-sdk",
      version: "1.2.3",
    };
    let lookups = 0;

    await expect(
      waitForVersionsPublished([releasePackage], {
        fetchImplementation: async () => {
          lookups += 1;
          return new Response(JSON.stringify({ versions: {} }), {
            headers: { "content-type": "application/json" },
          });
        },
        retryDelayMs: 0,
      }),
    ).rejects.toThrow(`${releasePackage.name}@${releasePackage.version}`);

    expect(lookups).toBe(7);
  });

  it("does not retry registry errors, invalid metadata, or aborts", async () => {
    const releasePackage = {
      directory: "addon-sdk",
      manifest: {},
      name: "@example/addon-sdk",
      version: "1.2.3",
    };
    const responses = [
      async () => new Response(null, { status: 503 }),
      async () =>
        new Response("not json", {
          headers: { "content-type": "application/json" },
        }),
      async () => {
        throw new DOMException("The operation was aborted", "AbortError");
      },
    ];

    for (const response of responses) {
      let lookups = 0;
      await expect(
        waitForVersionsPublished([releasePackage], {
          fetchImplementation: async () => {
            lookups += 1;
            return response();
          },
          maxAttempts: 3,
          retryDelayMs: 0,
        }),
      ).rejects.toThrow();
      expect(lookups).toBe(1);
    }
  });

  it("wires exact-registry consumer verification outside deterministic gates", () => {
    expect(existsSync(registryVerifierPath)).toBe(true);
    expect(rootPackageJson.scripts["verify:registry"]).toBe(
      "node scripts/verify-registry-consumer.mjs",
    );
    expect(ciSteps("ci:verify")).not.toContain("npm run verify:registry");
    expect(rootPackageJson.scripts["release:verify"]).not.toContain("verify:registry");
    expect(registryVerifierSource).toContain("waitForVersionsPublished");
    expect(registryVerifierSource).toContain("Registry propagation pending");
  });

  it("wires a manual version-aware preflight outside deterministic gates", async () => {
    expect(existsSync(scriptPath)).toBe(true);
    expect(rootPackageJson.scripts["release:preflight"]).toBe("node scripts/release-preflight.mjs");
    expect(ciSteps("ci:verify")).not.toContain("npm run release:preflight");
    expect(rootPackageJson.scripts["release:verify"]).not.toContain("release:preflight");

    const { stdout } = await execFileAsync(process.execPath, [scriptPath, "--help"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(stdout).toContain("release:preflight");
  });

  it("accepts package metadata whose exact workspace versions are absent", async () => {
    const server = createServer((request, response) => {
      if (packageName(request.url) === sdkPackageJson.name) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      const version = clockifyVersions[packageName(request.url)] ?? "0.9.0";
      response.end(JSON.stringify({ versions: { [version]: {} } }));
    });

    const { stdout } = await runPreflight(server);
    expect(stdout).toContain(`${sdkPackageJson.name}@${sdkPackageJson.version}`);
    expect(stdout).toContain(`${creatorPackageJson.name}@${creatorPackageJson.version}`);
  });

  /** Run the preflight for a kit and a creator of one version, with the kit's real changelog and 1.3.1 on npm. */
  async function preflightFor(version: string, range: string) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "release-preflight-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    for (const [folder, manifest] of [
      ["addon-sdk", { ...sdkPackageJson, version }],
      [
        "create-clockify-addon",
        { ...creatorPackageJson, version, peerDependencies: { [sdkPackageJson.name]: range } },
      ],
    ] as const) {
      await mkdir(join(root, folder));
      await writeFile(join(root, folder, "package.json"), JSON.stringify(manifest));
    }
    // The breaking changes stand under Unreleased until the release, and then under its version.
    await writeFile(
      join(root, "CHANGELOG.md"),
      readFileSync(resolve(repoRoot, "CHANGELOG.md"), "utf8").replace(
        /^## 2\.0\.0\b.*$/m,
        "## Unreleased",
      ),
    );
    await mkdir(join(root, "scripts"));
    const script = join(root, "scripts", "release-preflight.mjs");
    await copyFile(scriptPath, script);
    // The preflight takes the ranges of the generated projects from the creator's source.
    await symlink(
      resolve(repoRoot, "create-clockify-addon", "src"),
      join(root, "create-clockify-addon", "src"),
    );
    const server = createServer((request, response) => {
      const published = clockifyVersions[packageName(request.url)];
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          versions: published ? { [published]: {} } : { "1.3.0": {}, "1.3.1": {} },
        }),
      );
    });
    return runPreflight(server, script);
  }

  it("refuses the breaking changes of the changelog in a version on the line of the last release", async () => {
    await expect(preflightFor("1.4.0", "^1.4.0")).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(
        /^@apet97\/clockify-addon-sdk 1\.4\.0 has \d\d breaking changes\. Release them on a new line after 1\.3\.1\.$/m,
      ),
    });
    const { stdout } = await preflightFor("2.0.0", "^2.0.0");
    for (const name of [sdkPackageJson.name, creatorPackageJson.name])
      expect(stdout).toMatch(
        new RegExp(
          `^- ${name} 2\\.0\\.0 \\(local candidate, line 2\\): \\d\\d breaking changes; npm has 1\\.3\\.1 on line 1\\.$`,
          "m",
        ),
      );
  });

  it("refuses a creator whose range does not accept the kit", async () => {
    await expect(preflightFor("2.0.0", "^1.4.0")).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(
        "create-clockify-addon writes @apet97/clockify-addon-sdk ^1.4.0 into every project, and that range does not accept 2.0.0.",
      ),
    });
    await expect(preflightFor("2.0.0", "^2.1.0")).rejects.toMatchObject({ code: 1 });
    await expect(preflightFor("2.1.0", "^2.0.0")).resolves.toMatchObject({
      stdout: expect.stringContaining("Release preflight OK"),
    });
  });

  /** Check two ranges against a registry with these versions. A package without versions is a 404. */
  const checkRanges = (npm: { client?: string[]; testkit?: string[] }) =>
    assertRangesPublished(
      { client: "^0.15.0", testkit: "^0.5.0" },
      {
        registry: "http://registry/",
        fetchImplementation: async (url: URL) => {
          const versions = npm[packageName(url.href) as keyof typeof npm];
          return versions
            ? Response.json({ versions: Object.fromEntries(versions.map((one) => [one, {}])) })
            : new Response(null, { status: 404 });
        },
      },
    );

  it.each([
    ["the testkit is not on npm", { client: ["0.15.2"] }, ["testkit ^0.5.0: npm has nothing"]],
    [
      "npm has the client only on an older line",
      { client: ["0.14.0", "0.9.1"], testkit: ["0.5.0"] },
      ["client ^0.15.0: npm has 0.14.0"],
    ],
    [
      "npm has the client only on a newer line",
      { client: ["1.0.0", "0.14.0"], testkit: ["0.5.0"] },
      ["client ^0.15.0: npm has 1.0.0"],
    ],
    [
      "npm has the client only as a prerelease",
      { client: ["0.15.1-beta.1"], testkit: ["0.5.0"] },
      ["client ^0.15.0: npm has 0.15.1-beta.1"],
    ],
    [
      "both are missing",
      { client: ["0.14.0"] },
      ["client ^0.15.0: npm has 0.14.0", "testkit ^0.5.0: npm has nothing"],
    ],
  ])("refuses a release when %s", async (_case, npm, missing) => {
    await expect(checkRanges(npm)).rejects.toThrow(
      `npm has no version in them:\n${missing.map((line) => `- ${line}`).join("\n")}\nPublish these packages from clockify-ts-sdk first, or change clockifyRanges in create-clockify-addon/src/project.mjs.`,
    );
  });

  it("accepts the ranges when npm has a version in each", async () => {
    await expect(
      checkRanges({ client: ["1.0.0", "0.15.2", "0.14.0"], testkit: ["0.5.0"] }),
    ).resolves.toHaveLength(2);
  });

  it("checks the ranges that the creator writes into each project", async () => {
    const [client, testkit] = Object.entries(clockifyRanges);
    const server = createServer((request, response) => {
      const missing = packageName(request.url) === testkit[0];
      response.writeHead(missing ? 404 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify({ versions: { [client[1].slice(1)]: {} } }));
    });
    await expect(runPreflight(server)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(`- ${testkit[0]} ${testkit[1]}: npm has nothing\nPublish`),
    });
  });

  it("reports every exact version that already exists", async () => {
    const server = createServer((request, response) => {
      const name = packageName(request.url);
      const version =
        name === sdkPackageJson.name ? sdkPackageJson.version : creatorPackageJson.version;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ versions: { [version]: {} } }));
    });

    try {
      await runPreflight(server);
      throw new Error("expected preflight to reject published versions");
    } catch (error) {
      expect(error).toMatchObject({ code: 1 });
      const stderr = String((error as { stderr?: string }).stderr);
      expect(stderr).toContain(`${sdkPackageJson.name}@${sdkPackageJson.version}`);
      expect(stderr).toContain(`${creatorPackageJson.name}@${creatorPackageJson.version}`);
    }
  });

  it("rejects unknown arguments before making a registry request", async () => {
    await expect(
      execFileAsync(process.execPath, [scriptPath, "--unknown"], {
        cwd: repoRoot,
        encoding: "utf8",
      }),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Unknown argument"),
    });
  });

  it("keeps registry-consumer help and argument rejection network-free", async () => {
    const environment = {
      ...process.env,
      NPM_CONFIG_REGISTRY: "http://127.0.0.1:1/",
    };
    const { stdout } = await execFileAsync(process.execPath, [registryVerifierPath, "--help"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: environment,
    });
    expect(stdout).toContain("verify:registry");

    await expect(
      execFileAsync(process.execPath, [registryVerifierPath, "--unknown"], {
        cwd: repoRoot,
        encoding: "utf8",
        env: environment,
      }),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Unknown argument"),
    });
  });

  it("fails closed on registry errors and malformed metadata", async () => {
    const handlers: RequestListener[] = [
      (_request, response) => {
        response.writeHead(503);
        response.end();
      },
      (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ versions: [] }));
      },
    ];

    for (const handler of handlers) {
      await expect(runPreflight(createServer(handler))).rejects.toMatchObject({ code: 1 });
    }
  });
});
