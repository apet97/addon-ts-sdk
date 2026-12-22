/**
 * What the code of a handler does outside Clockify: a call that goes around `ctx.outside`, a read of an operator
 * variable from the process, a use of a declared service and an address written in the code. The scope check walks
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
  /** The declared kind of service that a node holds: its type comes from the kit. */
  const serviceType = (node) => {
    const symbol = checker.getTypeAtLocation(node).getSymbol();
    return ["OutsideService", "TypedOutsideService"].includes(symbol?.name) &&
      symbol.declarations.some(
        (item) => packageOf(item.getSourceFile().fileName) === packages.sdk,
      )
      ? symbol.name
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
      return name && serviceType(node)
        ? { kind: "use", service: name }
        : undefined;
    }
    if (ts.isBindingElement(node)) {
      const name = (node.propertyName ?? node.name).getText();
      const { initializer } = node.parent.parent;
      if (initializer && isGlobalObject(bare(ts, initializer)))
        return networkGlobal.has(name)
          ? { kind: "call", how: name }
          : undefined;
      return serviceType(node.name)
        ? { kind: "use", service: name }
        : undefined;
    }
    if (!ts.isCallExpression(node)) return;
    const [argument] = node.arguments;
    if (
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require")
    )
      return networkModule.test(textOf(argument) ?? "")
        ? { kind: "call", how: textOf(argument) }
        : undefined;
    const callee = bare(ts, node.expression);
    if (
      !argument ||
      !ts.isPropertyAccessExpression(callee) ||
      callee.name.text !== "fetch"
    )
      return;
    const type = serviceType(callee.expression);
    if (!type) return;
    const value = checker.getTypeAtLocation(argument);
    const text = value.isStringLiteral()
      ? value.value
      : ts.isTemplateExpression(argument)
        ? argument.head.text
        : "";
    if (absolute.test(text))
      return { kind: "address", typed: type === "TypedOutsideService" };
  };
}

/** The finding for one thing that `read` saw in the code of a handler. */
export function outsideFinding(item, { kind, how, name, typed, at }) {
  switch (kind) {
    case "call":
      return {
        code: "E_OUTSIDE_UNDECLARED",
        item,
        at,
        message: `${item} calls a host by itself with ${how} at ${at}, so nobody who approves the add-on sees where data goes. Declare the service in \`outside\` in addon.spec.json: whose address it is, what the add-on sends or reads, and its operator variables. Then call it with ctx.outside.<id>.fetch(…). Clockify itself is on ctx.clockify.`,
      };
    case "address":
      return {
        code: "E_OUTSIDE_ADDRESS",
        item,
        at,
        message: `${item} writes the address of an outside service in the code at ${at}. ${
          typed
            ? "Its spec entry says that a person types the address. Pass the stored address, or declare this one as address.url in `outside`."
            : "Its address is in `outside` in addon.spec.json. Pass only the path that continues it."
        }`,
      };
    case "variable":
      return {
        code: "E_VARIABLE_UNDECLARED",
        item,
        at,
        message: `${item} reads ${name ? `the variable ${name}` : "a variable"} from the environment at ${at}. The deploy command, the generated documents and the start-up check do not know it. Declare it in \`outside.<id>.variables\` in addon.spec.json and read ctx.outside.<id>.variables.${name ?? "NAME"}. A value that one workspace chooses belongs in \`settings\`.`,
      };
  }
}
