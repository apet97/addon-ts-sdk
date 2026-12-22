export function divide<T>(
  items: readonly T[],
  count: number,
  time: (item: T) => number,
  name: (item: T) => string,
): T[][];
