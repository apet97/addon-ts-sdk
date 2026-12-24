/** Whether the spec declares the fields that an action reads from `ctx.body`. */
import { visitHandler } from "./job-starts.mjs";
import { bare } from "./syntax.mjs";

const code = "E_BODY_UNDECLARED";
const list = new Intl.ListFormat("en-GB");

/** Whether an expression is the body of the request: `ctx.body`, or `body` from `const { body } = ctx` or `= ctx.request`. */
function isBody({ ts, checker }, node) {
  const found = bare(ts, node);
  if (ts.isPropertyAccessExpression(found))
    return (
      found.name.text === "body" &&
      Boolean(checker.getTypeAtLocation(found.expression).getProperty("userId"))
    );
  const declaration =
    ts.isIdentifier(found) &&
    checker.getSymbolAtLocation(found)?.valueDeclaration;
  if (
    !declaration ||
    !ts.isBindingElement(declaration) ||
    (declaration.propertyName ?? declaration.name).getText() !== "body"
  )
    return false;
  // `const { subject, body } = message` takes the body of something else.
  const owner = checker.getTypeAtLocation(declaration.parent);
  return ["userId", "rawBody"].some((key) => owner.getProperty(key));
}

/** The ID and the type of each field in the list that the code gives to `parseForm`, where the types show them. */
function fieldsOf({ checker }, node) {
  const element = checker.getTypeAtLocation(node).getNumberIndexType();
  const literal = (field, key) => {
    const property = field.getProperty(key);
    const type = property && checker.getTypeOfSymbolAtLocation(property, node);
    return type?.isStringLiteral() ? type.value : undefined;
  };
  return (element?.isUnion() ? element.types : [element ?? []].flat())
    .map((field) => ({
      id: literal(field, "id"),
      type: literal(field, "type"),
    }))
    .filter(({ id }) => id !== undefined);
}

/**
 * `E_BODY_UNDECLARED`: an action without a declared `body` whose page has a generated button for it, although the
 * handler reads the body, and an action with a declared `body` whose handler reads a field that is not in it. The kit
 * gives a handler only the declared fields. `buttons` holds the paths of the generated buttons.
 */
export function bodyFindings({ slots, buttons, ...analysis }) {
  const { ts, checker, where } = analysis;
  const findings = [];
  for (const { id, type, route, descriptor } of slots) {
    if (type !== "Action") continue;
    const { body } = descriptor;
    let read;
    const forms = [];
    visitHandler(analysis, id, (node) => {
      if (ts.isExpression(node) && isBody(analysis, node)) read ??= node;
      if (
        ts.isCallExpression(node) &&
        node.arguments.length === 2 &&
        checker.getResolvedSignature(node)?.declaration?.name?.getText() ===
          "parseForm" &&
        isBody(analysis, node.arguments[1])
      )
        forms.push(node);
    });
    const note = (node, message) =>
      findings.push({ code, item: id, at: where(node), message });
    if (!body) {
      if (read && buttons.has(route.path))
        note(
          read,
          `${id} reads ctx.body (${where(read)}), but the spec declares no body for it and no code names its path, so its page gets a button that sends no fields. Declare the fields under body of the action, and draw a form with action: "${route.path}".`,
        );
      continue;
    }
    for (const node of forms) {
      const fields = fieldsOf(analysis, node.arguments[0]);
      const at = where(node);
      if (fields.some((field) => field.type === "SECRET")) {
        note(
          node,
          `${id} reads a secret from its form (${at}), and its body in the spec drops the box that clears the secret, so a person cannot remove it. Remove body from the action: parseForm checks each field of the form.`,
        );
        continue;
      }
      const lost = fields
        .map((field) => field.id)
        .filter((name) => !Object.hasOwn(body, name));
      if (lost.length)
        note(
          node,
          `${id} reads ${list.format(lost)} from its form (${at}), but its body in the spec does not declare ${lost.length > 1 ? "them" : "it"}. The kit drops such a field, so the handler never gets its value. Declare each field of the form under body.`,
        );
    }
  }
  return findings;
}
