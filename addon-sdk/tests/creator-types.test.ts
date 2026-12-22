import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import schema from "../../create-clockify-addon/addon.spec.schema.json" with { type: "json" };

const folder = resolve(import.meta.dirname, "../../create-clockify-addon/src");
const program = ts.createProgram([join(folder, "index.d.ts")], { strict: true, noEmit: true });
const statements = program.getSourceFile(join(folder, "index.d.ts"))!.statements;

/** The strings of a union type of the declarations. */
function union(node: ts.TypeNode): string[] {
  const type = program.getTypeChecker().getTypeFromTypeNode(node);
  return type.isUnion()
    ? type.types.flatMap((part) => (part.isStringLiteral() ? [part.value] : []))
    : [];
}
const alias = (name: string) =>
  union(statements.filter(ts.isTypeAliasDeclaration).find((node) => node.name.text === name)!.type);

it("declares exactly the editor schema's webhook events in a strictly valid d.ts", () => {
  expect(ts.getPreEmitDiagnostics(program).map((error) => error.messageText)).toEqual([]);
  expect(alias("WebhookEvent").sort()).toEqual([...schema.definitions.event.enum].sort());
}, 20_000);

it("declares each code of a refusal and of a scope finding", () => {
  const sources = readdirSync(folder)
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => ({ name, text: readFileSync(join(folder, name), "utf8") }));
  const codes = (pattern: RegExp, files = sources) => [
    ...new Set(files.flatMap(({ text }) => [...text.matchAll(pattern)].map(([, code]) => code!))),
  ];
  const refusals = codes(/(?:refuse|AddonSpecError)\(\s*"(E_\w+)"/g);
  expect(refusals.length).toBeGreaterThan(20);
  expect(alias("AddonSpecErrorCode")).toEqual(expect.arrayContaining(refusals));

  const finding = statements
    .filter(ts.isInterfaceDeclaration)
    .find((node) => node.name.text === "ScopeFinding")!
    .members.filter(ts.isPropertySignature)
    .find((member) => member.name.getText() === "code")!;
  const checks = sources.filter(({ name }) => /^(?:scopes|.*-checks?)\.mjs$/.test(name));
  const reported = codes(/\bcode: "(E_\w+)"/g, checks).filter(
    (code) => !code.startsWith("E_INVARIANTS_"),
  );
  expect(reported.length).toBeGreaterThan(8);
  expect(union(finding.type!)).toEqual(expect.arrayContaining(reported));
});
