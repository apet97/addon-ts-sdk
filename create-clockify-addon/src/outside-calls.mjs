/**
 * What the code of a handler does outside Clockify: a call that goes around `ctx.outside` and `ctx.deliver`, a read of
 * an operator variable from the process, a use of a service and an address written in the code. The scope check walks
 * the code and asks `read` about each node.
 */

const networkGlobal = new Set([
  "fetch",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
]);
/** The modules of Node and Workers that open a connection. */
const networkModule =
  /^(?:(?:node:)?(?:https?|http2|net|tls|dgram)|cloudflare:sockets|undici)$/;
/** The parts of these modules that open none. */
const offline = /^(?:isIP(?:v[46])?|BlockList|STATUS_CODES|METHODS)$/;
const environmentModule = /^(?:(?:node:)?process|cloudflare:workers)$/;
const absolute = /^[a-z][a-z0-9+.-]*:\/\//i;

export function outsideReader({ ts, checker, bare, packageOf, own, packages }) {
  const inType = (node) => {
    for (let at = node; at && !ts.isStatement(at); at = at.parent)
      if (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at))
        return true;
    return false;
  };
  const isGlobalObject = (node) =>
    ts.isIdentifier(node) && ["globalThis", "self"].includes(node.text);
  const textOf = (node) =>
    node && ts.isStringLiteralLike(node) ? node.text : undefined;
  /** The name of a type that the kit declares. */
  const kitType = (type) => {
    const symbol = type?.getSymbol();
    return symbol?.declarations?.some(
      (item) => packageOf(item.getSourceFile().fileName) === packages.sdk,
    )
      ? symbol.name
      : undefined;
  };
  const isService = (node) =>
    ["OutsideService", "TypedOutsideService"].includes(
      kitType(checker.getTypeAtLocation(node)),
    );
  /** The texts that a value can be. Empty when its type does not say. */
  const textsOf = (node) => {
    // The type of `to` in `{ to }` is that of the variable, not of the property.
    const type = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getTypeOfSymbolAtLocation(
          checker.getShorthandAssignmentValueSymbol(node.parent),
          node,
        )
      : checker.getTypeAtLocation(node);
    const parts = type.isUnion() ? type.types : [type];
    return parts.every((part) => part.isStringLiteral())
      ? parts.map(({ value }) => value)
      : [];
  };
  /** An address that the code writes where the kit takes one. */
  const address = (node) => {
    const texts = ts.isTemplateExpression(node)
      ? [node.head.text]
      : textsOf(node);
    return texts.some((text) => absolute.test(text))
      ? { kind: "address" }
      : undefined;
  };
  /** The module and the name that an import gives to an identifier. */
  const imported = (symbol) => {
    const from = symbol?.declarations?.[0];
    let statement = from;
    while (statement && !ts.isImportDeclaration(statement))
      statement = statement.parent;
    return (
      statement && {
        module: statement.moduleSpecifier.text,
        name: ts.isImportSpecifier(from)
          ? (from.propertyName ?? from.name).text
          : undefined,
      }
    );
  };
  /** The name of the variable in `env.NAME` or `env["NAME"]`. */
  const variable = (environment) => {
    const { parent } = environment;
    const name = ts.isPropertyAccessExpression(parent)
      ? parent.name.text
      : ts.isElementAccessExpression(parent)
        ? textOf(parent.argumentExpression)
        : undefined;
    return { kind: "variable", name };
  };

  function identifier(node) {
    const { parent } = node;
    if (
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      inType(node)
    )
      return;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : checker.getSymbolAtLocation(node);
    const source = imported(symbol);
    if (source) {
      if (environmentModule.test(source.module) && source.name === "env")
        return variable(node);
      const member =
        source.name ??
        (ts.isPropertyAccessExpression(parent) ? parent.name.text : "");
      return (networkModule.test(source.module) && !offline.test(member)) ||
        (source.module === packages.client + "/bounded-fetch" &&
          source.name === "boundedFetch")
        ? { kind: "call", how: `${node.text} from ${source.module}` }
        : undefined;
    }
    if (networkGlobal.has(node.text) && !(symbol?.declarations ?? []).some(own))
      return { kind: "call", how: node.text };
  }

  return function read(node) {
    if (ts.isIdentifier(node)) return identifier(node);
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const target = bare(ts, node.expression);
      const name = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : textOf(node.argumentExpression);
      if (isGlobalObject(target) && networkGlobal.has(name))
        return { kind: "call", how: name };
      if (
        ts.isIdentifier(target) &&
        target.text === "process" &&
        name === "env"
      )
        return variable(node);
      return name && isService(node)
        ? { kind: "use", services: [name] }
        : undefined;
    }
    if (ts.isBindingElement(node)) {
      const name = (node.propertyName ?? node.name).getText();
      const { initializer } = node.parent.parent;
      if (initializer && isGlobalObject(bare(ts, initializer)))
        return networkGlobal.has(name)
          ? { kind: "call", how: name }
          : undefined;
      return isService(node.name)
        ? { kind: "use", services: [name] }
        : undefined;
    }
    // A message for ctx.deliver, wherever the code makes it.
    if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      ["to", "readBack"].includes(node.name.text) &&
      kitType(checker.getContextualType(node.parent)) === "DeliveryMessage"
    )
      return address(node.initializer ?? node.name);
    if (!ts.isCallExpression(node)) return;
    const [argument] = node.arguments;
    if (
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require")
    )
      return networkModule.test(textOf(argument) ?? "")
        ? { kind: "call", how: textOf(argument) }
        : undefined;
    if (!argument) return;
    const callee = bare(ts, node.expression);
    if (kitType(checker.getTypeAtLocation(callee)) === "Deliver")
      return { kind: "message", services: textsOf(argument) };
    if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "fetch" &&
      isService(callee.expression)
    )
      return address(argument);
  };
}

/** The finding for one thing that `read` saw in the code of a handler. `outside` is that block of the spec. */
export function outsideFinding(
  item,
  { kind, how, name, services, at },
  outside = {},
) {
  switch (kind) {
    case "call":
      return {
        code: "E_OUTSIDE_UNDECLARED",
        item,
        at,
        message: `${item} calls a host by itself with ${how} at ${at}, so nobody who approves the add-on sees where data goes. Declare the service in \`outside\` in addon.spec.json: whose address it is, what the add-on sends or reads, and its operator variables. Then call it with ctx.outside.<id>.fetch(…), or send it a message from a job with ctx.deliver("<id>", …). Clockify itself is on ctx.clockify.`,
      };
    case "message": {
      const unsaid = services.find((id) => !outside[id]?.sends?.length);
      if (services.length && unsaid === undefined) return;
      const unseen = "so nobody who approves the add-on sees where data goes";
      return {
        code: "E_OUTSIDE_UNDECLARED",
        item,
        at,
        message: `${item} sends a message with ctx.deliver at ${at}${
          unsaid === undefined
            ? ", and the check cannot see to which service. Write the ID of the service in the call"
            : Object.hasOwn(outside, unsaid)
              ? `, and the spec says only what the add-on reads there, ${unseen}. Add \`sends\` to \`outside.${unsaid}\` in addon.spec.json: what the add-on sends there, in words`
              : `, and the spec does not declare the service ${unsaid}, ${unseen}. Add "${unsaid}" to \`outside\` in addon.spec.json: whose address it is, what the add-on sends there, and its operator variables. Then run npm run regenerate`
        }.`,
      };
    }
    case "address":
      return {
        code: "E_OUTSIDE_ADDRESS",
        item,
        at,
        message: `${item} writes the address of an outside service in the code at ${at}. The address belongs in \`outside\` in addon.spec.json, as address.url. Then pass only the path that continues it. When a person types the address, pass the stored one.`,
      };
    case "variable":
      return {
        code: "E_VARIABLE_UNDECLARED",
        item,
        at,
        message: `${item} reads ${name ? `the variable ${name}` : "a variable"} from the environment at ${at}. The deploy command, the generated documents and the start-up check do not know it. Declare it in \`outside.<id>.variables\` in addon.spec.json and read ctx.outside.<id>.variables.${name ?? "NAME"}. A value that one workspace chooses belongs in \`settings\`, and a secret that a person types in ctx.secrets.`,
      };
  }
}
