import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const repoRoot = resolve(process.cwd(), "..");

/** The scripts of the root package.json. */
export const rootScripts = (
  JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
    scripts: Record<string, string | undefined>;
  }
).scripts;

/** The commands of a root script in order. A `ci:` script stands for its own commands. */
export function ciSteps(script: string): string[] {
  const body = rootScripts[script];
  if (body === undefined) throw new Error(`package.json has no script ${script}.`);
  return body.split(" && ").flatMap(expand);
}

/** The commands that one command stands for: those of its `ci:` script, or the command itself. */
export function expand(command: string): string[] {
  const part = /^npm run (ci:\S+)$/.exec(command)?.[1];
  return part === undefined ? [command] : ciSteps(part);
}
