/** The Node version that the published packages run on, as in their package.json. */
export const packageNode = "22.13.0";
/** The Node version for building an add-on: the `engines` of every generated project, and what its tests run on. */
export const projectNode = "24.15.0";

/** Whether a Node version is older than another. */
export function older(version, minimum) {
  const [have, need] = [version, minimum].map((text) =>
    text.split(".").map(Number),
  );
  const at = need.findIndex((part, index) => part !== have[index]);
  return at >= 0 && have[at] < need[at];
}

/**
 * What the creator says on a version older than projectNode. `stop` means that the creator itself cannot run.
 * Otherwise the command runs: some steps for a spec project work on such a version, and others fail with an error
 * that does not name the reason.
 */
export function nodeNotice(version) {
  if (!older(version, projectNode)) return;
  const stop = older(version, packageNode);
  return {
    stop,
    message:
      `You need Node ${projectNode} or later to build an add-on. This is Node ${version}.` +
      (stop
        ? ""
        : " The command runs, but the tests of the project can fail for this reason alone."),
  };
}
