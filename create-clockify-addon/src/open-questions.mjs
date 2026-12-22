import { decisionPoints } from "./decisions.mjs";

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

const counted = (count) => `${count} question${count === 1 ? "" : "s"}`;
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
    `${counted(open.length)} ${open.length === 1 ? "is" : "are"} open in addon.spec.json: the code follows a choice that nobody made. Set "choice" to the answer and "by" to "answered". Where the answer is another value, change the code and workflow/invariants.ts too.`,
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

/** The line of `--check`, which accepts open questions, so that the work can go on. `decisions` are its report's. */
export function openLine(decisions) {
  const open = decisions.filter(({ by }) => by === "open");
  return (
    open.length > 0 &&
    `open ${counted(open.length)} in addon.spec.json: ${open.map(({ id }) => id).join(", ")}. --ready and --deploy refuse until each has an answer.`
  );
}

/** The readiness check: a question without an answer is work that is not done. */
export function decisionsRule(spec) {
  const message = openQuestions(spec);
  return {
    id: "decisions",
    status: message ? "fail" : "pass",
    message: message ?? "No question of the spec is open.",
  };
}
