type Kind = "tests" | "projects";
export const times: Readonly<Record<Kind, Readonly<Record<string, number>>>>;
export const secondsOf: (kind: Kind, name: string) => number;
export function divide<T>(
  items: readonly T[],
  count: number,
  time: (item: T) => number,
  name: (item: T) => string,
): T[][];
