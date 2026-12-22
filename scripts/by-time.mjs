import { readFileSync } from "node:fs";

/**
 * How many seconds the work of the CI jobs took: each slow test file (`tests`), and each example and shape with all its
 * planted bugs (`projects`). `npm run ci:times -- <run>` writes this table from CI runs. It is in the repository and not in
 * a cache: each job divides the work for itself, and two jobs with other times could both leave something out.
 */
export const times = JSON.parse(
  readFileSync(new URL("./ci-times.json", import.meta.url), "utf8"),
);

/** What has no entry counts as a usual one, so a new test file or example needs none. */
const usual = { tests: 8, projects: 150 };

/** A wrong number only makes the parts uneven. */
export const secondsOf = (kind, name) => times[kind][name] ?? usual[kind];

/**
 * Divide items into parts that take about the same time: the slowest item first, each into the part with the least time
 * so far. Each CI job divides all items for itself, so their order must not matter: the name decides between two items
 * of the same time.
 */
export function divide(items, count, time, name) {
  const parts = Array.from({ length: count }, () => ({
    time: 0,
    items: [],
  }));
  for (const item of [...items].sort(
    (a, b) => time(b) - time(a) || (name(a) < name(b) ? -1 : 1),
  )) {
    const least = parts.reduce((one, other) =>
      other.time < one.time ? other : one,
    );
    least.time += time(item);
    least.items.push(item);
  }
  return parts.map((part) => part.items);
}
