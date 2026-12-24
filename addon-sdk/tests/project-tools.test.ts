import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { generateFromSpec } from "create-clockify-addon";
import {
  load,
  loadTypeScript,
  removeFolder,
  run,
} from "../../create-clockify-addon/src/project-tools.mjs";

const module = pathToFileURL(
  join(process.cwd(), "../create-clockify-addon/src/project-tools.mjs"),
).href;

async function folder() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "project-tools-")));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

describe("the shared tools of the creator", () => {
  it("loads a package of the project before the one beside the creator", async () => {
    const directory = await folder();
    expect(load("no-such-package", directory)).toBeUndefined();
    expect(load("typescript", directory).version).toBeDefined();
    const own = join(directory, "node_modules/typescript");
    await mkdir(own, { recursive: true });
    await writeFile(join(own, "index.js"), 'module.exports = { version: "own" };');
    expect(load("typescript", directory).version).toBe("own");
  });

  it("names TypeScript 7 as the cause, which has no API for the checks", async () => {
    const directory = await folder();
    await generateFromSpec({
      directory,
      spec: { specVersion: 2, key: "types", name: "Types", runtime: "node", store: "memory" },
    });
    const own = join(directory, "node_modules/typescript");
    await mkdir(own, { recursive: true });
    await writeFile(
      join(own, "index.js"),
      'module.exports = { version: "7.1.2", versionMajorMinor: "7.1" };',
    );
    const said =
      "E_SPEC_PEER typescript — This project has TypeScript 7.1.2. The checks need TypeScript 6. Run npm install -D typescript@^6.0.3.";
    expect(() => loadTypeScript(directory)).toThrow(said);
    const check = await run(
      process.execPath,
      [join(process.cwd(), "../create-clockify-addon/bin/create-clockify-addon.mjs"), "--check"],
      directory,
    );
    expect(check).toMatchObject({ code: 1, stdout: "" });
    expect(check.stderr).toContain(said);
    expect(check.stderr).not.toContain("TypeError");
  });

  it("deletes a folder in which a process still writes its last files", async () => {
    const directory = await folder();
    const writer = `const { writeFileSync } = require("node:fs");
      const end = Date.now() + 300;
      console.log("on");
      for (let file = 0; Date.now() < end; file++)
        try { writeFileSync(${JSON.stringify(directory)} + "/" + file, ""); } catch {}`;
    const child = spawn(process.execPath, ["-e", writer], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    await removeFolder(directory);
    await expect(access(directory)).rejects.toThrow("ENOENT");
  });

  it("says how a command ended, with its output", async () => {
    const node = (code: string, options = {}) =>
      run(process.execPath, ["-e", code], process.cwd(), options);
    expect(
      await node('console.log("a"); console.error(process.env.OWN); process.exitCode = 3;', {
        env: { OWN: "b" },
      }),
    ).toMatchObject({ code: 3, status: "exited with code 3", stdout: "a\n", stderr: "b\n" });
    const idle = "setInterval(() => {}, 1000)";
    expect((await node(idle, { timeout: 200 })).status).toBe("ran longer than 0.2 seconds");
    expect((await node(idle, { signal: AbortSignal.timeout(200) })).status).toBe(
      "was stopped by SIGTERM",
    );
    const missing = await run("no-such-command", [], process.cwd());
    expect(missing).toMatchObject({ code: -1, status: "did not start" });
    expect(missing.output).toContain("ENOENT");
  });

  // Its handler of the signal waits for an event loop that never comes round.
  const stuck = 'process.on("SIGTERM", () => {}); process.on("SIGINT", () => {}); for (;;);';

  it.skipIf(process.platform === "win32")(
    "ends a child that is stuck in a loop, after the time limit and when a signal ends its parent",
    async () => {
      const late = await run(process.execPath, ["-e", stuck], process.cwd(), { timeout: 300 });
      expect(late.status).toBe("ran longer than 0.3 seconds");
      const parent = spawn(process.execPath, [
        "--input-type=module",
        "-e",
        `import { run } from ${JSON.stringify(module)};
        void run(process.execPath, ["-e", ${JSON.stringify(stuck)}], ".");
        setTimeout(() => console.log("ready"), 500);`,
      ]);
      await new Promise((resolve) => parent.stdout.once("data", resolve));
      const [child] = (await promisify(execFile)("pgrep", ["-P", String(parent.pid)])).stdout
        .trim()
        .split("\n")
        .map(Number);
      expect(child).toBeGreaterThan(0);
      // When this test fails, nothing else would end that loop.
      onTestFinished(() => {
        try {
          process.kill(child!, "SIGKILL");
        } catch {
          // It has ended.
        }
      });
      parent.kill("SIGINT");
      const signal = await new Promise((resolve) =>
        parent.on("close", (_code, name) => resolve(name)),
      );
      expect(signal).toBe("SIGINT");
      expect(() => process.kill(child!, 0)).toThrow("ESRCH");
    },
  );

  it.skipIf(process.platform === "win32")(
    "cleans up when a signal ends the process, and not after the watch has ended",
    async () => {
      const ended = async (after: string) => {
        const child = spawn(process.execPath, [
          "--input-type=module",
          "-e",
          `import { onStop } from ${JSON.stringify(module)};
          const off = onStop(() => console.log("cleaned"));
          ${after}
          setInterval(() => {}, 1000);
          console.log("ready");`,
        ]);
        let output = "";
        child.stdout.on("data", (chunk) => {
          output += chunk;
          if (String(chunk).includes("ready")) child.kill("SIGTERM");
        });
        const signal = await new Promise((resolve) =>
          child.on("close", (_code, name) => resolve(name)),
        );
        return { signal, output };
      };
      expect(await ended("")).toEqual({ signal: "SIGTERM", output: "ready\ncleaned\n" });
      expect(await ended("off();")).toEqual({ signal: "SIGTERM", output: "ready\n" });
    },
  );
});
