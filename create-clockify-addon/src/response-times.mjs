/**
 * The requests that took longer than `budget` milliseconds, with their time. A request that the check sent several times
 * counts when it was slow at least twice: one slow answer among others comes from this machine, which had other work.
 */
export function slowRequests(timings, budget) {
  const times = Map.groupBy(timings, ({ label }) => label);
  return [...times].flatMap(([label, all]) => {
    const [slowest, second = slowest] = all
      .map(({ ms }) => ms)
      .sort((a, b) => b - a);
    return second > budget ? [`${label} (${Math.round(second)} ms)`] : [];
  });
}
