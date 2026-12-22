import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { cloneOf as cloneOfCreator } from "../../create-clockify-addon/src/planted/clone.mjs";
import { cloneOf } from "../src/shared/clone";
import { collectGarbage } from "./garbage";

const post = (body: BodyInit) => new Request("https://a.example", { method: "POST", body });
const messages: Record<string, () => Request | Response> = {
  "an answer": () => new Response("text", { status: 400 }),
  "an answer 204": () => new Response(null, { status: 204 }),
  "a request": () => post("text"),
  "a request with a form": () => post(new URLSearchParams({ name: "text" })),
};

// Without the helper, this fails on Node 22.13.0, which a job of the CI uses.
describe.each([
  ["the kit", cloneOf],
  ["the creator", cloneOfCreator as typeof cloneOf],
])("the helper of %s", (_, clone) => {
  it.each(Object.keys(messages))("lets %s keep its body when its clones are gone", async (name) => {
    const text = await messages[name]!().text();
    const original = messages[name]!();
    const readOne = async () => expect(await clone(original).text()).toBe(text);
    for (let count = 0; count < 3; count++) {
      await readOne();
      await collectGarbage();
    }
    expect(await original.text()).toBe(text);
  });
});

/** Where each of these files clones something by itself. */
function clones(root: string, pattern: string) {
  const found: string[] = [];
  const paths = globSync(pattern, { cwd: root }).map((path) => path.replaceAll("\\", "/"));
  for (const path of paths) {
    const file = ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), 99, true);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "clone"
      )
        found.push(path);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { found, read: paths.length };
}

it("is the only place that clones a request or an answer, so every original keeps its body", () => {
  const kit = clones("src", "**/*.ts");
  expect(kit.found).toEqual(["shared/clone.ts"]);
  const creator = clones("../create-clockify-addon/src", "**/*.mjs");
  expect(creator.found).toEqual(["planted/clone.mjs"]);
  expect(Math.min(kit.read, creator.read)).toBeGreaterThan(50);
  // A shape has no such helper. It reads the text of a request and sends a new request with it.
  const shapes = clones("../create-clockify-addon/shapes", "**/*.ts");
  expect(shapes.found).toEqual([]);
  expect(shapes.read).toBeGreaterThan(30);
});
