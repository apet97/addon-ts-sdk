import { cloneOf } from "./planted/clone.mjs";
import { partsOf } from "./page-forms.mjs";

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const counts = new Set(["total", "count"]);

/** The answer of a list or a report as Clockify gives it when there are no records. */
export function withoutRows(answer) {
  if (Array.isArray(answer)) return [];
  if (!isObject(answer)) return answer;
  return Object.fromEntries(
    Object.entries(answer).map(([name, value]) => [
      name,
      counts.has(name) && typeof value === "number" ? 0 : withoutRows(value),
    ]),
  );
}

/** The text that a person reads on a page, or the whole answer of a view. */
export async function shownText(response) {
  const body = await cloneOf(response).text();
  if (!response.headers.get("content-type")?.startsWith("text/html"))
    return body;
  const texts = [...partsOf(body)].map(({ text = " " }) => text);
  return texts.join("").replace(/\s+/g, " ").trim();
}
/** The same of an answer with success, or undefined. */
const textOf = async (response) =>
  response.ok ? shownText(response) : undefined;

/** The words, numbers and signs of a text. A time or a random ID keeps its number of them. */
const wordsOf = (text) => text.match(/\w+|[^\w\s]/g) ?? [];
/** Whether two texts have the same words, apart from the places of `changing`. */
const sameWords = (one, other, changing = new Set()) => {
  const [a, b] = [wordsOf(one), wordsOf(other)];
  return (
    a.length === b.length &&
    a.every((word, place) => word === b[place] || changing.has(place))
  );
};
/** The places of the words that differ between two texts, when both have as many words. */
function changesOf(one, other) {
  const [a, b] = [wordsOf(one), wordsOf(other)];
  return new Set(
    a.length === b.length
      ? [...a.keys()].filter((place) => a[place] !== b[place])
      : [],
  );
}

/**
 * Whether a page or a view hides that Clockify failed. `failed` is the page while Clockify refused its reads. It hides the failure
 * when it reads like the page of a workspace without records, although the lists have rows that it shows otherwise.
 * `empty()` opens the page with empty lists and gives it with the operations `emptied`, and `usual()` opens it with
 * the real ones. Both are needed only for a page that answered. `later()` lets time pass: a second empty page shows
 * which words change by themselves, such as a time, and they do not count. The result names the emptied operations.
 */
export async function hiddenFailure(failed, { empty, usual, later }) {
  const shown = await textOf(failed);
  if (shown === undefined) return undefined;
  const { page, emptied } = await empty();
  const without = await textOf(page);
  let changing;
  // Most pages that differ here say that Clockify failed, and then they have more words or fewer.
  if (
    emptied.length &&
    without !== undefined &&
    shown !== without &&
    wordsOf(shown).length === wordsOf(without).length
  ) {
    await later();
    changing = changesOf(without, (await textOf((await empty()).page)) ?? "");
  }
  // The usual page comes last: a page that keeps what it read has the real rows again then.
  const real = await textOf(await usual());
  const same =
    emptied.length > 0 &&
    without !== undefined &&
    sameWords(shown, without, changing);
  // A page that never shows these rows says nothing wrong without them.
  return same && real !== undefined && !sameWords(real, shown, changing)
    ? emptied
    : undefined;
}

/** Add to the verdict about pages that break the pages that hide a failure: `{ name, statuses, emptied }`. */
export function withHidden(check, hidden) {
  if (!hidden.length) return check;
  const pages = hidden.map(
    ({ name, statuses, emptied }) =>
      `${name} shows no rows of ${emptied.join(", ")}, though Clockify answered ${statuses.join(" and ")}`,
  );
  const message =
    "These pages, views and links hide that Clockify did not answer. They read as if the workspace had no such records, and a person " +
    `or a calendar that reads the link believes that: ${pages.join("; ")}. Do not catch Clockify's error: the kit then says what happened. ` +
    "Or say on the page that Clockify did not answer, and give a view a field for it.";
  return {
    ...check,
    status: "fail",
    message: check.status === "fail" ? `${check.message} ${message}` : message,
  };
}
