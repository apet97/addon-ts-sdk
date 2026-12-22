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
}, 300_000);

interface Schema {
  readonly $ref?: string;
  readonly type?: string;
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly anyOf?: readonly Schema[];
  readonly items?: Schema;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly propertyNames?: Schema;
  readonly patternProperties?: Readonly<Record<string, Schema>>;
  readonly additionalProperties?: boolean;
}

/** The alternatives of a schema, without references. */
function alternatives(node: Schema): Schema[] {
  if (node.$ref) {
    const name = node.$ref.replace("#/definitions/", "");
    return alternatives((schema.definitions as unknown as Record<string, Schema>)[name]!);
  }
  return node.anyOf ? node.anyOf.flatMap(alternatives) : [node];
}

/**
 * Each place where a type takes other names, values or kinds than the schema, as one line. `*` stands for the names
 * that the author chooses, except where `propertyNames` lists them. A property that a member of a union types as never
 * belongs to its other members.
 */
function differences(types: readonly ts.Type[], nodes: readonly Schema[], path: string): string[] {
  const checker = program.getTypeChecker();
  const nothing = ts.TypeFlags.Undefined | ts.TypeFlags.Never;
  const parts = types
    .flatMap((type) => (type.isUnion() ? type.types : [type]))
    .filter((part) => !(part.flags & nothing));
  // An empty schema takes its rules from the `allOf` of its owner.
  if (nodes.some((node) => !Object.keys(node).some((key) => key !== "description"))) return [];

  const typed: string[] = [];
  const objects: ts.Type[] = [];
  const items: ts.Type[] = [];
  for (const part of parts) {
    if (part.isStringLiteral() || part.isNumberLiteral()) typed.push(JSON.stringify(part.value));
    else if (part.flags & ts.TypeFlags.String) typed.push("string");
    else if (part.flags & ts.TypeFlags.Number) typed.push("number");
    else if (part.flags & ts.TypeFlags.BooleanLike) typed.push("boolean");
    else if (part.flags & ts.TypeFlags.Null) typed.push("null");
    else if (checker.isArrayLikeType(part)) {
      typed.push("array");
      items.push(...checker.getTypeArguments(part as ts.TypeReference));
    } else {
      typed.push("object");
      objects.push(part);
    }
  }
  const declared = nodes.flatMap((node) =>
    (node.enum ?? (node.const === undefined ? [] : [node.const])).length
      ? (node.enum ?? [node.const]).map((value) => JSON.stringify(value))
      : [node.type === "integer" ? "number" : String(node.type)],
  );
  const found = compare(path, new Set(typed), new Set(declared));

  const arrays = nodes.flatMap((node) => (node.items ? alternatives(node.items) : []));
  if (arrays.length) found.push(...differences(items, arrays, `${path}[]`));

  const names = new Map<string, { types: ts.Type[]; requiredIn: number }>();
  for (const object of objects) {
    const own = checker.getPropertiesOfType(object).map((property) => ({
      name: property.name,
      type: checker.getTypeOfSymbol(property),
      required: !(property.flags & ts.SymbolFlags.Optional),
    }));
    for (const { type } of checker.getIndexInfosOfType(object))
      own.push({ name: "*", type, required: false });
    for (const { name, type, required } of own) {
      if ((type.isUnion() ? type.types : [type]).every((kind) => kind.flags & nothing)) continue;
      const known = names.get(name) ?? { types: [], requiredIn: 0 };
      known.types.push(type);
      if (required) known.requiredIn++;
      names.set(name, known);
    }
  }
  const known = new Map<string, { nodes: Schema[]; required: boolean }>();
  const holders = nodes.filter((node) => node.type === "object");
  for (const node of holders) {
    const chosen = node.propertyNames
      ? alternatives(node.propertyNames).flatMap((names) => (names.enum ?? []).map(String))
      : ["*"];
    const properties = [
      ...Object.entries(node.properties ?? {}),
      ...Object.values(node.patternProperties ?? {}).flatMap((value) =>
        chosen.map((name) => [name, value] as const),
      ),
      ...(node.additionalProperties ? [["*", {}] as const] : []),
    ];
    for (const [name, value] of properties)
      known.set(name, {
        nodes: [...(known.get(name)?.nodes ?? []), ...alternatives(value)],
        required: holders.every((holder) => holder.required?.includes(name)),
      });
  }
  found.push(...compare(`${path} (names)`, new Set(names.keys()), new Set(known.keys())));
  for (const [name, { types, requiredIn }] of names) {
    const other = known.get(name);
    if (!other) continue;
    const required = requiredIn === objects.length;
    if (required !== other.required)
      found.push(
        `${path}.${name}: the ${required ? "type" : "schema"} alone requires it in each form`,
      );
    found.push(...differences(types, other.nodes, `${path}.${name}`));
  }
  return found;
}

function compare(path: string, type: ReadonlySet<string>, declared: ReadonlySet<string>) {
  return [
    ...[...type]
      .filter((name) => !declared.has(name))
      .map((name) => `${path}: only the type has ${name}`),
    ...[...declared]
      .filter((name) => !type.has(name))
      .map((name) => `${path}: only the schema has ${name}`),
  ];
}

it("types the spec as its schema describes it, field by field", () => {
  const node = statements
    .filter(ts.isTypeAliasDeclaration)
    .find(({ name }) => name.text === "AddonSpec")!;
  const type = program.getTypeChecker().getTypeAtLocation(node.name);
  expect(differences([type], [schema as unknown as Schema], "spec")).toEqual([]);
}, 300_000);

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
