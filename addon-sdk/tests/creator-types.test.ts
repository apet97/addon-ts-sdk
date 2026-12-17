import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import schema from "../../create-clockify-addon/addon.spec.schema.json" with { type: "json" };

it("declares exactly the editor schema's webhook events in a strictly valid d.ts", () => {
  const file = resolve(import.meta.dirname, "../../create-clockify-addon/src/index.d.ts");
  const program = ts.createProgram([file], { strict: true, noEmit: true });
  expect(ts.getPreEmitDiagnostics(program).map((error) => error.messageText)).toEqual([]);
  const alias = program
    .getSourceFile(file)
    ?.statements.filter(ts.isTypeAliasDeclaration)
    .find((node) => node.name.text === "WebhookEvent");
  const union = alias && program.getTypeChecker().getTypeFromTypeNode(alias.type);
  const events = union?.isUnion()
    ? union.types.map((type) => type.isStringLiteral() && type.value)
    : [];
  expect(events.sort()).toEqual([...schema.definitions.event.enum].sort());
}, 20_000);
