import { decisionPoints } from "./decisions.mjs";
import { counted } from "./text.mjs";

/** Each decision and question of a spec with `by: "open"`: the code follows its choice, and nobody made it. */
function openIn({ decisions, questions }) {
  return [
    ...decisionPoints.map(({ id, options, suggestion }) => ({
      field: `decisions["${id}"]`,
      values: options.map((option) => option.id),
      usual: suggestion?.choice,
      entry: decisions?.[id],
    })),
    ...Object.entries(questions ?? {}).map(([id, entry]) => ({
      field: `questions.${id}`,
      values: Object.keys(entry.options ?? {}),
      entry,
    })),
  ].filter(({ entry }) => entry?.by === "open");
}

const lines = (questions) =>
  questions.map(
    ({ field, values, usual, entry }) =>
      `- ${field}: ${values.join(" | ")} (now ${entry.choice}${usual ? `, usual: ${usual}` : ""})`,
  );

/**
 * The open questions of a spec, with the field and the values of each answer, or undefined without one. The author may
 * take the usual default of a decision that has one. Only the requester knows the others.
 */
export function openQuestions(spec) {
  const open = openIn(spec);
  if (!open.length) return;
  const ask = open.filter(({ usual }) => !usual);
  const take = open.filter(({ usual }) => usual);
  return [
    `${counted(open.length, "question")} ${open.length === 1 ? "is" : "are"} open in addon.spec.json: the code follows a choice that nobody made. Set "choice" to the answer and "by" to "answered". Where the answer is another value, change the code and workflow/invariants.ts too.`,
    ...(ask.length
      ? ["Find the answer in the request, or ask the requester:", ...lines(ask)]
      : []),
    ...(take.length
      ? [
          'You may decide these yourself. Take the usual value, set "by" to "defaulted" and write a "reason":',
          ...lines(take),
        ]
      : []),
  ].join("\n");
}

/** The open questions of a proposal, first those that only the requester can answer, then those that have a usual value. */
export function whoAnswers(open) {
  const usual = new Map(
    decisionPoints.map(({ id, suggestion }) => [id, suggestion?.choice]),
  );
  const ask = open.filter(({ id }) => !usual.get(id));
  const take = open.filter(({ id }) => usual.get(id));
  return [
    ...(ask.length
      ? [
          `${counted(ask.length, "open question")} for the requester: ${ask.map(({ id }) => id).join(", ")}. Find each answer in the request, or ask.`,
        ]
      : []),
    ...(take.length
      ? [
          `${counted(take.length, "open question")} with a usual value that you may take: ${take.map(({ id }) => `${id} (${usual.get(id)})`).join(", ")}.`,
        ]
      : []),
  ];
}

/** The line of `--check`, which accepts open questions, so that the work can go on. `decisions` are its report's. */
export function openLine(decisions) {
  const open = decisions.filter(({ by }) => by === "open");
  return (
    open.length > 0 &&
    `open ${counted(open.length, "question")} in addon.spec.json: ${open.map(({ id }) => id).join(", ")}. --ready and --deploy refuse until each has an answer.`
  );
}

/** The values that `choice` can have. A question without an entry is always one of the kit. */
const choicesOf = (decision) =>
  decisionPoints
    .find(({ id }) => id === decision)
    .options.map(({ id }) => id)
    .join(" | ");

/**
 * The questions that the spec raises and that have no entry in it, as `--workflow propose` asks them. A project without
 * a proposal never sees that list.
 */
export function neverAsked(decisions) {
  const missing = decisions.filter(({ open, by }) => open && !by);
  if (!missing.length) return;
  return [
    `This spec raises ${counted(missing.length, "question")} without an answer in "decisions" of addon.spec.json, so nobody checked that the code does what the requester wants. Find each answer in the request, or ask the requester. Then record it there, and test it:`,
    ...missing.map(
      ({ id, question, triggers }) =>
        `- ${id}: ${question} (${triggers.join("; ")}) "choice" is ${choicesOf(id)}.`,
    ),
  ].join("\n");
}

/**
 * The readiness check: a question that the spec holds as open is work that is not done. One that nobody asked is a
 * warning. `decisions` are the report's of the spec check, or undefined when that check failed.
 */
export function decisionsRule(spec, decisions) {
  const open = openQuestions(spec);
  const missing = decisions && neverAsked(decisions);
  const message = [open, missing].filter(Boolean).join("\n");
  return {
    id: "decisions",
    status: open ? "fail" : missing ? "warn" : "pass",
    message:
      message ||
      (decisions
        ? "No question of the spec is open."
        : 'No entry of the spec has "by": "open". Repair the check "spec" to see whether the spec raises other questions.'),
  };
}
