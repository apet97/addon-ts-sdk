// Which source the files in dist/ were built from. The build runs this file last, to write the record.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const sdk = resolve(dirname(script), "..");
const record = join(sdk, "dist/source.sha256");

function source() {
  const hash = createHash("sha256");
  const folder = join(sdk, "src");
  for (const name of readdirSync(folder, { recursive: true }).sort())
    if (name.endsWith(".ts"))
      hash.update(name + "\0" + readFileSync(join(folder, name), "utf8") + "\0");
  return hash.digest("hex");
}

/** What to do first when dist/ is not the build of the source beside it. */
export const staleBuild = () =>
  existsSync(record) && readFileSync(record, "utf8") === source()
    ? undefined
    : `${join(sdk, "dist")} is not the build of its source. Run npm run build in ${dirname(sdk)} first. After a git pull, run npm ci and npm run local:setup before it.`;

if (process.argv[1] && realpathSync(process.argv[1]) === script) writeFileSync(record, source());
