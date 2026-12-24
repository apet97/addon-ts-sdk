import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { expect, it, onTestFinished } from "vitest";
import { parse, tokens } from "../../create-clockify-addon/src/code.mjs";
import { fits, routesCheck, routesShown } from "../../create-clockify-addon/src/tested-routes.mjs";
import { queryNames } from "../../create-clockify-addon/src/wrong-input.mjs";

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

it.each([
  ["/api/imports/:id/undo", "/api/imports/7/undo", true],
  ["/api/total", "/api/total", true],
  ["/api/imports/:id/undo", "/api/imports", false],
  ["/api/imports/:id/undo", "/api/imports/7/redo", false],
])("matches the route %s with %s: %s", (route, path, expected) => {
  expect(fits(route, path)).toBe(expected);
});

it("counts the routes that answered a test with success, but not a test that accepts every answer", () => {
  const route = (path: string, generated = false) => ({ method: "POST", path, generated });
  const routes = [route("/api/:id"), route("/api/total"), route("/actions/save", true)];
  const [own, stub] = ["/project/tests/own.test.ts", "/project/tests/routes.test.ts"];
  const shown = (...calls: string[][]) => [
    ...routesShown(
      calls.map(([test, method, path]) => ({ test, method, path })),
      routes,
    ),
  ];
  expect(shown([own, "POST", "/api/total"])).toEqual(["POST /api/total"]);
  expect(shown([stub, "POST", "/api/7"])).toEqual(["POST /api/:id"]);
  expect(shown([stub, "POST", "/actions/save"], [own, "GET", "/api/7"])).toEqual([]);
  expect(shown([own, "POST", "/actions/save"])).toEqual(["POST /actions/save"]);
});

it("fails a route without a success, and only warns about one that it could not judge", () => {
  const open = (name: string, excused: boolean) => ({ name, text: `${name} (400 No.)`, excused });
  const found = {
    routes: ["save", "sync"].map((name) => ({ method: "POST", path: `/actions/${name}` })),
    failures: [],
    warnings: [],
    open: [open("POST /actions/save", false), open("POST /actions/sync", true)],
    passed: "Every route.",
  };
  const judge = (...shown: string[]) =>
    routesCheck(found, {
      route: shown.map((name) => {
        const [method, path] = name.split(" ");
        return { test: "tests/own.test.ts", method, path };
      }),
    });
  expect(judge()).toMatchObject({
    status: "fail",
    message: expect.stringMatching(
      /Routes: POST \/actions\/save \(400 No\.\)\. .*POST \/actions\/sync/,
    ),
    found,
  });
  expect(judge("POST /actions/save").status).toBe("warn");
  const all = judge("POST /actions/save", "POST /actions/sync");
  expect(all).toMatchObject({
    status: "pass",
    message: expect.stringContaining(
      "only in the project's own tests: POST /actions/save, POST /actions/sync.",
    ),
  });
  expect(all).not.toHaveProperty("found");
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
  const names = await queryNames(directory);
  expect([...names.keys()]).toEqual(["src/handlers/page.ts"]);
  expect(names.get("src/handlers/page.ts")!.sort()).toEqual(
    ["day", "from", "full", "page", "sort", "to", "zone"].sort(),
  );
});
