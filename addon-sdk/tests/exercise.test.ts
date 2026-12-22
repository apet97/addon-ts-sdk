import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { createExercise } from "../../create-clockify-addon/src/exercise.mjs";
import { keepLocal, watchTraffic } from "../../create-clockify-addon/src/traffic.mjs";
import { exampleDeliveries } from "../src/testing";

interface Sent {
  readonly path: string;
  readonly body?: unknown;
  readonly raw?: string;
}
type Fetch = typeof fetch;
type Answer = (sent: Sent, clockify: Fetch) => Response | Promise<Response>;

const action = (path: string, fields: object = {}, start?: object) => ({
  id: "actions.example",
  type: "Action",
  uses: [],
  route: { method: "POST", path, admin: false },
  descriptor: fields,
  start,
});
const project = "00000000000000000000aa01";

/** Exercise an add-on that is only a few functions. `answer` is its view or action, `page` its page. */
async function exercise({
  slots = [],
  answer = () => Response.json({}),
  page,
  webhook,
  files = {},
}: {
  slots?: object[];
  answer?: Answer;
  page?: Answer;
  webhook?: (payload: { id: string }) => Response;
  files?: Record<string, string>;
}) {
  const directory = await mkdtemp(join(tmpdir(), "exercise-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(directory, name, ".."), { recursive: true });
    await writeFile(join(directory, name), text);
  }
  const visited: string[] = [];
  const clock = {
    workspaceId: "00000000000000000000aa00",
    now: () => Date.parse("2026-12-22T00:00:00Z"),
    state: { projects: [{ id: project }], tags: [{ id: "00000000000000000000aa02" }] },
    requests: [],
    fetch: () => Promise.resolve(Response.json([])),
    sendComponent: async (path: string) => {
      visited.push(path);
      return page!({ path }, traffic.fetch);
    },
    sendWebhook: (_event: string, payload: { id: string }) => Promise.resolve(webhook!(payload)),
  };
  const traffic = watchTraffic(clock, () => true);
  const checks: { id: string; status: string; message: string }[] = await createExercise({
    app: {},
    clock,
    traffic,
    storage: {},
    plan: { slots },
    pages: page ? [{ path: "/components/panel" }] : [],
    errors: [],
    directory,
    fixtures: {
      schedules: [],
      webhookExamples: webhook
        ? [{ event: "TAG_UPDATED", path: "/webhooks/tags", payload: { id: "gone" } }]
        : [],
    },
    exampleDeliveries,
    variables: { names: new Set() },
    sendRoute: async (path: string, { body, raw }: { body?: unknown; raw?: string }) =>
      answer({ path, body, raw }, traffic.fetch),
  }).run();
  return { visited, found: (id: string) => checks.find((check) => check.id === id)! };
}

const failed = () => new Response("Internal Server Error", { status: 500 });
const timeout = () =>
  Promise.reject(new DOMException("Add-on dispatch timed out.", "TimeoutError"));

it("calls a route with the ID of a record, and says when it has none", async () => {
  const sent: Sent[] = [];
  const answer: Answer = (request) => {
    sent.push(request);
    return Response.json({ undone: false });
  };
  const close = action("/api/projects/:projectId/close", {
    body: { projectId: "string", projectIds: "string[]" },
  });
  const real = await exercise({ slots: [close], answer });
  expect(sent[0]).toMatchObject({
    path: `/api/projects/${project}/close`,
    body: { projectId: project, projectIds: [project] },
  });
  expect(real.found("routes.success").status).toBe("pass");

  const slots = [action("/api/imports/:id/undo")];
  const none = await exercise({ slots, answer });
  expect(none.found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining(
      "POST /api/imports/:id/undo (its path got no ID of a record).",
    ),
  });
  const files = {
    "tests/undo.test.ts": 'await twin.call("/api/imports/" + id + "/undo", { method: "POST" });',
  };
  expect((await exercise({ slots, answer, files })).found("routes.success").status).toBe("pass");
});

it("fails a route that answers HTTP 500 to a correct request, whatever the tests name", async () => {
  const slots = [action("/actions/save", { body: { projectId: "string" } })];
  const files = {
    "tests/save.test.ts": 'await twin.call("/actions/save", { method: "POST", body: {} });',
  };
  const { found } = await exercise({ slots, files, answer: failed });
  expect(found("routes.success")).toMatchObject({
    status: "fail",
    message: expect.stringContaining("POST /actions/save (500 Internal Server Error)."),
  });
  // The wrong input is not what breaks it.
  expect(found("input.wrong").status).toBe("pass");
});

it("does not take a start that the job refused for a success", async () => {
  const slots = [action("/actions/start", {}, { job: "sync", succeeded: "SUCCEEDED" })];
  const answer = () => Response.json({ status: "refused", reason: "open-subject-exists" });
  expect((await exercise({ slots, answer })).found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining("POST /actions/start (200 open-subject-exists)."),
  });
});

it("fails each kind of wrong body and accepts an answer other than HTTP 500", async () => {
  const slots = [action("/actions/save", { body: { name: "string" } })];
  const correct = (sent: Sent) =>
    sent.raw === undefined && (sent.body as { name?: unknown }).name === "example";
  const wrong = (status: number) =>
    exercise({
      slots,
      answer: (sent) => (correct(sent) ? Response.json({}) : new Response("No.", { status })),
    });
  const { message, status } = (await wrong(500)).found("input.wrong");
  expect(status).toBe("fail");
  for (const label of [
    "without name",
    "with a wrong type in name",
    "with a very long name",
    "with a body that is no JSON",
    "with an empty body",
    "with a list as its body",
    "with null as its body",
  ])
    expect(message).toContain("POST /actions/save " + label);
  expect((await wrong(503)).found("input.wrong").status).toBe("pass");
});

it("opens a page with words, nothing and a long text in the query that it reads", async () => {
  const { visited, found } = await exercise({
    page: ({ path }) => {
      const day = new URL(path, "https://addon.example").searchParams.get("day");
      return day === null ? new Response("") : failed();
    },
    files: { "src/handlers/components.panel.ts": "const { day } = ctx.query;" },
  });
  expect(visited).toContain("/components/panel?day=not-a-value");
  const { message } = found("input.wrong");
  for (const label of [
    "with words in its query",
    "with an empty query value",
    "with a very long query value",
  ])
    expect(message).toContain("GET /components/panel " + label);
});

it("opens a page while Clockify answers 500 and while it answers 429", async () => {
  const seen: number[] = [];
  const page =
    (breaks: Answer): Answer =>
    async (sent, clockify) => {
      const { status } = await clockify("https://api.example/v1/tags");
      seen.push(status);
      return status === 200 ? new Response("") : breaks(sent, clockify);
    };
  const { found } = await exercise({ page: page(failed) });
  expect(seen).toEqual(expect.arrayContaining([500, 429]));
  const { status, message } = found("pages.outage");
  expect(status).toBe("warn");
  expect(message).toContain("/components/panel while Clockify answers 500");
  expect(message).toContain("/components/panel while Clockify answers 429");
  // A page that does not answer in time does not end the check.
  expect((await exercise({ page: page(timeout) })).found("pages.outage").message).toContain(
    "/components/panel while Clockify answers 429 (no answer in time)",
  );
});

it("sends each event about a record that is gone and about one that is there", async () => {
  const only = (kind: "gone" | "there") =>
    exercise({
      webhook: ({ id }) => ((id === "gone") === (kind === "gone") ? failed() : new Response("")),
    });
  expect((await only("gone")).found("webhooks").message).toBe(
    "These deliveries fail: TAG_UPDATED about a record that is gone (500).",
  );
  expect((await only("there")).found("webhooks").message).toBe(
    "These deliveries fail: TAG_UPDATED about a record of the workspace (500).",
  );
});

it("names the address that a run needed, and does not call its failure a mistake", async () => {
  const original = globalThis.fetch;
  onTestFinished(() => void (globalThis.fetch = original));
  keepLocal();
  const rates = async () => {
    const reply = await fetch("https://rates.example/latest");
    return (await reply.text()) ? Response.json({}) : failed();
  };
  const slots = [action("/actions/refresh")];
  const { found } = await exercise({ slots, answer: rates });
  expect(found("routes.success")).toMatchObject({
    status: "warn",
    message: expect.stringContaining("it needs an answer of rates.example"),
  });
  expect(found("input.wrong").status).toBe("pass");

  // A correct request succeeds without a real answer, so the wrong input is what breaks this one.
  const careless: Answer = async ({ raw }) => {
    await fetch("https://mail.example/send");
    return raw === "null" ? failed() : Response.json({});
  };
  expect((await exercise({ slots, answer: careless })).found("input.wrong")).toMatchObject({
    status: "fail",
    message: expect.stringContaining("POST /actions/refresh with null as its body."),
  });
});

it("ends a list where Clockify says so: by its header, its total or a page that is not full", async () => {
  const row = { id: project };
  const read = async (answer: Response) => {
    const requests: object[] = [];
    const clock = {
      requests,
      fetch: () => {
        requests.push({ method: "GET", status: 200, path: "/tags", action: "tags.list" });
        return Promise.resolve(answer);
      },
    };
    const traffic = watchTraffic(clock, () => true);
    await traffic.fetch("https://api.example/v1/tags?page=1");
    return [traffic.openLists().length, traffic.shortLists().length];
  };
  const rows = (count: number) => Array.from({ length: count }, () => row);
  const last = (value: string) => ({ headers: { "last-page": value } });
  expect(await read(Response.json(rows(50), last("true")))).toEqual([0, 1]);
  expect(await read(Response.json(rows(20), last("false")))).toEqual([1, 0]);
  expect(await read(Response.json({ total: 51, invoices: rows(50) }))).toEqual([1, 0]);
  expect(await read(Response.json({ total: 50, invoices: rows(50) }))).toEqual([0, 1]);
  expect(await read(Response.json(rows(50)))).toEqual([1, 0]);
  expect(await read(Response.json(rows(49)))).toEqual([0, 1]);
});
