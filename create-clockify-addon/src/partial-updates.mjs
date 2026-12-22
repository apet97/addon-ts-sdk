import { client, peer, sdk } from "./compile.mjs";
import { bare, returned } from "./syntax.mjs";

const listed = new Intl.ListFormat("en", { type: "conjunction" });

/** The name before the first dot or bracket: `memberships` of `memberships[1]`. */
const groupOf = (path) => /^\w+/.exec(path)[0];

/**
 * The operations that reset what their body leaves out. For each one: `code` builds the body from the record as it was
 * read, and `fields` are the ones that a body must name. A PUT replaces the record, so these are the fields of its body
 * without those that Clockify is known to keep. Of a PATCH, they are those that Clockify is known to reset. The path
 * `memberships[1]` stands for an item that the record has and the list of the body leaves out.
 */
export function replacingOperations(directory) {
  const replacing = new Map();
  let modules;
  try {
    modules = ["operations", "updates", "behavior"].map((name) =>
      peer(`${client}/${name}`, directory),
    );
  } catch {
    // An older client has no request schemas. Its updates then go unchecked.
    return replacing;
  }
  const [{ operations }, updates, { behavior }] = modules;
  const { updateBody } = peer(sdk + "/testing", directory);
  for (const [name, operation] of operations()) {
    const code = updateBody(operation, updates);
    if (!code) continue;
    const { body } = operation.input.properties;
    const schema = (body.items ?? body).properties;
    const kept = new Set();
    const lost = new Set();
    // The body of a PUT is the whole record. A field is safe to leave out only when a recording shows that it stays.
    let whole = operation.method === "PUT";
    for (const { value } of behavior(name).clears ?? []) {
      if (!value?.field) continue;
      // The model names a field as the record does: `timeInterval.end` is the body's `end`.
      const field = [value.field, value.field.split(".").at(-1)].find((path) =>
        Object.hasOwn(schema, groupOf(path)),
      );
      const resets = ["cleared", "reset"].includes(value.onOmit);
      if (field) (resets ? lost : kept).add(field);
      else whole ||= resets;
    }
    const fields = Object.keys(schema).filter(
      (field) =>
        !schema[field].deprecated &&
        (lost.has(field) || (whole && !kept.has(field))),
    );
    replacing.set(name, {
      code,
      fields: [...new Set([...fields, ...lost])],
      list: Boolean(body.items),
    });
  }
  return replacing;
}

/**
 * The check of the body of an update. A right body comes from a builder of the client's `updates` module or from the
 * record as it was read, or it names each field that the update would reset.
 */
export function updateChecks({
  ts,
  checker,
  directory,
  packageOf,
  sourcesOf,
  callsTo,
}) {
  const inner = (node) => bare(ts, node);
  let replacing;

  /** Whether a call builds a body from a record: `projectUpdate.body(…)` or `projectMembershipsBody(…)`. */
  function builds(node) {
    const file = checker
      .getResolvedSignature(node)
      ?.declaration?.getSourceFile().fileName;
    return (
      Boolean(file) &&
      packageOf(file) === client &&
      /[\\/]updates\.d\.[cm]?ts$/.test(file)
    );
  }
  const symbolOf = (node) =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  /** The declaration of `name` in `const { name } = record`. */
  function taken(node) {
    const declaration =
      ts.isIdentifier(node) && symbolOf(node)?.valueDeclaration;
    return declaration && ts.isBindingElement(declaration)
      ? declaration
      : undefined;
  }
  const isOr = (node) =>
    ts.isBinaryExpression(node) &&
    [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(
      node.operatorToken.kind,
    );
  /** The expressions that a name, a branch, a parameter or a call of the project can stand for. */
  function valuesOf(node) {
    if (ts.isAwaitExpression(node)) return valuesOf(inner(node.expression));
    if (ts.isConditionalExpression(node))
      return [node.whenTrue, node.whenFalse];
    if (isOr(node)) return [node.left, node.right];
    const values = sourcesOf(node);
    if (values.length || !ts.isIdentifier(node)) return values;
    const parameter = symbolOf(node)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter)) return [];
    const index = parameter.parent.parameters.indexOf(parameter);
    return callsTo(parameter.parent).flatMap(
      (call) => call.arguments[index] ?? [],
    );
  }
  /** Whether a value is a record that was read, which has an ID, or a part of one. */
  function isRead(input, seen = new Set()) {
    const node = inner(input);
    if (seen.has(node)) return false;
    seen.add(node);
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    if (type.getProperty("id")) return true;
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    )
      return isRead(node.expression, seen);
    const source = taken(node)?.parent.parent;
    if (source?.initializer) return isRead(source.initializer, seen);
    return valuesOf(node).some((value) => isRead(value, seen));
  }

  /**
   * What a value has. A field that the record itself lacks has no value to lose, so an optional field of a record that
   * was read counts. `hidden` says that the code does not show where the value comes from.
   */
  function named(node) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const read = isRead(node);
    return {
      hidden: !read,
      has(field) {
        const property = type.getProperty(field);
        return (
          property !== undefined &&
          (read || !(property.flags & ts.SymbolFlags.Optional))
        );
      },
    };
  }
  const everything = { hidden: false, has: () => true };
  const nothing = { hidden: true, has: () => false };
  function namesOf(input, seen = new Set()) {
    const node = inner(input);
    if (seen.has(node) || (ts.isCallExpression(node) && builds(node)))
      return everything;
    seen.add(node);
    if (ts.isObjectLiteralExpression(node)) return namesIn(node, seen);
    const values = valuesOf(node).map((value) => namesOf(value, seen));
    if (!values.length) return named(node);
    return {
      hidden: values.some(({ hidden }) => hidden),
      has: (field) => values.every((value) => value.has(field)),
    };
  }
  /** The fields that an object literal names, and those of a group in it as `timeEstimate.active`. */
  function namesIn(literal, seen) {
    const parts = literal.properties.map((property) => {
      if (ts.isSpreadAssignment(property))
        return namesOf(property.expression, seen);
      const name = property.name.text;
      if (name === undefined) return nothing;
      const value = property.initializer ?? property.name;
      return {
        hidden: false,
        has(field) {
          if (field === name) return true;
          if (field.startsWith(`${name}[`)) return startsFrom(value, name);
          return (
            field.startsWith(`${name}.`) &&
            namesOf(value).has(field.slice(name.length + 1))
          );
        },
      };
    });
    return {
      hidden: parts.some(({ hidden }) => hidden),
      has: (field) => parts.some((part) => part.has(field)),
    };
  }
  /** Whether a list is made from the one that the record has: `[...project.memberships, { userId }]`. */
  function startsFrom(input, group, seen = new Set()) {
    const node = inner(input);
    if (seen.has(node)) return false;
    seen.add(node);
    const from = (value) => startsFrom(value, group, seen);
    if (ts.isArrayLiteralExpression(node))
      return node.elements.some(
        (item) => ts.isSpreadElement(item) && from(item.expression),
      );
    if (ts.isPropertyAccessExpression(node) && node.name.text === group)
      return isRead(node.expression);
    const element = taken(node);
    if (element) return (element.propertyName ?? element.name).text === group;
    // A record without the list has no item to lose.
    if (isOr(node)) return from(node.left) || from(node.right);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = inner(node.expression);
      if (ts.isPropertyAccessExpression(callee) && from(callee.expression))
        return true;
      if (node.arguments?.some(from)) return true;
    }
    const values = valuesOf(node);
    return values.length > 0 && values.every(from);
  }
  /** The bodies in a list: the items of a literal, or what the function of `map` gives. */
  function itemsOf(input, seen = new Set()) {
    const node = inner(input);
    if (seen.has(node)) return [];
    seen.add(node);
    if (ts.isArrayLiteralExpression(node))
      return node.elements.flatMap((item) =>
        ts.isSpreadElement(item) ? itemsOf(item.expression, seen) : [item],
      );
    if (ts.isCallExpression(node)) {
      const callee = inner(node.expression);
      const [each] = node.arguments;
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "map" &&
        each &&
        ts.isFunctionLike(inner(each))
      )
        return returned(ts, inner(each));
    }
    const values = valuesOf(node);
    return values.length
      ? values.flatMap((value) => itemsOf(value, seen))
      : [undefined];
  }

  /** The body of a call: the `body` of its request, or the request itself when the fields stand beside the ID. */
  function bodyOf(access) {
    let callee = access;
    while (inner(callee.parent) === access) callee = callee.parent;
    const call = callee.parent;
    if (!ts.isCallExpression(call) || call.expression !== callee) return;
    const literal = (input, seen = new Set()) => {
      const node = input && inner(input);
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (ts.isObjectLiteralExpression(node)) return node;
      for (const value of valuesOf(node)) {
        const found = literal(value, seen);
        if (found) return found;
      }
    };
    const request = literal(call.arguments[0]);
    const body = request?.properties.find(({ name }) => name?.text === "body");
    return body ? (body.initializer ?? body.name) : request;
  }

  /** An update whose body is not made from the record, so that Clockify resets what it leaves out. */
  function partialUpdate(operation, access) {
    replacing ??= replacingOperations(directory);
    if (!replacing.has(operation)) return;
    const { code, fields, list } = replacing.get(operation);
    const body = bodyOf(access);
    for (const item of body && list ? itemsOf(body) : [body]) {
      const names = item ? namesOf(item) : nothing;
      // An update of an expense takes only the fields that its `changeFields` lists.
      if (names.has("changeFields")) continue;
      const missing = new Set(
        fields
          .filter((field) => !names.has(field))
          .map((field) => {
            const group = groupOf(field);
            if (field.includes("[")) return `the ${group} that the record has`;
            return names.has(group) ? field : group;
          }),
      );
      if (!missing.size) continue;
      const onPurpose = names.hidden
        ? "The body can also be an object literal that names each field."
        : fields.some((field) => field.includes("["))
          ? "To remove the others on purpose, give it { replace: true } as well."
          : "To reset a field on purpose, name it in the body.";
      return {
        code: "E_PARTIAL_UPDATE",
        operation,
        escape: "partial-update",
        says: (id, at) =>
          names.hidden
            ? `${id} sends ${operation} at ${at} with a body that the check cannot follow to the record.`
            : `${id} sends ${operation} at ${at} with a body that leaves out ${listed.format(missing)}.`,
        advice: `Clockify can reset what this update leaves out, and its answer does not say so. Read the record first (current), and send ${code} from "${client}/updates". ${onPurpose} If the check is wrong about this body, write a // partial-update: <reason> comment above the line.`,
      };
    }
  }

  return { partialUpdate };
}
