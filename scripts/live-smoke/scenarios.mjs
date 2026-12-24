// What each example does with real records. A run touches only the records that it makes itself, for the person of the
// key. `docs/maintainers/quality-gates.md` says how, and what a scenario leaves out for that reason.
import { createHmac } from "node:crypto";
import { approvalPeriod } from "@apet97/clockify115-sdk/dates";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The Monday, five weeks ago or a little more, in UTC. */
const oldMonday = () => {
  const day = Math.floor(Date.now() / DAY) * DAY - 5 * 7 * DAY;
  return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
};
/** The last Monday that has begun, in UTC. */
const lastMonday = () => oldMonday() + 5 * 7 * DAY;
const day = (at) => new Date(at).toISOString().slice(0, 10);
/** 10:00 on a day, given by its midnight in UTC, on the clock of a time zone. */
const tenOClock = (midnight, timeZone) => {
  const at = midnight + 10 * HOUR;
  const wall = new Date(at).toLocaleString("sv-SE", { timeZone });
  return at - (Date.parse(`${wall.replace(" ", "T")}Z`) - at);
};
/** The week of approvals that holds an instant near noon in UTC. */
const weekOf = (person, at) =>
  approvalPeriod(day(at), person.settings, "WEEKLY");
const overlaps = ({ dateRange }, week) =>
  Date.parse(dateRange.start) < Date.parse(week.end) &&
  Date.parse(dateRange.end) > Date.parse(week.start);
/** The person's approval requests that Clockify lists. It lists no rejected request and no withdrawn submission. */
async function requestsOf(
  person,
  list,
  states = ["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"],
) {
  const found = [];
  for (const state of states)
    found.push(
      ...(await list(
        `approval-requests?status=${state}&types=TIMESHEET,EXPENSE,TIMESHEET_AND_EXPENSE`,
      )),
    );
  return found
    .map(({ approvalRequest }) => approvalRequest)
    .filter(({ owner }) => owner.userId === person.id);
}
/** The person's entries in a week, with a day more on both sides, and the requests for it. */
async function inWeek(person, list, at, requests) {
  const week = weekOf(person, at);
  const from = new Date(Date.parse(week.start) - DAY).toISOString();
  const to = new Date(Date.parse(week.end) + DAY).toISOString();
  return [
    ...(await list(`user/${person.id}/time-entries?start=${from}&end=${to}`)),
    ...(requests ?? (await requestsOf(person, list))).filter((request) =>
      overlaps(request, week),
    ),
  ];
}
const hidden = (html, field) =>
  new RegExp(`name="${field}"[^>]*value="([^"]+)"`).exec(html)?.[1];
const check = (holds, what) => {
  if (!holds) throw new Error(what);
};

/** The same add-on on SQLite and on PostgreSQL. */
const audit = {
  page: "/components/audit",
  async run({ entry, press, shows, eventually, jobs }) {
    const received = (n) =>
      shows(`${n} received changes`, (text) =>
        text.includes(`Entry changes received for you: ${n}.`),
      );
    await received(0);
    await entry.create(5400);
    await received(1);
    await entry.change(7200);
    await received(2);
    await press("/actions/backfill", {});
    await eventually("The backfill ends well", async () =>
      (await jobs()).some(
        ({ job, status }) => job === "backfill" && status === "succeeded",
      ),
    );
    await shows(
      "the count of the entries that miss a field",
      (text) => /\d+ entries miss a required field\./.test(text),
      "/settings",
    );
  },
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
  "weekly-report": {
    page: "/components/reports",
    // The Wednesday before the last Monday is in the last full week, whether weeks start on Saturday, Sunday or Monday.
    start: () => lastMonday() - 5 * DAY + 9 * HOUR,
    async run({ entry, project, outside, press, shows, eventually }) {
      await press("/actions/save", {
        destination: "https://receiver.example.com/weekly",
        day: "Monday",
        hour: 0,
        timeZone: "UTC",
        projects: project.id,
      });
      await entry.create(5400);
      const { headers, body } = await eventually(
        "The report of the last full week arrives at the receiver",
        () => outside.calls[0],
        { scheduled: true },
      );
      const report = JSON.parse(body);
      check(
        report.entries === 1 &&
          report.totals.seconds === 5400 &&
          report.projects.length === 1 &&
          report.projects[0].subject.id === project.id,
        `The report has ${report.entries} entries and ${report.totals.seconds} seconds.`,
      );
      check(
        /^t=\d+,v1=[0-9a-f]{64}$/.test(
          headers.get("x-weekly-report-signature"),
        ),
        "The report has no signature.",
      );
      await shows("the report as delivered", (text) => /delivered/i.test(text));
    },
  },
  "budget-alerts": {
    page: "/components/alerts",
    async run({
      entry,
      project,
      outside,
      clockify,
      press,
      shows,
      step,
      eventually,
    }) {
      // The entry uses 15 % of the estimate. Clockify's own project alerts usually start at a higher share.
      await step("The project gets an estimate of ten hours", () =>
        clockify("PATCH", `projects/${project.id}/estimate`, {
          timeEstimate: { active: true, type: "MANUAL", estimate: "PT10H" },
        }),
      );
      const secret = crypto.randomUUID() + crypto.randomUUID();
      await press("/actions/configure", {
        thresholds: "10",
        destination: "https://receiver.example.com/alerts",
        secret,
        timeZone: "UTC",
      });
      await shows("the budget with no use yet", (text) =>
        text.includes(`${project.name} 10.0 h 0.0 h (0 %)`),
      );
      await entry.create(5400);
      const { headers, body } = await eventually(
        "The alert arrives at the receiver",
        () => outside.calls.find((call) => call.body.includes(project.id)),
      );
      const [, at, signature] =
        /^t=(\d+),v1=([0-9a-f]+)$/.exec(
          headers.get("x-budget-alerts-signature"),
        ) ?? [];
      check(
        signature ===
          createHmac("sha256", secret).update(`${at}.${body}`).digest("hex"),
        "The signature of the alert is wrong.",
      );
      const { text } = await shows("the alert as delivered", (shown) =>
        /Alert \d+: 10 % of the time budget of zz-live-smoke \w+/.test(shown),
      );
      await press("/actions/acknowledge", {
        alerts: [
          /Alert \d+: 10 % of the time budget of zz-live-smoke \w+/.exec(
            text,
          )[0],
        ],
      });
    },
  },
  "retainer-pace": {
    page: "/components/overview",
    client: true,
    async run({ entry, client, press, shows }) {
      const used = (hours) =>
        shows(`${hours} used hours of the client's retainer`, (text) =>
          text.includes(`${client.name} (client) ${hours} h of 10.0 h`),
        );
      await press("/actions/save", {
        target: "client",
        id: client.id,
        hours: 10,
        period: "days",
        days: 30,
        startDay: day(Date.now() - 7 * DAY),
        timeZone: "UTC",
        rollover: "none",
        amount: "",
        currency: "",
      });
      await used("0.0");
      await entry.create(5400);
      await used("1.5");
      await entry.change(9000);
      await used("2.5");
      await entry.remove();
      await used("0.0");
      await press("/actions/remove", { target: "client", id: client.id });
      await shows(
        "no retainer of the client",
        (text) => !text.includes(client.name),
      );
    },
  },
  "calendar-import": {
    page: "/components/calendar",
    async run({ project, outside, press, shows, step, entriesOn }) {
      const on = day(Date.now() - DAY);
      const calendar = (hour) =>
        [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//zz-live-smoke//EN",
          ...(hour === undefined
            ? []
            : [
                "BEGIN:VEVENT",
                "UID:zz-live-smoke@example.com",
                "SUMMARY:zz-live-smoke call",
                `DTSTART:${on.replaceAll("-", "")}T${hour}0000Z`,
                `DTEND:${on.replaceAll("-", "")}T${hour}3000Z`,
                "END:VEVENT",
              ]),
          "END:VCALENDAR",
          "",
        ].join("\r\n");
      const accept = async (what, hour) => {
        outside.answer = () => new Response(calendar(hour));
        const { html } = await shows(
          `the plan: ${what}`,
          (text) => text.includes("Accept this day (1 change)"),
          `/components/calendar?day=${on}&span=day`,
        );
        const answer = await press("/actions/accept", {
          day: on,
          span: "day",
          plan: hidden(html, "plan"),
        });
        await step(`Clockify has the result: ${what}`, async () => {
          const found = (await entriesOn()).map(
            ({ description, timeInterval: { start, duration } }) =>
              `${description} ${start} ${duration}`,
          );
          const wanted =
            hour === undefined
              ? []
              : [`zz-live-smoke call ${on}T${hour}:00:00Z PT30M`];
          check(
            found.join() === wanted.join(),
            `${answer.message} It has: ${found.join() || "nothing"}.`,
          );
        });
      };
      outside.answer = () => new Response(calendar("12"));
      await press("/actions/connect", {
        address: "https://calendar.example.com/private.ics",
      });
      await press("/actions/addRule", {
        keyword: "zz-live-smoke",
        project: project.id,
        task: "",
        tags: [],
      });
      await accept("a new event becomes an entry", "12");
      await accept("a moved event moves its entry", "13");
      await accept("a deleted event deletes its entry");
    },
  },
  "migration-kit": {
    page: "/components/migrate",
    async run({ person, project, outside, press, shows, step, entriesOn }) {
      const on = day(oldMonday());
      const harvest = {
        users: {
          id: 11,
          first_name: person.name,
          last_name: "",
          email: person.email,
        },
        projects: { id: 21, name: project.name, code: "", client: null },
        time_entries: {
          id: 31,
          spent_date: on,
          hours: 1.5,
          notes: "zz-live-smoke",
          billable: true,
          billable_rate: 80,
          cost_rate: null,
          user: { id: 11, name: person.name },
          project: { id: 21, name: project.name },
          client: null,
          task: { id: 41, name: "Work" },
          is_running: false,
          started_time: null,
          ended_time: null,
          created_at: `${on}T09:00:00Z`,
        },
      };
      outside.answer = ({ path }) => {
        const list = path.split("?")[0].split("/").at(-1);
        return Response.json({ [list]: [harvest[list]], next_page: null });
      };
      const read = await press("/actions/read", {
        token: "zz-live-smoke",
        accountId: "1",
        timeZone: "UTC",
      });
      const mapped = ({ mapping: { people, projects } }) =>
        Object.values(people).join() === person.id &&
        Object.values(projects).join() === project.id;
      check(mapped(read), "Harvest's person and project found no match.");

      const row = (id, start, end, rate) =>
        `${id},${person.name},${person.email},${project.name},zz-live-smoke ${id},${on} ${start},${on} ${end},,yes,${rate},`;
      const file = await press("/actions/read", {
        csv: [
          "id,person,email,project,notes,start,end,duration,billable,billable_rate,cost_rate",
          row("one", "09:00", "10:30", 80),
          row("two", "11:00", "12:00", 95),
          "",
        ].join("\n"),
        account: "zz-live-smoke",
        timeZone: "UTC",
      });
      check(mapped(file), "The file's person and project found no match.");
      const preview = await press("/actions/preview", {});
      check(
        preview.write === 2 &&
          !preview.blockers.length &&
          !preview.createProjects.length,
        `The plan is another one: ${preview.write} rows, ${preview.blockers.map(({ message }) => message).join(" ")}`,
      );
      await press("/actions/start", { digest: preview.digest });
      await shows("the end of the import", (text) =>
        text.includes("Compare with the source"),
      );
      await step("Clockify has the two entries with their rates", async () => {
        const found = (await entriesOn())
          .map(
            ({ description, hourlyRate, timeInterval: { duration } }) =>
              `${description} ${duration} ${hourlyRate?.amount}`,
          )
          .sort()
          .join();
        check(
          found ===
            "zz-live-smoke one PT1H30M 8000,zz-live-smoke two PT1H 9500",
          found || "It has none.",
        );
      });
      await press("/actions/reconcile", {});
      const { html } = await shows("a passed final check", (text) =>
        text.includes("Final check passed"),
      );
      await press("/actions/close", {
        migrationId: hidden(html, "migrationId"),
      });
    },
  },
  "required-fields-audit": audit,
  "required-fields-audit-pg": audit,
  "long-entry-flag": {
    page: "/components/flagged",
    // The page lists this week.
    start: () => lastMonday() + 6 * HOUR,
    // It tags the long entries of everybody.
    ownEntriesOnly: true,
    async run({ entry, clockify, deleteLater, shows, eventually }) {
      const find = async () =>
        (await clockify("GET", "tags?name=long-entry&page-size=200")).find(
          ({ name }) => name === "long-entry",
        );
      if (!(await find())) deleteLater("tags", find);
      const { id } = await entry.create(11 * 3600);
      const tags = async () =>
        (await clockify("GET", `time-entries/${id}`)).tagIds ?? [];
      const tag = await eventually("The long entry gets the tag", async () => {
        const found = await find();
        return found && (await tags()).includes(found.id) && found;
      });
      // It gets the events of this run only, so its list has no other entry.
      await shows("the long entry", (text) => text.includes("11 h 0 min"));
      await entry.change(2 * 3600, { tagIds: [tag.id] });
      await eventually(
        "The entry loses the tag when it is short",
        async () => !(await tags()).length,
      );
      await shows("no long entry", (text) =>
        text.includes("No flagged entries this week."),
      );
    },
  },
  "client-approval": {
    page: "/components/reviews",
    client: true,
    // A submission takes in the whole week, so the week must have nothing else of the person.
    async start({ person, list }) {
      const requests = await requestsOf(person, list);
      for (let weeks = 0; weeks < 52; weeks++) {
        const at = oldMonday() - (weeks * 7 - 2) * DAY + 12 * HOUR;
        if (!(await inWeek(person, list, at, requests)).length) return at;
      }
      throw new Error("The person has time in each week of the last year.");
    },
    async run({
      person,
      entry,
      client,
      clockify,
      list,
      deleteLater,
      press,
      shows,
      visit,
      skip,
      step,
      event,
      eventually,
    }) {
      await press("/actions/save", {
        [`client-${client.id}`]: "zz-live-smoke",
      });
      await shows(
        "the approver of the client",
        (_, html) => html.includes('value="zz-live-smoke"'),
        "/settings",
      );
      const { id, timeInterval } = await entry.create(5400);
      await shows("no timesheet that waits for the client", (text) =>
        text.includes("No submitted timesheet waits for a client."),
      );

      const at = Date.parse(timeInterval.start);
      const others = (await inWeek(person, list, at)).filter(
        (one) => one.id !== id,
      );
      check(
        !others.length,
        `The week has ${others.length} other records. Nothing was submitted.`,
      );
      // Clockify can send an email about a submission and about a decision to whoever has not switched it off.
      const everybody = await list("users");
      const reachable = everybody.filter(({ settings }) =>
        ["approval", "alerts", "reminders"].some(
          (notice) => settings?.[notice] !== false,
        ),
      );
      if (reachable.length)
        return skip(
          "The client approves a submitted timesheet by its link",
          `Email notices are on for ${reachable.length} of ${everybody.length} people, so Clockify could send one.`,
        );

      const open = async (...states) =>
        (await requestsOf(person, list, states)).find((request) =>
          overlaps(request, weekOf(person, at)),
        );
      const withdraw = deleteLater("approval-requests", () =>
        open("PENDING", "APPROVED"),
      );
      await event("NEW_APPROVAL_REQUEST", () =>
        clockify("POST", "approval-requests", {
          period: "WEEKLY",
          periodStart: weekOf(person, at).periodStart,
          type: "TIMESHEET",
        }),
      );
      const { html } = await shows("the link", (_, page) =>
        page.includes("#link="),
      );
      const [, address, credential] = /value="(https:[^"]+)#link=([^"]+)"/.exec(
        html,
      );
      const link = {
        "x-addon-link": decodeURIComponent(credential),
        "content-type": "application/json",
        origin: new URL(address).origin,
      };
      await step("The link opens and takes the approval", async () => {
        const page = await visit(address, { headers: link });
        const text = await page.text();
        check(
          page.ok && text.includes("Total: 1:30"),
          `HTTP ${page.status}, or another total.`,
        );
        const answer = await visit(address, {
          method: "POST",
          headers: link,
          body: JSON.stringify({ decision: "Approve", note: "" }),
        });
        check(answer.ok, `HTTP ${answer.status}`);
      });
      await eventually("Clockify has the approved timesheet", () =>
        open("APPROVED"),
      );
      await step("The approval is withdrawn", withdraw);
    },
  },
  "approval-nudges": {
    page: "/components/reminders",
    async run({ person, list, outside, press, step, check: jobs }) {
      outside.answer = ({ path }) =>
        Response.json({
          ok: true,
          ...(path.startsWith("/api/users.") && { user: { id: "U1" } }),
        });
      await press("/actions/connect", { token: "xoxb-zz-live-smoke" });
      // Nobody else may be named even to the stand-in.
      for (const { id } of await list("users"))
        if (id !== person.id)
          await press("/actions/switch", { person: id, reminders: "off" });
      const messages = () =>
        outside.calls.filter(({ path }) => path.includes("chat.postMessage"));
      await step(
        "On a Monday morning to come, the person gets one reminder",
        async () => {
          // A holiday, time off or a submitted week can leave the first Monday without one.
          for (let week = 1; week <= 4 && !messages().length; week++)
            await jobs(
              tenOClock(
                lastMonday() + week * 7 * DAY,
                person.settings.timeZone,
              ),
            );
          const [message, ...more] = messages();
          check(message && !more.length, `${messages().length} messages.`);
          const { channel, text } = JSON.parse(message.body);
          check(
            channel === "U1" && text.includes("is not submitted yet"),
            text,
          );
        },
      );
      await step("Slack was asked about this person only", async () => {
        const asked = outside.calls
          .map(({ path }) => new URL(path, "https://slack.com").searchParams)
          .flatMap((query) => query.getAll("email"));
        check(
          asked.length && asked.every((email) => email === person.email),
          `${asked.length} questions.`,
        );
      });
    },
  },
};
