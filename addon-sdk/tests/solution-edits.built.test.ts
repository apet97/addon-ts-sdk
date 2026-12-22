import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { entry, OWNER } from "../../benchmark/grader/fixtures.mjs";
import { eventually, openTwin } from "../../benchmark/grader/twin.mjs";
import { buildSolution } from "../../benchmark/lib/solutions.mjs";
import type { startTwin } from "../../examples/time-ledger/tests/twin";

/*
 * A write of an entry or a tag sends all of its fields. A solution that writes, or decides, from a read that it made
 * before other calls undoes what a person changed in between.
 */

const timeoutMs = 300_000;
type Row = Record<string, unknown>;
interface Twin {
  user(method: string, path: string, body?: unknown): Promise<{ status: number; body: Row }>;
}
const ended = {
  after: (work: () => Promise<void>) => onTestFinished(work),
} as unknown as Parameters<typeof startTwin>[0];

/** The generator writes the same tests/twin.ts into each project of the Node runtime, so the one of an example has its type. */
type StartTwin = typeof startTwin;
let startNormalizer: StartTwin;
let startHoliday: StartTwin;
let startSweep: StartTwin;
let projects: string;
beforeAll(async () => {
  const root = resolve(import.meta.dirname, "../..");
  projects = await mkdtemp(join(tmpdir(), "solution-edits-"));
  await symlink(join(root, "node_modules"), join(projects, "node_modules"), "dir");
  const start = async (task: string) => {
    const project = join(projects, task);
    await buildSolution(task, "platform", project, root);
    const twin = (await import(join(project, "tests/twin.ts"))) as { startTwin: StartTwin };
    return twin.startTwin;
  };
  [startNormalizer, startHoliday, startSweep] = await Promise.all([
    start("t09-tag-normalizer"),
    start("t27-holiday-flag"),
    start("t28-billable-sweep"),
  ]);
}, timeoutMs);
afterAll(() => rm(projects, { recursive: true, force: true }));

async function save(twin: Twin, method: string, path: string, body: object): Promise<Row> {
  const answer = await twin.user(method, path, body);
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
}

/** A raw solution runs as a process. */
async function raw(task: string, options: object) {
  const dir = resolve(import.meta.dirname, "../../benchmark/solutions", task, "raw");
  const twin = await openTwin({ dir, ...options });
  onTestFinished(() => twin.close());
  type Request = { action: string; status: number; path: string };
  type Call = (
    path: string,
    options?: { method?: string; body?: object },
  ) => Promise<{ body: Record<string, string> }>;
  return {
    twin: twin as Omit<typeof twin, "call"> & { call: Call },
    /** Refuse the add-on's next call of `operation`: it waits a second then. Answers the path when the call was refused. */
    pause(operation: string): Promise<string> {
      const kind = "clockify-429";
      twin.emulator.inject({ kind, caller: "addon", operation, retryAfter: 1, remaining: 1 });
      return eventually(async () => {
        const refused = (twin.emulator.requests as Request[]).find(
          ({ action, status }) => action === operation && status === 429,
        );
        expect(refused).toBeDefined();
        return refused!.path;
      });
    },
  };
}

/** A platform solution runs in this process. `meanwhile` runs once, when Clockify has answered the call and before the add-on knows it. */
function during(method: string, path: RegExp) {
  const at = {
    meanwhile: undefined as (() => Promise<unknown>) | undefined,
    async transport(request: Request, next: (request: Request) => Promise<Response>) {
      const answer = await next(request);
      const { pathname, search } = new URL(request.url);
      if (request.method !== method || !path.test(pathname + search)) return answer;
      const { meanwhile } = at;
      at.meanwhile = undefined;
      await meanwhile?.();
      return answer;
    },
  };
  return at;
}

const hour = (date: string, description: string, billable: boolean) => ({
  start: `${date}T09:00:00Z`,
  end: `${date}T10:00:00Z`,
  description,
  billable,
});

describe("t27: a person changes the entry while the add-on reads the people and the holidays", () => {
  const holiday = {
    id: "5eedb0000000000000000001",
    name: "Christmas",
    datePeriod: { startDate: "2026-12-25", endDate: "2026-12-25" },
    occursAnnually: false,
    everyoneIncludingNew: true,
    userIds: [OWNER],
    userGroupIds: [],
    automaticTimeEntryCreation: false,
  };
  const options = { timeZone: "UTC", seed: { holidays: [holiday] } };
  const made = hour("2026-12-25", "Patch", true);
  it.each([
    ["raw", "new text", hour("2026-12-25", "Patch, with Ana", true), "[Holiday] Patch, with Ana"],
    ["raw", "working day", hour("2026-12-22", "Patch", true), "Patch"],
    [
      "platform",
      "new text",
      hour("2026-12-25", "Patch, with Ana", true),
      "[Holiday] Patch, with Ana",
    ],
    ["platform", "working day", hour("2026-12-22", "Patch", true), "Patch"],
  ])(
    "%s keeps the entry's %s",
    async (condition, _name, edit, description) => {
      let row: Row;
      if (condition === "raw") {
        const { twin, pause } = await raw("t27-holiday-flag", options);
        await twin.install();
        const paused = pause("holidays.list");
        const created = twin.createEntry(made);
        await paused;
        const { id } = twin.emulator.state.entries.at(-1);
        await save(twin, "PUT", `{ws}/time-entries/${id}`, edit);
        await created;
        row = twin.entry(id);
      } else {
        const at = during("GET", /\/holidays/);
        const twin = await startHoliday(ended, { ...options, transport: at.transport });
        const last = () => twin.clock.state.entries.at(-1)!;
        at.meanwhile = () => save(twin, "PUT", `/time-entries/${last().id}`, edit);
        await save(twin, "POST", "/time-entries", made);
        expect(at.meanwhile).toBeUndefined();
        row = last();
      }
      expect(row).toMatchObject({ description, billable: description === "Patch" });
    },
    timeoutMs,
  );
});

describe("t28: a person changes an entry while the sweep writes the one before it", () => {
  const sweep = { from: "2026-11-01", to: "2026-11-30", userIds: [OWNER] };
  it.each([
    ["raw", "new text", hour("2026-11-03", "Design, with Ana", false), true],
    ["raw", "new month", hour("2026-12-03", "Design", false), false],
    ["platform", "new text", hour("2026-11-03", "Design, with Ana", false), true],
    ["platform", "new month", hour("2026-12-03", "Design", false), false],
  ])(
    "%s keeps the entry's %s",
    async (condition, _name, edit, billable) => {
      const entries = ["2026-11-02", "2026-11-03"].map((date) =>
        entry({ start: `${date}T09:00:00Z`, hours: 1, description: "Design" }),
      );
      const options = { timeZone: "UTC", seed: { entries } };
      /** The entry that the sweep has not written yet: the path names the one that it writes now. */
      const next = (path: string) => entries.find(({ id }) => !path.endsWith(id))!.id;
      const { description, start } = edit;
      let row: Row;
      if (condition === "raw") {
        const { twin, pause } = await raw("t28-billable-sweep", options);
        await twin.install();
        const paused = pause("timeEntries.update");
        const { body: job } = await twin.call("/api/billable-sweep", {
          method: "POST",
          body: sweep,
        });
        const id = next(await paused);
        await save(twin, "PUT", `{ws}/time-entries/${id}`, edit);
        await eventually(async () => {
          const { body } = await twin.call(`/api/billable-sweep/${job.jobId}`);
          expect(body.status).toBe("done");
        }, 20_000);
        row = twin.entry(id);
      } else {
        const at = during("PUT", /\/time-entries\//);
        let id: string | undefined;
        const twin = await startSweep(ended, {
          ...options,
          transport(request, answer) {
            id ??= request.method === "PUT" ? next(new URL(request.url).pathname) : undefined;
            return at.transport(request, answer);
          },
        });
        at.meanwhile = () => save(twin, "PUT", `/time-entries/${id}`, edit);
        const { body: job } = await twin.call("/api/billable-sweep", {
          method: "POST",
          body: sweep,
        });
        await twin.finished(job.jobId);
        expect(at.meanwhile).toBeUndefined();
        row = twin.clock.state.entries.find((item) => item.id === id)!;
      }
      expect(row).toMatchObject({ description, billable, timeInterval: { start } });
    },
    timeoutMs,
  );
});

// The platform solution looks the tag up by its name directly before the write already.
it(
  "t30: raw keeps the name that a person gives an archived tag while it creates another one",
  async () => {
    const id = "5eedc9000000000000000002";
    const seed = { tags: [{ id, name: "Travel", archived: true }] };
    const { twin, pause } = await raw("t30-standard-tags", { seed });
    const paused = pause("tags.create");
    const installed = twin.install();
    await paused;
    const renamed = { name: "Travel 2025", archived: true };
    await save(twin, "PUT", `{ws}/tags/${id}`, renamed);
    await installed;
    await eventually(async () => {
      expect(twin.tags().find((tag: Row) => tag.id === id)).toMatchObject(renamed);
      expect(twin.tags("Travel")).toMatchObject([{ archived: false }]);
    });
  },
  timeoutMs,
);

it(
  "t09: platform keeps the name that a person gives the tag while it reads the other pages of the list",
  async () => {
    const tags = Array.from({ length: 250 }, (_, i) => ({
      id: "5eedc" + String(i + 1).padStart(19, "0"),
      name: `client ${String(i + 1).padStart(3, "0")}`,
      archived: false,
    }));
    const at = during("GET", /\/tags\?.*page=1\b/);
    const twin = await startNormalizer(ended, { transport: at.transport, seed: { tags } });
    let id: unknown;
    at.meanwhile = async () => {
      // Clockify stores a run of white space as one space.
      ({ id } = twin.clock.state.tags.find(({ name }) => name === "A Tag")!);
      await save(twin, "PUT", `/tags/${id}`, { name: "travel", archived: false });
    };
    await save(twin, "POST", "/tags", { name: "A   Tag" });
    expect(at.meanwhile).toBeUndefined();
    expect(twin.clock.state.tags.find((tag) => tag.id === id)).toMatchObject({
      name: "travel",
      archived: false,
    });
  },
  timeoutMs,
);
