/** Whether the pages of an add-on still open, and soon enough, in a workspace with many people, and what its jobs ask there. */
import { verdict } from "./verdict.mjs";
import { people } from "./worker-load.mjs";

/** How many requests a second Clockify takes from an add-on in one workspace. */
const requestsPerSecond = 50;

/**
 * The verdict about the pages and views in that workspace. Each visit has its `name`, its `calls`, and why it `broke`
 * when it worked before, with few people. A page that needs the requests is right, so their number is a warning.
 */
export function pagesCheck(visits) {
  const slow = visits
    .map(({ name, calls }) => ({
      name,
      requests: calls.filter(({ operation }) => operation).length,
    }))
    .filter(({ requests }) => requests >= people / 2);
  return verdict("pages.people", {
    none: visits.length ? undefined : "The add-on has no page or view.",
    failures: visits.flatMap(({ name, broke }) =>
      broke ? [`${name} (${broke})`] : [],
    ),
    failed: `These open with a few people and break with ${people}:`,
    warnings: slow.map(
      ({ name, requests }) =>
        `${name} (${requests} requests, at least ${Math.floor(requests / requestsPerSecond)} seconds)`,
    ),
    warned: `In a workspace with ${people} people these ask Clockify about once for each person. Clockify takes ${requestsPerSecond} requests a second from an add-on, so whoever opens them waits. Read everybody at once with a report, such as ctx.clockify.reports.summary, or let a job store the numbers and let the page read them. A page that needs each request can stay as it is:`,
    passed: `In a workspace with ${people} people no page or view asks Clockify once for each person.`,
  });
}

/** A job that starts at least so often takes requests from the pages all day. */
export const oftenMinutes = 15;
/** One request for each person is often the only way, and a second one can be too. */
const requestsEach = 2;

/** The verdict about the jobs that start every few minutes. Each has its name and its `runs` in that workspace. */
export function oftenCheck(jobs) {
  const most = jobs.map(({ job, runs }) => ({
    job,
    requests: Math.max(
      0,
      ...runs.map(
        ({ calls }) => calls.filter(({ operation }) => operation).length,
      ),
    ),
  }));
  return verdict("jobs.requests", {
    none: most.some(({ requests }) => requests)
      ? undefined
      : "No job that starts every few minutes called Clockify in the workspace with many people.",
    failures: [],
    warnings: most
      .filter(({ requests }) => requests > people * requestsEach)
      .map(
        ({ job, requests }) =>
          `${job} (${requests} requests in one run, at least ${Math.floor(requests / requestsPerSecond)} seconds)`,
      ),
    warned: `In a workspace with ${people} people these jobs ask Clockify more than ${requestsEach} times for each person, and they start every ${oftenMinutes} minutes or more often. Clockify takes ${requestsPerSecond} requests a second from an add-on, so the pages wait while such a job runs. Read a person once in a run, keep what seldom changes in a table, or start the job less often:`,
    passed: `In a workspace with ${people} people no job that starts every few minutes asks Clockify more than ${requestsEach} times for each person.`,
  });
}
