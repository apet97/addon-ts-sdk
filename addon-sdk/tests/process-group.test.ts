import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { signalGroup } from "../../create-clockify-addon/src/process-group.mjs";

describe("a signal to the process group of a child", () => {
  it("takes ESRCH and the EPERM of macOS for a group that has ended, and throws any other error", () => {
    const answer = (code?: string) =>
      signalGroup({ pid: 42 }, "SIGKILL", (pid, signal) => {
        expect([pid, signal]).toEqual([-42, "SIGKILL"]);
        if (code) throw Object.assign(new Error(`kill ${code}`), { code });
        return true;
      });
    expect(answer()).toBe(true);
    expect(answer("ESRCH")).toBe(false);
    expect(answer("EPERM")).toBe(false);
    expect(() => answer("EINVAL")).toThrow("kill EINVAL");
  });

  it.skipIf(process.platform === "win32")(
    "does not fail for a child that has ended before Node notices it",
    async () => {
      const child = spawn("sh", ["-c", "echo done"], {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const answer = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.stdout.once("data", () => {
          // The child ends while this thread waits, so Node cannot notice it.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
          try {
            resolve(signalGroup(child, "SIGKILL"));
          } catch (error) {
            reject(error);
          }
        });
      });
      expect(answer).toBeTypeOf("boolean");
    },
  );
});
