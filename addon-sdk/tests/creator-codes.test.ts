import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const creator = resolve(import.meta.dirname, "../../create-clockify-addon");
const read = (file: string) => readFileSync(resolve(creator, file), "utf8");
const codes = (text: string) => [...new Set(text.match(/\bE_[A-Z][A-Z0-9_]*\b/g))].sort();

it("types each code that the creator can give, and says in its README what to do", () => {
  const source = codes(
    ["src", "bin"]
      .flatMap((folder) =>
        readdirSync(resolve(creator, folder), { recursive: true, encoding: "utf8" })
          .filter((file) => /\.(mjs|js|html)$/.test(file))
          .map((file) => read(`${folder}/${file}`)),
      )
      .join("\n"),
  );
  expect.soft(codes(read("src/index.d.ts")), "codes of src/index.d.ts").toEqual(source);
  expect.soft(codes(read("README.md")), "codes of README.md").toEqual(source);
});
