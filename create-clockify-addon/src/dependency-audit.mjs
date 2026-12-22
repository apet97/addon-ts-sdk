import { lstatSync } from "node:fs";
import { join } from "node:path";

/** Whether the project uses the packages of a checkout of the kit, as `npm run local:new` sets it up. */
const linked = (directory) =>
  lstatSync(join(directory, "node_modules"), {
    throwIfNoEntry: false,
  })?.isSymbolicLink();

/**
 * The readiness check for an `npm audit --json` run that gave no counts. A missing lockfile is a gap in the project,
 * except in one whose packages are a link: `npm install` would write into the checkout. Everything else, such as no
 * network or a registry without the audit API, is a gap on this machine: it says nothing about the add-on, so it is no
 * warning about it.
 */
export function auditGap(report, directory) {
  const lockless = report?.error?.code === "ENOLOCK";
  if (lockless && !linked(directory))
    return {
      id: "dependencies",
      status: "warn",
      message:
        "The project has no package-lock.json, so npm audit cannot check its production dependencies. Run npm install and commit the lockfile.",
    };
  return {
    id: "dependencies",
    status: "skip",
    message: `Not checked, which says nothing about the add-on: ${
      lockless
        ? "node_modules is a link to a checkout of the packages, so the project has no package-lock.json. Do not run npm install in it. Before you publish, install the packages from npm in a copy of the project and run npm audit --omit=dev there."
        : "npm audit got no answer from the npm registry on this machine. Before you publish, run npm audit --omit=dev on a machine with network access."
    }`,
  };
}
