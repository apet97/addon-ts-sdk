import { describe, expect, it, onTestFinished } from "vitest";
import { entry, OWNER } from "../../benchmark/grader/fixtures.mjs";
import { startTwin as startNormalizer } from "../../benchmark/solutions/t09-tag-normalizer/platform/tests/twin";
import { startTwin as startHoliday } from "../../benchmark/solutions/t27-holiday-flag/platform/tests/twin";
import { startTwin as startSweep } from "../../benchmark/solutions/t28-billable-sweep/platform/tests/twin";

/*
 * A write of an entry or a tag sends all of its fields. A solution that writes, or decides, from a read that it made
 * before other calls undoes what a person changed in between.
 */

const timeoutMs = 60_000;
/** The fixture is JavaScript with defaults, so its inferred type needs each field. */
type EntryFields = Parameters<typeof entry>[0];
type Row = Record<string, unknown>;
interface Twin {
  user(method: string, path: string, body?: unknown): Promise<{ status: number; body: Row }>;
}
const ended = {
  after: (work: () => Promise<void>) => onTestFinished(work),
} as unknown as Parameters<typeof startHoliday>[0];

async function save(twin: Twin, method: string, path: string, body: object): Promise<Row> {
  const answer = await twin.user(method, path, body);
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
}

/** `meanwhile` runs once, when Clockify has answered the call and before the add-on knows it. */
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
  it.each([
    ["new text", hour("2026-12-25", "Patch, with Ana", true), "[Holiday] Patch, with Ana", false],
    ["working day", hour("2026-12-22", "Patch", true), "Patch", true],
  ])(
    "keeps the entry's %s",
    async (_name, edit, description, billable) => {
      const at = during("GET", /\/holidays/);
      const twin = await startHoliday(ended, {
        timeZone: "UTC",
        seed: { holidays: [holiday] },
        transport: at.transport,
      });
      const last = () => twin.clock.state.entries.at(-1)!;
      at.meanwhile = () => save(twin, "PUT", `/time-entries/${last().id}`, edit);
      await save(twin, "POST", "/time-entries", hour("2026-12-25", "Patch", true));
      expect(at.meanwhile).toBeUndefined();
      expect(last()).toMatchObject({ description, billable });
    },
    timeoutMs,
  );
});

describe("t28: a person changes an entry while the sweep writes the one before it", () => {
  it.each([
    ["new text", hour("2026-11-03", "Design, with Ana", false), true],
    ["new month", hour("2026-12-03", "Design", false), false],
  ])(
    "keeps the entry's %s",
    async (_name, edit, billable) => {
      const entries = ["2026-11-02", "2026-11-03"].map((date) =>
        entry({ start: `${date}T09:00:00Z`, hours: 1, description: "Design" } as EntryFields),
      );
      const at = during("PUT", /\/time-entries\//);
      let id: string | undefined;
      const twin = await startSweep(ended, {
        timeZone: "UTC",
        seed: { entries },
        transport(request, next) {
          // The first save names the entry that the sweep writes now: the other one is still to come.
          if (request.method === "PUT")
            id ??= entries.find((item) => !request.url.endsWith(item.id))!.id;
          return at.transport(request, next);
        },
      });
      at.meanwhile = () => save(twin, "PUT", `/time-entries/${id}`, edit);
      const { body: job } = await twin.call("/api/billable-sweep", {
        method: "POST",
        body: { from: "2026-11-01", to: "2026-11-30", userIds: [OWNER] },
      });
      await twin.finished(job.jobId);
      expect(at.meanwhile).toBeUndefined();
      const { description, start } = edit;
      expect(twin.clock.state.entries.find((item) => item.id === id)).toMatchObject({
        description,
        billable,
        timeInterval: { start },
      });
    },
    timeoutMs,
  );
});

it(
  "t09: the solution keeps the name that a person gives the tag while it reads the other pages of the list",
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
      ({ id } = twin.clock.state.tags.find(({ name }) => name === "A   Tag")!);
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
