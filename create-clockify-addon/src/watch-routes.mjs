// Loaded before each process of a project's tests when `--ready` runs them (tested-routes.mjs). It writes a line for each
// route that the add-on answered with success: the file of the test, the method and the path. Every harness reaches the
// add-on through `Addon.handle`, so a test needs no hook for this.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";

const record = process.env.CLOCKIFY_READY_ROUTES;
const sdk = "node_modules/@apet97/clockify-addon-sdk";

/** The SDK that the project imports: the same file gives the same class. */
function installed() {
  const { root } = parse(process.cwd());
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    if (existsSync(join(folder, sdk, "package.json")))
      return realpathSync(join(folder, sdk));
    if (folder === root) return undefined;
  }
}

const folder = record && !process.execArgv.includes("--test") && installed();
if (folder) {
  const { exports } = JSON.parse(
    readFileSync(join(folder, "package.json"), "utf8"),
  );
  const { Addon } = await import(
    pathToFileURL(join(folder, exports["."].import.default)).href
  );
  const { handle } = Addon.prototype;
  const seen = new Set();
  Addon.prototype.handle = async function (request) {
    const response = await handle.call(this, request);
    const line = JSON.stringify([
      process.argv[1],
      request.method.toUpperCase(),
      request.path.split(/[?#]/)[0],
    ]);
    if ((response.status ?? 200) < 400 && !seen.has(line)) {
      seen.add(line);
      appendFileSync(record, line + "\n");
    }
    return response;
  };
}
