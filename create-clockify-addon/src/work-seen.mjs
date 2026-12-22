import { verdict } from "./verdict.mjs";

const sentences = (parts) => parts.filter(Boolean).join(" ");
const both = (parts) => parts.filter(Boolean).join(" and ");
const unique = (items) => [...new Set(items)];
const named = (items) => unique(items).join(", ");

/** The operations that write money, and what each writes. */
const moneyed = [
  ["expense", /^expenses\./],
  ["payment", /^invoicePayments\./],
  ["invoice", /^invoice/],
  ["rate", /Rate$/],
];
const shownAmounts = 3;
const hollow = "So the other checks say only that nothing broke.";

/**
 * The money that a write left in Clockify: what it is, its amount in the smallest unit of the currency, and the currency.
 * `answer` is the text that Clockify answered, so an amount that the add-on sent in the wrong unit shows here. An expense
 * names no currency, because it has the one of the workspace, which `home` gives. Clockify answers a payment and a rate
 * with the whole record around them, and takes their amount as `sent` has it.
 */
export function moneyOf(operation, sent, answer, home) {
  const [kind] = moneyed.find(([, writes]) => writes.test(operation)) ?? [];
  const record = kind && answer && JSON.parse(answer);
  if (!record) return undefined;
  const { amount, currency } =
    kind === "expense"
      ? { amount: record.total, currency: home?.() }
      : kind === "invoice"
        ? record
        : { currency: record.currency, ...(sent && JSON.parse(sent)) };
  if (typeof amount !== "number") return undefined;
  const rate = new RegExp(`"amount":${amount},"currency":"(\\w+)"`);
  return { kind, amount, currency: currency ?? rate.exec(answer)?.[1] };
}

/** An amount as Clockify shows it, such as 2,500.00 USD. */
const shown = ({ amount, currency }) =>
  sentences([
    (amount / 100).toLocaleString("en-US", { minimumFractionDigits: 2 }),
    currency,
  ]);

/** Each write with its number and its money, as "expenses.create: 1 expense of 2,500.00 USD; tags.create: 2". */
const counted = (writes) =>
  [...Map.groupBy(writes, ({ operation }) => operation)]
    .map(([operation, all]) => {
      const moneys = all.flatMap(({ money }) => money ?? []);
      if (!moneys.length) return `${operation}: ${all.length}`;
      const what = moneys[0].kind + (all.length > 1 ? "s" : "");
      const amounts = unique(moneys.map(shown));
      const more = amounts.length > shownAmounts ? " and others" : "";
      return `${operation}: ${all.length} ${what} of ${amounts.slice(0, shownAmounts).join(", ")}${more}`;
    })
    .join("; ");

/** Those of `jobs` that ended well in a test of the project and called one of their `uses` there. */
const shownJobs = (jobs, { job: runs = [] } = {}) =>
  jobs.filter(({ job, uses }) =>
    runs.some(
      ({ name, calls }) =>
        name === job &&
        (!uses.length || calls.some((operation) => uses.includes(operation))),
    ),
  );

/**
 * The verdict about the jobs of the add-on. `open` holds each run that did not show the work of its job, with a text
 * about it. A test of the project that shows the job at work settles all of them.
 */
export function jobsCheck(found, tests) {
  const { jobs, failures, open } = found;
  const own = shownJobs(open, tests);
  const left = open.filter((run) => !own.includes(run));
  return {
    ...verdict("jobs.work", {
      none: jobs ? undefined : "The add-on has no job.",
      failures,
      failed: "These jobs did not succeed:",
      warnings: left.map(({ text }) => text),
      warned:
        "This run did not show the work of these jobs. A job that fails, or that returns before its first call, proves nothing, so test each with the settings and records it needs:",
      passed: `Every job ran without an error and called Clockify where its uses say so${own.length ? `, these only in the project's own tests: ${named(own.map(({ job }) => job))}` : ""}.`,
    }),
    ...(left.length && { found }),
  };
}

/**
 * Whether the add-on did its work at all. Every other check can pass while nothing happens: a job that finds no settings
 * ends well, and an action that refuses each request changes nothing.
 *
 * `declared` holds the write operations of the add-on, and `written` each write that Clockify took in the run, with its
 * operation and its `money`. `jobs` holds its jobs and `worked` the names of those that did what they declare. `tests`
 * is what the project's own tests showed, and `note` says how they ended. When neither the run nor a test made one of
 * the declared writes, nothing shows that the add-on works.
 */
export function workSeen(found, tests, note = "") {
  const { declared, written, jobs, worked } = found;
  const id = "work.seen";
  const names = jobs.map(({ job }) => job);
  const made = written.map(({ operation }) => operation);
  if (!declared.length && !jobs.length)
    return {
      id,
      status: "skip",
      message: "The add-on writes nothing to Clockify and has no job.",
    };
  const work = (writes, done) =>
    both([
      writes.length && `writes to Clockify (${counted(writes)})`,
      done.length && `work of jobs (${named(done)})`,
    ]);
  if (declared.length ? written.length : worked.length) {
    const unseen = [
      ...declared.filter((operation) => !made.includes(operation)),
      ...names.filter((job) => !worked.includes(job)),
    ];
    return {
      id,
      status: "pass",
      message: sentences([
        `This run saw ${work(written, worked)}.`,
        unseen.length &&
          `It did not see ${named(unseen)}: only your own tests can show ${unseen.length > 1 ? "them" : "it"}.`,
      ]),
    };
  }
  const saw = worked.length
    ? `This run saw work of jobs (${named(worked)}), but no write to Clockify (${named(declared)}).`
    : `This run saw no work of the add-on: ${both([
        declared.length && `no write to Clockify (${named(declared)})`,
        jobs.length && `no work of a job (${named(names)})`,
      ])}.`;
  const writes = (tests?.write ?? []).filter(({ operation }) =>
    declared.includes(operation),
  );
  const done = shownJobs(jobs, tests).map(({ job }) => job);
  if (declared.length ? writes.length : done.length)
    return {
      id,
      status: "pass",
      message: `${saw} Only the project's own tests show ${work(writes, done)}.`,
    };
  const reasons = new Map(
    (tests?.untried ?? []).map(({ operation, reason }) => [operation, reason]),
  );
  // The author said for each write why no test makes it.
  if (declared.length && declared.every((name) => reasons.has(name)))
    return {
      id,
      status: "warn",
      message: `${saw} ${hollow} The project says why no run of its rules makes the write: ${declared.map((name) => `${name} (${reasons.get(name)})`).join("; ")}.`,
    };
  if (tests && declared.length)
    return {
      id,
      status: "fail",
      message: `${saw} No test of the project showed such a write either.${note} So nothing shows that the add-on works. Write a test with the settings and records that the write needs, and check there what Clockify holds after it. Start the add-on there with tests/twin.ts or openTwin: another start is not seen, and an answer that the test gives in the place of Clockify shows nothing.`,
      found,
    };
  return {
    id,
    status: "warn",
    message: `${saw} ${hollow} Show the work in a test of your own, with the settings and records that it needs.`,
    found,
  };
}
