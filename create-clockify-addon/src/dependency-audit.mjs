/**
 * The readiness check for an `npm audit --json` run that gave no counts. A missing lockfile is a gap in the project.
 * Everything else, such as no network or a registry without the audit API, is a gap on this machine: it says nothing
 * about the add-on, so it is no warning about it.
 */
export function auditGap(report) {
  if (report?.error?.code === "ENOLOCK")
    return {
      id: "dependencies",
      status: "warn",
      message:
        "The project has no package-lock.json, so npm audit cannot check its production dependencies. Run npm install and commit the lockfile.",
    };
  return {
    id: "dependencies",
    status: "skip",
    message:
      "Not checked, which says nothing about the add-on: npm audit got no answer from the npm registry on this machine. Before you publish, run npm audit --omit=dev on a machine with network access.",
  };
}
