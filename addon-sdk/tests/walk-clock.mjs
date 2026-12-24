// Loaded into the processes of `--ready` by the tests that need its walk through a week to see each day. The walk ends
// after 30 seconds by performance.now(), so on a busy machine it can end before the seventh day. Here each look of the
// walk at that clock takes two seconds, so it makes the same number of steps on each machine. worker-load.test.ts tests
// the limit of time itself.
const { now } = performance;
const lookMs = 2_000;
let walked = 0;
performance.now = () =>
  new Error().stack?.includes("/worker-load.mjs") ? (walked += lookMs) : now.call(performance);
