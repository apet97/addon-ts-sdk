import { existsSync } from "node:fs";
import { join } from "node:path";

/** Where to install a package that a check loads. Before `generate`, an install in the project makes it refuse. */
export function installAdvice(name, directory) {
  return existsSync(join(directory, "package.json"))
    ? `Run npm install in the project. ${name} must be in its node_modules.`
    : `Install ${name} beside create-clockify-addon, or in another folder and run the command from there. Do not run npm install in ${directory}: generate refuses a folder that has another package.json.`;
}
