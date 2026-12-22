const sentences = (parts) => parts.filter(Boolean).join(" ");
const named = (items) => [...new Set(items)].join(", ");

/**
 * Whether the run saw the add-on do its work at all. Every other check can pass while nothing happens: a job that finds
 * no settings ends well, and an action that refuses each request changes nothing.
 *
 * `declared` holds the write operations of the add-on and `written` those that Clockify took. `jobs` holds the names of
 * its jobs and `worked` those that did what they declare.
 */
export function workSeen({ declared, written, jobs, worked }) {
  const id = "work.seen";
  const missing = declared.filter((operation) => !written.includes(operation));
  const idle = jobs.filter((job) => !worked.includes(job));
  if (!declared.length && !jobs.length)
    return {
      id,
      status: "skip",
      message: "The add-on writes nothing to Clockify and has no job.",
    };
  if (!written.length && !worked.length)
    return {
      id,
      status: "warn",
      message: sentences([
        "This run saw no work of the add-on:",
        [
          declared.length && `no write to Clockify (${named(declared)})`,
          jobs.length && `no work of a job (${named(jobs)})`,
        ]
          .filter(Boolean)
          .join(" and ") + ".",
        "So the other checks say only that nothing broke. Show the work in a test of your own, with the settings and records that it needs.",
      ]),
    };
  return {
    id,
    status: "pass",
    message: sentences([
      `This run saw ${[
        written.length && `writes to Clockify (${named(written)})`,
        worked.length && `work of jobs (${named(worked)})`,
      ]
        .filter(Boolean)
        .join(" and ")}.`,
      (missing.length || idle.length) &&
        `It did not see ${named([...missing, ...idle])}: only your own tests can show ${missing.length + idle.length > 1 ? "them" : "it"}.`,
    ]),
  };
}
