import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { expect, it, onTestFinished } from "vitest";
import { parse, tokens } from "../../create-clockify-addon/src/code.mjs";
import { wrongQueries } from "../../create-clockify-addon/src/wrong-input.mjs";
import { namesRoute, writtenPaths } from "../../create-clockify-addon/src/written-routes.mjs";

it("compares code by its tokens, so a comment anywhere changes nothing", () => {
  const read = (text: string) => tokens(ts, parse(ts, text));
  const stub = read("const run = () => ({ ok: true });\nexport default run;");
  expect(
    read("/** Doc. */ const run = () => ({ ok: true, }); // TODO\nexport default run; /* x */"),
  ).toBe(stub);
  expect(read("const run = () => ({ ok: false });\nexport default run;")).not.toBe(stub);
  // Two slashes in a text are no comment.
  expect(read('call("https://a.example");')).not.toBe(read('call("https://b.example");'));
});

it("reads the paths that a test calls, with their method", () => {
  const source = parse(
    ts,
    `// twin.call("/api/comment")
const base = "/api/imports";
await twin.call(base + "/" + id + "/undo", { method: "POST" });
await twin.call(\`/api/total?day=\${day}\`);
await twin.anonymous("/api/secret");
await post("/actions/save", {});`,
  );
  expect(writtenPaths(ts, source)).toEqual([
    { text: "/api/imports/\0/undo", method: "POST" },
    { text: "/api/total?day=\0", method: "GET" },
    { text: "/actions/save", method: undefined },
  ]);
});

it.each([
  ["/api/imports/\0/undo", "/api/imports/:id/undo", true],
  ["/api/imports/7/undo?force=1", "/api/imports/:id/undo", true],
  ["https://addon.example/api/total", "/api/total", true],
  ["/api/total\0", "/api/total", true],
  ["/api/imports", "/api/imports/:id/undo", false],
  ["/api/imports/", "/api/imports/:id", false],
  ["/api/imports/7/redo", "/api/imports/:id/undo", false],
])("matches %j with the route %s: %s", (text, route, expected) => {
  expect(namesRoute(text, route)).toBe(expected);
});

it("finds each way to read a query parameter", async () => {
  const directory = await mkdtemp(join(tmpdir(), "queries-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "src/handlers"), { recursive: true });
  await writeFile(
    join(directory, "src/handlers/page.ts"),
    `const { from, to: until = "x", ...rest } = ctx.query;
const { query: { zone } } = ctx;
const asked = ctx.request.query;
asked?.get("day");
asked!.has("full");
(ctx.query as Record<string, string>)["sort"];
ctx.query.page;
asked.toString();
// ctx.query.comment`,
  );
  const [{ query }] = (await wrongQueries(directory)) as unknown as [{ query: object }];
  expect(Object.keys(query).sort()).toEqual(
    ["day", "from", "full", "page", "sort", "to", "zone"].sort(),
  );
});
