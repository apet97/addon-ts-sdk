import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { load, removeFolder, run } from "../../create-clockify-addon/src/project-tools.mjs";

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
