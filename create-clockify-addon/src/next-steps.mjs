import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { finish } from "./project.mjs";
import { listed } from "./text.mjs";
import { stubHandlers } from "./workflow.mjs";

/** Whether the project has its packages, in its folder or in one around it. `npm test` loads tsx before all others. */
const installed = (directory) =>
  createRequire(join(directory, "package.json"))
    .resolve.paths("tsx")
    .some((folder) => existsSync(join(folder, "tsx")));

/**
 * What the generator prints last, five lines at most: what is left to do in the project, in its order. Agents read the
 * output through `tail`, so the end stands alone in the last line.
 */
export async function nextSteps(directory) {
  const stubs = await stubHandlers(directory);
  const steps = [
    ...(installed(directory) ? [] : ["Run npm install."]),
    ...(stubs.length
      ? [`Write each handler that is still a stub: ${listed(stubs)}.`]
      : []),
    "Run npm test, then npm run format, then npm run verify.",
  ];
  return [
    "Next steps:",
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    finish,
  ];
}
