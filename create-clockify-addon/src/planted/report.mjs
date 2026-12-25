/** The words of the planted-bug report: what npm run verify prints, and what the workflow reads back from it. */

import { answersTest, recordedAnswers } from "../e2e.mjs";

const missedCode = "E_PLANTED_BUG";
const undecidedCode = "E_PLANTED_UNSTABLE";
const nothingCode = "E_PLANTED_NONE";
const leftOutCode = "E_PLANTED_TEST";
const nothingTriedCode = "E_PLANTED_TIME";
const summaryStart = "Planted bugs: ";

/** Whether all bugs were tried. A run with a time limit can end before that, or leave out what a slow test is for. */
export const complete = ({ tried, planned, onlySlow }) =>
  tried === planned && !onlySlow.length;

/** Whether the tests noticed no bug at all, although every one was tried. One part of the bugs cannot say that. */
export const nothingNoticed = (report) =>
  complete(report) && !report.part && report.tried > 0 && !report.noticed;

/**
 * Whether the run proves that the tests miss a bug. A bug that the time limit left out is not among the missed ones, and
 * a test file that took no part could notice one of them.
 */
export const provesMiss = ({ missed, skipped }) =>
  missed.length > 0 && !skipped.length;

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
  `${missed.places.join(", ")}: no test and no invariant notices this planted bug: ${missed.bug}${evidence(missed)} ${missed.check}${missed.example ? ` ${missed.example}` : ""}`;

/** One sentence group for a bug whose effect nobody can tell from what changes in each run. */
const undecidedText = ({ places, bug, difference }) =>
  `${places.join(", ")}: no test and no invariant notices this planted bug: ${bug} Nobody can tell whether it changes an answer, because the answers differ from run to run: ${difference.what} gives ${quoted(difference.is)} or ${quoted(difference.was)}. Give the test fixed data.`;

const nothingText = ({ tried }) =>
  `No test and no invariant notices any of the ${tried} planted bugs, so nothing shows that they can fail. Compare an answer of the add-on with a value that the test works out itself, or list a bug that a test must notice in tests/planted.json.`;

/** What makes a run fail, by its code. */
const failures = (report) => [
  ...report.missed.map((item) => [missedCode, missedText(item)]),
  ...report.undecided.map((item) => [undecidedCode, undecidedText(item)]),
  ...(nothingNoticed(report) && !report.missed.length
    ? [[nothingCode, nothingText(report)]]
    : []),
];

/** Whether tests that the generator wrote can notice the missed bugs and only wait for the answers to compare. */
export const waitsForAnswers = ({ missed, unrecorded }) =>
  missed.length > 0 && unrecorded;

/** What to do before a test for one bug, when nobody recorded the answers yet. */
const firstStep = (report) =>
  waitsForAnswers(report)
    ? [
        `Do this first: run npm run answers, then read ${recordedAnswers} and correct the add-on where an answer is wrong. ${answersTest} runs the add-on in a workspace that has most of this data, and it compares nothing until then. Commit the file.`,
      ]
    : [];

/** The same step after `recordAnswers` did it: only a person or an agent can say whether the answers are right. */
const readStep = ({ shown, failed }) =>
  failed === undefined
    ? [
        `note These answers of the add-on are new in ${recordedAnswers}:`,
        shown,
        `note Read the answers above, which ${answersTest} compares from now on. They show what the add-on does, not what is right. Where one is wrong, correct the code and run npm run answers. Commit the file. Then run npm run verify again.`,
      ]
    : [
        `note Do this first: npm run answers fails, so ${answersTest} compares nothing. Correct what it says: ${failed}`,
      ];

/** The first failed test in the TAP output of a test file and its error, on one line. */
function failure(output) {
  const [, name, error] =
    /not ok \d+ - (.*)\n[^]*?error: (?:\|-)?([^]*?)\n\s*code:/.exec(output) ??
    [];
  return name && error
    ? `It failed in ${quoted(name)}: ${error.replace(/\s+/g, " ").trim().slice(0, 300)}`
    : `Its output ends with ${quoted(output.trim().slice(-300))}.`;
}

const some = (sites) =>
  sites.map(({ place, code }) => `${place} \`${code}\``).join(", ");

/** A test file that took no part. It fails no run by itself, but a missed bug can come from it. */
function leftOut({ test, output, unstable }) {
  const missed = "a bug that only this test notices counts as missed.";
  const why = unstable
    ? `${test} does not give the same result each time when another test runs beside it, so a failure of it proves nothing. It was not used against the planted bugs, so ${missed} Use free ports and own files, and do not wait for real time.`
    : `Run npm test: ${test} fails in an unchanged copy of the project, so it was not run against the planted bugs, and ${missed} If npm test passes, the test reads or changes the text of src, or it needs a file that the copy does not have, such as one in dist. List a bug of your own in tests/planted.json, and do not change src in a test.`;
  return [leftOutCode, `${why} ${failure(output)}`];
}

/** The numbers of a run in one sentence. */
function numbers(report) {
  const { tried, planned, noticed, missed, undecided, unseen, ms } = report;
  const of = complete(report)
    ? `${tried} tried`
    : `${tried} of ${planned} tried`;
  return (
    `${of}, ${noticed} noticed, ${missed.length} missed, ` +
    (undecided.length ? `${undecided.length} undecided, ` : "") +
    `${unseen.length} without a visible effect (${Math.round(ms / 1000)} s).`
  );
}

/** The line with the numbers. That of a part begins in another way, so nobody takes it for an answer about all bugs. */
function summary(report) {
  if (!report.part) return summaryStart + numbers(report);
  const { number, of } = report.part;
  return `Planted bugs, part ${number} of ${of}: ${report.planned ? numbers(report) : "this part has no bug."}`;
}

const noTest = (worker) => (worker ? "No test in Node" : "No test");

/** What the tests do not show, although it is no failure. */
const notes = ({ untested, unreached, untried, slow, onlySlow, worker }) => [
  ...(untested.length
    ? [
        `${noTest(worker)} has a value exactly on these limits, or a number that changes these results, so no bug was tried there: ${some(untested)}.`,
      ]
    : []),
  ...(unreached.length
    ? [
        `${noTest(worker)} runs these comparisons and lengths: ${some(unreached)}.`,
      ]
    : []),
  ...(untried.length
    ? [
        `No bug was tried here, because a run takes at most 20 places of the add-on's own code: ${some(untried)}.`,
      ]
    : []),
  ...(slow.length
    ? [`Too slow for the time limit, so not used: ${slow.join(", ")}.`]
    : []),
  ...(onlySlow.length
    ? [
        `Not tried, because only a file that is too slow could notice a bug there: ${[...new Set(onlySlow)].join(", ")}.`,
      ]
    : []),
  ...(worker
    ? [
        "This check records only what runs in Node. A test that runs the add-on in a Worker counts when it fails.",
      ]
    : []),
];

/** The lines that `create-clockify-addon --planted` prints. */
export const plantedLines = (report) => [
  ...[...report.skipped.map(leftOut), ...failures(report)].map(
    ([code, text]) =>
      `${code === missedCode && provesMiss(report) ? "error" : "warning"} ${code} ${text}`,
  ),
  ...(report.recorded ? [] : firstStep(report).map((text) => `note ${text}`)),
  ...report.unseen.map(
    ({
      places,
      bug,
      why = `This changed nothing that a test ${report.worker ? "in Node " : ""}could see.`,
    }) => `note ${places.join(", ")}: ${bug} ${why}`,
  ),
  ...notes(report).map((text) => `note ${text}`),
  ...(complete(report)
    ? []
    : ["note The time limit left bugs out. npm run ready tries every bug."]),
  ...(report.recorded ? readStep(report.recorded) : []),
  summary(report),
  // The last line of npm run verify, which passes also when this check proved nothing.
  ...(report.planned && !report.tried
    ? [
        `warning ${nothingTriedCode} 0 of ${report.planned} bugs tried in ${Math.round(report.ms / 1000)} s: this run proves nothing about the tests. Run npm run planted.`,
      ]
    : []),
];

/** The report as a check of --ready and of --workflow verify. It names each test that took no part, also when it passes. */
export const plantedCheck = (report) => {
  const unused = report.skipped.map((test) => leftOut(test).join(" "));
  return report.ok
    ? {
        ok: true,
        message: [
          [summaryStart + numbers(report), ...notes(report)].join(" "),
          ...unused,
        ].join("\n"),
      }
    : {
        ok: false,
        message: [
          ...unused,
          ...failures(report).map((line) => line.join(" ")),
          ...firstStep(report),
        ].join("\n"),
      };
};

/**
 * What the output of `npm run verify` says about the planted bugs, or undefined when its time limit ended the run
 * before every bug was tried.
 */
export function plantedVerdict(output) {
  const lines = output.split("\n");
  const summary = lines.find((line) => line.startsWith(summaryStart));
  if (!summary || /^\D*\d+ of \d+ tried/.test(summary)) return;
  const found = (codes) =>
    lines
      .map((line) => line.replace(/^(?:error|warning) /, ""))
      .filter((line) => codes.some((code) => line.startsWith(code + " ")));
  const failing = [missedCode, undecidedCode, nothingCode];
  const ok = !found(failing).length;
  return {
    ok,
    message: [
      ...(ok ? [summary] : []),
      ...found([leftOutCode, ...failing]),
    ].join("\n"),
  };
}
