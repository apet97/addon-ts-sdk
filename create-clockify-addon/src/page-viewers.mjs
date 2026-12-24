/** Whether a plain member sees a result on a page or a view although the spec records that only admins may see it. */
import { recordReads } from "./decisions.mjs";
import { changesOf, sameWords, shownText } from "./outage-pages.mjs";
import { verdict } from "./verdict.mjs";

/** The answers to "people.viewers" that let no plain member see a record in the add-on. */
const closed = new Set(["admins", "owner", "recipients"]);

/** The letters and digits of a text. An answer in JSON escapes the quotes of a name, and a page does not. */
const plain = (text) => text.replace(/&\w+;|\W/g, "");

/**
 * Open each page and view that is for everyone as a plain member. `openAll` gives each with its name, and `quietly`
 * makes a visit that is no finding of another check. A page for everyone answers a member in any case, so only what it
 * shows counts: the rows of an operation in `recordReads`, which the page then lacks when Clockify has none, and the
 * name of another person. A form for everyone can offer names or show rows on purpose, so one of the two is a warning.
 */
export async function pageViewers({
  choice,
  links,
  openAll,
  quietly,
  traffic,
  clock,
}) {
  const failures = [];
  const warnings = [];
  let opened = 0;
  const others = clock.state.users
    .filter(({ id, name }) => id !== clock.userId && name)
    .map(({ name }) => plain(name));
  if (closed.has(choice))
    await openAll(
      async (name, open) => {
        opened++;
        const { value: page, calls } = await quietly(() =>
          traffic.during(name, open),
        );
        if (!page.ok) return;
        const text = await shownText(page);
        const visit = async (act) => shownText(await quietly(act));
        /** The words that differ between two visits, such as a random ID. They are no row. */
        let changing;
        const shown = [];
        for (const operation of recordReads) {
          if (!calls.some((call) => call.operation === operation)) continue;
          const { page: without, emptied } = await quietly(() =>
            traffic.withoutRecords(open, operation),
          );
          if (!emptied.length) continue;
          changing ??= changesOf(text, await visit(open));
          if (!sameWords(text, await shownText(without), changing))
            shown.push(operation);
        }
        const people = plain(text);
        const named = others.some((other) => people.includes(other));
        if (shown.length && named)
          failures.push(`${name} (${shown.join(" and ")})`);
        else if (shown.length)
          warnings.push(`${name} (${shown.join(" and ")})`);
        else if (named) warnings.push(`${name} (the name of another person)`);
      },
      { role: "member" },
    );
  const recorded = `\`people.viewers\` is \`${choice}\` in the spec`;
  return verdict("pages.viewers", {
    none: !closed.has(choice)
      ? "The spec does not record that only admins may see the result."
      : opened || links.length
        ? undefined
        : "The add-on has no page, view or link that is not for admins.",
    failures,
    failed: `${recorded}, and a plain member sees the records of other people on these. Set accessLevel ADMINS there, show a member nothing of it, or correct the decision:`,
    warnings,
    warned: `${recorded}, and a plain member who opens these sees what stands behind each. Set accessLevel ADMINS there, or correct the decision, unless this is no part of the result:`,
    unseen:
      choice !== "recipients" && closed.has(choice) && links.length
        ? `${recorded}, but whoever holds the link ${links.join(", ")} sees what it shows. The choice for that is \`recipients\`.`
        : undefined,
    passed:
      "A plain member sees no record on a page or view, as the spec records.",
  });
}
