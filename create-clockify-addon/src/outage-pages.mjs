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

/** The text that a person reads on a page, or the whole answer of a view. An answer without success has none. */
async function textOf(response) {
  if (!response.ok) return undefined;
  const body = await cloneOf(response).text();
  if (!response.headers.get("content-type")?.startsWith("text/html"))
    return body;
  const texts = [...partsOf(body)].map(({ text = " " }) => text);
  return texts.join("").replace(/\s+/g, " ").trim();
}

/**
 * Whether a page or a view hides that Clockify failed. `failed` is the page while Clockify refused its reads. It hides the failure
 * when it reads like the page of a workspace without records, although the lists have rows that it shows otherwise.
 * `empty()` opens the page with empty lists and gives it with the operations `emptied`, and `usual()` opens it with
 * the real ones. Both are needed only for a page that answered. The result names the emptied operations.
 */
export async function hiddenFailure(failed, { empty, usual }) {
  const shown = await textOf(failed);
  if (shown === undefined) return undefined;
  const { page, emptied } = await empty();
  // The usual page comes last: a page that keeps what it read has the real rows again then.
  const real = await textOf(await usual());
  const same = emptied.length > 0 && shown === (await textOf(page));
  // A page that never shows these rows says nothing wrong without them.
  return same && real !== undefined && real !== shown ? emptied : undefined;
}

/** Add to the verdict about pages that break the pages that hide a failure: `{ name, statuses, emptied }`. */
export function withHidden(check, hidden) {
  if (!hidden.length) return check;
  const pages = hidden.map(
    ({ name, statuses, emptied }) =>
      `${name} shows no rows of ${emptied.join(", ")}, though Clockify answered ${statuses.join(" and ")}`,
  );
  const message =
    "These pages and views hide that Clockify did not answer. They read as if the workspace had no such records, and a person " +
    `believes that: ${pages.join("; ")}. Do not catch Clockify's error: the kit then says what happened. ` +
    "Or say on the page that Clockify did not answer, and give a view a field for it.";
  return {
    ...check,
    status: "fail",
    message: check.status === "fail" ? `${check.message} ${message}` : message,
  };
}
