/** The words of the planted-bug report: what npm run verify prints, and what the workflow reads back from it. */

const missedCode = "E_PLANTED_BUG";
const summaryStart = "Planted bugs: ";

const quoted = (text) =>
  text === undefined ? "nothing" : JSON.stringify(text);

function evidence({ why, difference }) {
  if (why) return ` ${why}`;
  if (!difference) return "";
  const { what, was, is } = difference;
  return ` With it, ${what}: ${quoted(is)} instead of ${quoted(was)}.`;
}

/** One sentence group for a bug that no check noticed: the place, the bug, the proof and what to check. */
export const missedText = (missed) =>
  `${missed.places.join(", ")}: no test and no invariant notices this planted bug: ${missed.bug}${evidence(missed)} ${missed.check}`;

/** The first failed test in the TAP output of a test file and its error, on one line. */
function failure(output) {
  const [, name, error] =
    /not ok \d+ - (.*)\n[^]*?error: (?:\|-)?([^]*?)\n\s*code:/.exec(output) ??
    [];
  return name
    ? `It failed in ${quoted(name)}: ${error.replace(/\s+/g, " ").trim().slice(0, 300)}`
    : `Its output ends with ${quoted(output.trim().slice(-300))}.`;
}

const some = (places) =>
  places.slice(0, 5).join(", ") +
  (places.length > 5 ? ` and ${places.length - 5} more` : "");

/** The lines that `create-clockify-addon --planted` prints. */
export function plantedLines(report) {
  const { tried, noticed, missed, unseen, unreached, skipped, ms } = report;
  return [
    ...missed.map((item) => `warning ${missedCode} ${missedText(item)}`),
    ...skipped.map(
      ({ test, output }) =>
        `warning E_PLANTED_TEST ${test} fails in an unchanged copy of the project, so it was not run against the planted bugs. A test must not read or change the text of src: list a bug of your own in tests/planted.json. ${failure(output)}`,
    ),
    ...unseen.map(
      ({ places, bug }) =>
        `note ${places.join(", ")}: ${bug} This changed nothing that a test could see.`,
    ),
    ...(unreached.length
      ? [`note No test runs these comparisons and lengths: ${some(unreached)}.`]
      : []),
    `${summaryStart}${tried} tried, ${noticed} noticed, ${missed.length} missed, ${unseen.length} without a visible effect (${Math.round(ms / 1000)} s).`,
  ];
}

/** What the output of `npm run verify` says about the planted bugs. It must hold the last line of a finished run. */
export function plantedVerdict(output) {
  const lines = output.split("\n");
  const missed = lines.filter((line) =>
    line.startsWith(`warning ${missedCode} `),
  );
  const summary = lines.find((line) => line.startsWith(summaryStart));
  return {
    ok: summary !== undefined && !missed.length,
    message: missed.length
      ? missed.map((line) => line.replace(/^warning /, "")).join("\n")
      : (summary ?? "npm run verify did not try the planted bugs."),
  };
}
