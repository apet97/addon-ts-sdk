import { spawn } from "node:child_process";
import { resolve } from "node:path";

const creatorBin = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);

/** The environment without the variables that mark an agent or CI run. */
export const personEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(CLAUDE|CODEX|OPENCODE|AI_AGENT$|CI$)/.test(name),
  ),
);

/** Run --workflow approve in a pseudo-terminal through script(1), typing the code it shows (or a wrong one). */
export function approveAtTerminal(directory: string, answer?: string) {
  const argv = [process.execPath, creatorBin, directory, "--workflow", "approve", "--by", "Alice"];
  const quoted = argv.map((part) => `'${part}'`).join(" ");
  // script(1) needs a pipe, not a socket, on stdin, so cat sits in front of it.
  const script =
    process.platform === "darwin"
      ? `script -q /dev/null ${quoted}`
      : `script -q -e -c "${quoted.replaceAll('"', '\\"')}" /dev/null`;
  const child = spawn("sh", ["-c", `cat | ${script}`], { env: personEnv });
  let output = "";
  let answered = false;
  return new Promise<{ code: number | null; output: string }>((done) => {
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const code = /Type ([0-9a-f]{6}) to approve/.exec(output)?.[1];
      if (code && !answered) {
        answered = true;
        child.stdin.end(`${answer ?? code}\r`);
      }
    });
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
  });
}
