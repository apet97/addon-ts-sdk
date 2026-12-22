/**
 * Divide items into parts that take about the same time: the slowest item first, each into the part with the least time
 * so far. Each CI job divides all items for itself, so their order must not matter: the name decides between two items
 * of the same time.
 *
 * @template T
 * @param {readonly T[]} items
 * @param {number} count
 * @param {(item: T) => number} time
 * @param {(item: T) => string} name
 * @returns {T[][]}
 */
export function divide(items, count, time, name) {
  const parts = Array.from({ length: count }, () => ({
    time: 0,
    items: /** @type {T[]} */ ([]),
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
