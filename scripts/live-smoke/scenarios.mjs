// What each example does with real records. A run touches only the records that it makes itself, for the person of the
// key. `docs/maintainers/quality-gates.md` says how, and what a scenario leaves out for that reason.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The Monday, five weeks ago or a little more, in UTC. */
const oldMonday = () => {
  const day = Math.floor(Date.now() / DAY) * DAY - 5 * 7 * DAY;
  return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
};
const day = (at) => new Date(at).toISOString().slice(0, 10);
const hidden = (html, field) =>
  new RegExp(`name="${field}"[^>]*value="([^"]+)"`).exec(html)?.[1];
const check = (holds, what) => {
  if (!holds) throw new Error(what);
};

/**
 * Of each scenario: the page that `shows` opens, the start of its time entry (default: two hours ago), whether it needs a
 * client for its project, and what it does.
 */
export const scenarios = {
  "short-entries": {
    page: "/components/review",
    async run({ entry, shows }) {
      await entry.create(60);
      await shows("the entry of one minute", (text) =>
        text.includes("1 min 0 s"),
      );
      await entry.change(1800);
      await shows("no short entry", (text) =>
        text.includes("No short entries."),
      );
    },
  },
  "time-ledger": {
    page: "/components/ledger",
    async run({ entry, press, shows }) {
      const entries = (text) =>
        Number(/(\d+) finished entries/.exec(text)?.[1]);
      await entry.create(5400);
      await shows("one entry of 1.50 hours", (text) =>
        text.includes("1 finished entries, 1.50 hours in total."),
      );
      await press("/actions/backfill", {});
      await shows(
        "the older entries that the job read",
        (text) => entries(text) > 1,
      );
    },
  },
  "approval-payroll": {
    page: "/components/payroll",
    start: () => oldMonday() + 9 * HOUR,
    async run({ entry, press, shows, person }) {
      const period = day(oldMonday());
      await press("/actions/save", {
        [`manager-${person.id}`]: true,
        destination: "",
      });
      await entry.create(5400);
      await press("/actions/prepare", { period });
      const page = await shows("the prepared week", (text) =>
        text.includes(`Approve ${period}`),
      );
      await press("/actions/approve", {
        period,
        digest: hidden(page.html, "digest"),
      });
      await shows("the approval", (text) =>
        text.includes("Waiting for payroll."),
      );
      await entry.change(7200);
      await shows("that the approval no longer counts", (text) =>
        text.includes(
          "The time changed after the period was prepared or approved.",
        ),
      );
    },
  },
  "workspace-doctor": {
    page: "/components/doctor",
    start: () => oldMonday() + 9 * HOUR,
    async run({ entry, press, shows }) {
      await entry.create(5400, { billable: false });
      const asked = day(oldMonday());
      const { diagnosis } = await press("/actions/diagnose", {
        symptom: "Wrong amounts",
        member: "",
        from: asked,
        to: asked,
      });
      check(
        diagnosis.findings.some(({ cause }) => cause === "not-billable"),
        `It found ${diagnosis.findings.map(({ cause }) => cause).join(", ") || "no cause"}.`,
      );
      await shows(
        "the time that is not billable, with the entry as evidence",
        (text) =>
          text.includes("Some time is not billable") &&
          text.includes("Entry &quot;zz-live-smoke&quot;"),
      );
    },
  },
  "data-feeds": {
    page: "/components/feeds",
    start: () => oldMonday() + 9 * HOUR,
    async run({ entry, project, press, eventually, visit }) {
      await entry.create(5400);
      const asked = day(oldMonday());
      const { feed, url } = await press("/actions/create", {
        name: "zz-live-smoke",
        metrics: "duration",
        by: "project",
        range: "fixed",
        days: 30,
        from: asked,
        through: asked,
        timeZone: "UTC",
        projects: [project.id],
        clients: [],
        users: [],
        format: "csv",
      });
      const serves = async (address) => {
        const answer = await visit(address);
        const csv = await answer.text();
        if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
        return csv.includes(`${project.id},${project.name},duration`) && csv;
      };
      const refused = async (address) => (await visit(address)).status === 401;
      const csv = await eventually(
        "The feed gives the time of the project",
        () => serves(url),
      );
      check(/duration,\w+,,(1\.5|5400|90),known/.test(csv), csv);
      const next = await press("/actions/rotate", { feed });
      await eventually("The new address of the feed works", () =>
        serves(next.url),
      );
      await eventually("The old address is refused", () => refused(url));
      await press("/actions/revoke", { feed });
      await eventually("After the revocation the feed is refused", () =>
        refused(next.url),
      );
    },
  },
  "csv-time-import": {
    page: "/components/import",
    async run({ person, project, press, shows, step, entriesOn }) {
      const csv = [
        "user,project,description,start,duration,billable",
        `${person.email},${project.name},zz-live-smoke one,${day(oldMonday())} 09:00,1:30,yes`,
        `${person.email},${project.name},zz-live-smoke two,${day(oldMonday())} 11:00,0:45,no`,
        "",
      ].join("\n");
      const outcomes = ({ rows }) => rows.map(({ outcome }) => outcome).join();
      const preview = await press("/actions/preview", { csv });
      check(outcomes(preview) === "pending,pending", preview.message);
      check(!(await entriesOn()).length, "The preview already wrote an entry.");
      await press("/actions/start", { importId: preview.importId });
      await shows("the end of the import", (text) =>
        text.includes("The import is complete."),
      );
      await step("Clockify has the two entries of the file", async () => {
        const found = (await entriesOn())
          .map(
            ({ description, billable, timeInterval }) =>
              `${description} ${timeInterval.duration} ${billable}`,
          )
          .sort();
        check(
          found.join() ===
            "zz-live-smoke one PT1H30M true,zz-live-smoke two PT45M false",
          found.join() || "It has none.",
        );
      });
      const again = await press("/actions/preview", { csv });
      check(outcomes(again) === "exists,exists", again.message);
    },
  },
  "client-rates": {
    page: "/components/rates",
    client: true,
    async run({ client, project, press, shows, eventually, clockify, event }) {
      const rate = async () =>
        (await clockify("GET", `projects/${project.id}`)).hourlyRate?.amount;
      const save = () =>
        press("/actions/save", {
          client: client.id,
          person: "everybody",
          rate: 87.5,
          since: day(Date.now() - 2 * DAY),
        });
      await save();
      await eventually(
        "The project gets the rate of its client",
        async () => (await rate()) === 8750,
      );
      await event("PROJECT_UPDATED", () =>
        clockify("PUT", `projects/${project.id}`, {
          name: project.name,
          clientId: client.id,
          isPublic: true,
          hourlyRate: { amount: 9900 },
        }),
      );
      const page = await shows("the rate that a person set", (text) =>
        text.includes("99.00"),
      );
      check((await rate()) === 9900, "The add-on replaced the rate by itself.");
      await press("/actions/use", { choice: hidden(page.html, "choice") });
      await eventually(
        "The project gets the rate of its client again",
        async () => (await rate()) === 8750,
      );
    },
  },
};
