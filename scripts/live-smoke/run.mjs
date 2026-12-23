// One run of a scenario on a stage: installation, the scenario, removal, and a check that nothing stays behind.
import { RUN_NAME as name } from "./host.mjs";
import { until as untilWithin } from "./until.mjs";

const HOUR = 3_600_000;
const MINUTE = 60_000;

/**
 * `requests` gets each request that Clockify sent to the add-on. When `stopped` rejects, the run ends and still deletes
 * its records. Returns the steps with their times.
 */
export async function runScenario(
  scenario,
  stage,
  { requests, log = console, stopped },
) {
  const { url, workspaceId, project: example } = stage;
  // On the twin nothing takes long, so a scenario that is wrong there says so soon.
  const until = (check, ms) =>
    untilWithin(check, Math.min(ms, stage.patience ?? ms));
  const steps = [];
  let ended = false;
  async function step(what, run) {
    if (ended) throw new Error("The run has ended.");
    const started = Date.now();
    try {
      // What a step measures besides its time goes into the receipt.
      const measured = {};
      const result = await run(measured);
      steps.push({ step: what, ms: Date.now() - started, ...measured });
      log.log(`ok      ${what} (${Date.now() - started} ms)`);
      return result;
    } catch (error) {
      log.error(`FAILED  ${what}: ${error.message}`);
      throw error;
    }
  }

  async function clockify(method, path, body) {
    const response = await stage.fetch(
      new Request(`${stage.api}${path}`, {
        method,
        headers: {
          ...(stage.key && { "x-api-key": stage.key }),
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      }),
    );
    const text = await response.text();
    if (!response.ok) {
      const why = text.replaceAll(/[0-9a-f]{24}/g, "<id>").slice(0, 200);
      throw Object.assign(
        new Error(
          `${method} ${path.split(/[/?]/)[3] ?? path} answered ${response.status}: ${why}`,
        ),
        { status: response.status },
      );
    }
    return text ? JSON.parse(text) : undefined;
  }
  const inWorkspace = (method, path, body) =>
    clockify(method, `/workspaces/${workspaceId}/${path}`, body);

  const workspace = await clockify("GET", `/workspaces/${workspaceId}`);
  if (workspace.id !== workspaceId)
    throw new Error("The key does not open the named workspace.");
  const person = await clockify("GET", "/user");

  /** What the run made and has not deleted yet, the newest last. */
  const made = [];
  async function make(kind, body) {
    const record = await inWorkspace("POST", kind, body);
    made.push({ kind, record });
    return record;
  }
  /** Every record of a list. Clockify gives them page by page. */
  async function listed(path) {
    const found = [];
    for (let page = 1; ; page++) {
      const part = await inWorkspace(
        "GET",
        `${path}${path.includes("?") ? "&" : "?"}page=${page}&page-size=50`,
      );
      found.push(...part);
      if (part.length < 50) return found;
    }
  }
  /** The person's entries on a project of the run, also those that the add-on made. */
  const entriesOn = async ({ id }) =>
    (await listed(`user/${person.id}/time-entries?project=${id}`)).filter(
      ({ projectId }) => projectId === id,
    );
  /** Delete one record and read back that it is gone. */
  async function remove(one) {
    const { kind } = one;
    const record = one.record ?? (await one.find());
    if (!record) return void made.splice(made.indexOf(one), 1);
    if (kind === "approval-requests") {
      // Nothing deletes a request. Withdrawn, it lets go of its entries.
      const approved = record.status.state === "APPROVED";
      await inWorkspace("PATCH", `${kind}/${record.id}`, {
        state: approved ? "WITHDRAWN_APPROVAL" : "WITHDRAWN_SUBMISSION",
      });
      await until(async () => !(await one.find()), MINUTE / 2);
      return void made.splice(made.indexOf(one), 1);
    }
    const { id, name: called } = record;
    if (kind === "projects")
      for (const entry of await entriesOn({ id }))
        await remove({ kind: "time-entries", record: entry });
    // Clockify deletes only an archived project or client.
    if (kind === "projects" || kind === "clients")
      await inWorkspace("PUT", `${kind}/${id}`, {
        name: called,
        archived: true,
      });
    await inWorkspace("DELETE", `${kind}/${id}`);
    const gone = await inWorkspace("GET", `${kind}/${id}`).then(
      () => false,
      ({ status }) => status === 400 || status === 404,
    );
    if (!gone) throw new Error("Clockify still shows it after the deletion.");
    const index = made.findIndex(
      (other) => other === one || other.record?.id === id,
    );
    if (index >= 0) made.splice(index, 1);
  }

  const subscribed = new Set(
    (example.manifest.webhooks ?? []).map(({ event }) => event),
  );
  /** Make a change, and wait for its event when the add-on asks for this kind of event. */
  const event = (type, change) =>
    step(
      subscribed.has(type)
        ? `${type} arrives and the add-on takes it`
        : `A change in Clockify: ${type}`,
      async () => {
        const before = requests.length;
        const result = await change();
        if (subscribed.has(type))
          await until(
            () =>
              requests
                .slice(before)
                .some((request) => request.event === type && request.verified),
            MINUTE / 2,
          );
        return result;
      },
    );

  async function all() {
    await step("Clockify installs the add-on", stage.install);
    const { authToken, backendUrl } = await stage.installation();
    if (new URL(backendUrl).origin !== new URL(stage.api).origin)
      throw new Error(
        `The installation belongs to ${new URL(backendUrl).host}.`,
      );
    const token = await step(
      "Clockify signs a token for the person who opens the page",
      async (measured) => {
        measured.tries = 0;
        // Clockify refuses the installation token until it has the add-on's answer to INSTALLED, and this script sees the
        // event before that answer leaves.
        const response = await until(async () => {
          measured.tries++;
          const answer = await stage.fetch(
            new Request(`${backendUrl}/addon/user/${person.id}/token`, {
              method: "POST",
              headers: { "x-addon-token": authToken },
            }),
          );
          if (answer.status !== 401) return answer;
          const { code } = await answer.json().catch(() => ({}));
          measured.refusedWith = [
            ...new Set([...(measured.refusedWith ?? []), code ?? "no code"]),
          ];
          return undefined;
        }, 15_000);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.text()).trim();
      },
    );

    const called = `${name} ${Date.now().toString(36)}`;
    const client = scenario.client && (await make("clients", { name: called }));
    const project = await make("projects", {
      name: called,
      isPublic: true,
      ...(client && { clientId: client.id }),
      ...scenario.project,
    });
    const start =
      (await scenario.start?.({ person, list: listed })) ??
      Date.now() - 2 * HOUR;
    const span = (seconds, more) => ({
      start: new Date(start).toISOString().replace(/\.\d+Z$/, "Z"),
      end: new Date(start + seconds * 1000)
        .toISOString()
        .replace(/\.\d+Z$/, "Z"),
      description: name,
      projectId: project.id,
      ...more,
    });
    let entry;
    const removeEntry = () =>
      event("TIME_ENTRY_DELETED", async () => {
        await remove({ kind: "time-entries", record: entry });
        entry = undefined;
      });
    await scenario.run({
      person,
      client,
      project,
      outside: stage.outside,
      step,
      event,
      clockify: inWorkspace,
      entriesOn: () => entriesOn(project),
      list: listed,
      /**
       * Delete at the end, also after a failure, what the run or the add-on makes in the workspace. `find` looks for it
       * then. The returned function does it at once.
       */
      deleteLater(kind, find) {
        const one = { kind, find };
        made.push(one);
        return () => remove(one);
      },
      /** Leave a part out. The receipt says so, and why. */
      skip(what, why) {
        steps.push({ step: what, skipped: why });
        log.log(`skipped ${what}: ${why}`);
      },
      check: stage.check,
      jobs: stage.jobs,
      entry: {
        create: (seconds, more) =>
          event("NEW_TIME_ENTRY", async () => {
            entry = await make("time-entries", span(seconds, more));
            return entry;
          }),
        change: (seconds, more) =>
          event("TIME_ENTRY_UPDATED", () =>
            inWorkspace("PUT", `time-entries/${entry.id}`, span(seconds, more)),
          ),
        remove: removeEntry,
      },
      /** Wait for something that the add-on does by itself. `scheduled`: its next check of the schedules does it. */
      eventually: (what, check, { scheduled = false } = {}) =>
        step(what, async () => {
          if (scheduled) await stage.check();
          return until(check, scheduled ? 65 * MINUTE : 3 * MINUTE);
        }),
      visit: (address, init) => stage.visit(new Request(address, init)),
      shows: (what, holds, page = scenario.page) =>
        step(`The page shows ${what}`, async () => {
          let text;
          return await until(async () => {
            const response = await stage.visit(
              new Request(
                `${url}${page}${page.includes("?") ? "&" : "?"}auth_token=${token}`,
              ),
            );
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const html = await response.text();
            text = html
              .replaceAll(/<(script|style)[\s\S]*?<\/\1>/g, "")
              .replaceAll(/<[^>]+>/g, " ")
              .replaceAll(/\s+/g, " ");
            return holds(text, html) && { html, text };
          }, 3 * MINUTE).catch((error) => {
            // The page of a real workspace stays out of the output.
            throw stage.environment === "twin"
              ? new Error(`${error.message} It shows: ${text}`)
              : error;
          });
        }),
      press: (path, body) =>
        step(`POST ${path} is accepted`, async () => {
          const response = await stage.visit(
            new Request(`${url}${path}`, {
              method: "POST",
              // As the browser does: the add-on refuses an action from another origin.
              headers: {
                "x-addon-token": token,
                origin: url,
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            }),
          );
          const text = await response.text();
          if (!response.ok || /"status":"(refused|failed)"/.test(text))
            throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
          return text ? JSON.parse(text) : undefined;
        }),
    });
    if (entry) await removeEntry();

    await step("Clockify uninstalls the add-on", stage.uninstall);
    await step(
      "The add-on's database holds no row of the workspace",
      async () => {
        const left = await stage.rows();
        if (left.length)
          throw new Error(
            left.map(([table, n]) => `${table}: ${n}`).join(", "),
          );
      },
    );
    await step("The records of the run are gone from Clockify", async () => {
      while (made.length) await remove(made.at(-1));
    });
  }

  try {
    await Promise.race([all(), stopped].filter(Boolean));
    return steps;
  } finally {
    ended = true;
    // Each by itself: one that fails must not stop the others.
    for (const one of [...made].reverse())
      try {
        await remove(one);
      } catch (error) {
        log.error(
          `Still there, in ${one.kind}: "${one.record?.name ?? name}". ${error.message}`,
        );
        process.exitCode = 1;
      }
  }
}
