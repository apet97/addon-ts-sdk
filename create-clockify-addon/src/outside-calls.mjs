/**
 * What the code of a handler does outside Clockify: a call that goes around `ctx.outside` and `ctx.deliver`, a read of
 * an operator variable from the process, a use of a service, a message, an address written in the code and a package
 * whose code nobody checked. The scope check walks the code and asks `read` about each node. The rules follow what a
 * name stands for, not how it is written.
 */
import { isBuiltin } from "node:module";
import { returned } from "./syntax.mjs";

const networkGlobal = new Set([
  "fetch",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
]);
/** The modules of Node and Workers that open a connection. */
const networkModule =
  /^(?:(?:node:)?(?:https?|http2|net|tls|dgram)|cloudflare:sockets|undici)$/;
/** The module that starts other programs. Such a program, like curl, can send data to any host. */
const programModule = /^(?:node:)?child_process$/;
const reachesOut = (module) =>
  networkModule.test(module) || programModule.test(module);
/** What a use of such a module is. `how` names it in the finding. */
const outsideUse = (module, how) =>
  programModule.test(module)
    ? { kind: "program", how, escape: "raw-program" }
    : { kind: "call", how };
/** The parts of these modules that open none. */
const offline = /^(?:isIP(?:v[46])?|BlockList|STATUS_CODES|METHODS)$/;
const environmentModule = /^(?:(?:node:)?process|cloudflare:workers)$/;
const absolute = /^[a-z][a-z0-9+.-]*:\/\//i;
/** Methods that keep the start of the text that they are called on. */
const keepsStart = new Set([
  "concat",
  "join",
  "padEnd",
  "replace",
  "replaceAll",
  "toString",
  "trim",
  "trimEnd",
  "trimStart",
]);
/** More ways to start than this are not told apart. */
const MAX_STARTS = 64;
/** The Slack Web API: the main host or the host of a workspace. An incoming webhook answers a failure with 4xx. */
const slackWebApi =
  /^https:\/\/(?!hooks\.)(?:[a-z0-9-]+\.)*slack\.com(?:[/:?]|$)/i;
/** The handlers whose answer a person waits for, by their ID. That person sees that a call failed. */
const attended = /^(?:actions|components|links|settings|views)\b/;

/** A declared variable without a value stops the start, and the manifest is of use before the operator has the values. */
const withoutValue =
  "To start the add-on before the operator has the values, put an example value in .env (.dev.vars for a Worker).";

/** What a handler uses in place of a variable that the runtime reads itself. */
const insteadOf = {
  ADDON_KEY:
    "ctx.links signs links with it, and the kit encrypts tokens with it. Declare a key of your own under another name in `variables`.",
  ADDON_KEY_NEW: "A handler does not need it.",
  CLOCKIFY_PARENT_ORIGIN: "Read ctx.parentOrigin.",
  DATABASE_PATH: "Use ctx.db.",
  DATABASE_URL: "Use ctx.db.",
  DB: "Use ctx.db.",
  DEVELOPER_MODE: "ctx.clockify calls the right Clockify by itself.",
  PUBLIC_BASE_URL:
    "Read ctx.publicOrigin, or make a link to the add-on with ctx.links.url.",
  ALLOW_EPHEMERAL_STORAGE: "A handler does not need it.",
  ALLOW_LOCAL_REQUEST_ORIGIN: "A handler does not need it.",
  OUTSIDE_LOCAL_ORIGIN:
    "ctx.outside.<id>.fetch and ctx.deliver follow it by themselves.",
  LISTEN_HOST: "A handler does not need it.",
  PORT: "A handler does not need it.",
};

/**
 * Whether a variable says where the add-on keeps its data: it has the name of a place, and the source file that reads it
 * works with files. The same file can read the address or the key of a service.
 */
export const namesOwnFiles = (ts, source, name = "") =>
  /(?:^|_)(?:DIR|DIRECTORY|FOLDER|FILE|PATH)$/.test(name) &&
  source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      /^(?:node:)?fs(?:\/promises)?$/.test(statement.moduleSpecifier.text),
  );

export function outsideReader({
  ts,
  program,
  checker,
  bare,
  packageOf,
  own,
  packages,
}) {
  const inType = (node) => {
    for (let at = node; at && !ts.isStatement(at); at = at.parent)
      if (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at))
        return true;
    return false;
  };
  const textOf = (node) =>
    node && ts.isStringLiteralLike(node) ? node.text : undefined;
  const typeOf = (node) => checker.getTypeAtLocation(node);
  const parts = (type) =>
    type.isUnionOrIntersection() ? type.types.flatMap(parts) : [type];
  const resolved = (symbol) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const isGlobalObject = (node) =>
    parts(typeOf(node)).some(
      (part) => part.getSymbol()?.escapedName === "globalThis",
    ) ||
    (ts.isIdentifier(node) && ["globalThis", "self"].includes(node.text));
  const isEnvironment = (type) =>
    parts(type).some((part) => part.getSymbol()?.name === "ProcessEnv");

  const inKit = (declaration) =>
    packageOf(declaration.getSourceFile().fileName) === packages.sdk;
  /** Whether a type holds the type of the kit with this name. */
  const isKitType = (type, name) =>
    parts(type).some((part) => {
      const symbol = part.getSymbol();
      return symbol?.name === name && symbol.declarations.some(inKit);
    });
  /** Whether a type is that of `ctx.outside`. */
  const holdsServices = (type) =>
    parts(type).some((part) =>
      part
        .getSymbol()
        ?.declarations?.some(
          ({ parent }) =>
            parent &&
            ts.isTypeAliasDeclaration(parent) &&
            parent.name.text === "OutsideServices" &&
            inKit(parent),
        ),
    );
  /** Every ID that an index can be, or undefined when its type does not list them. */
  const literals = (node) => {
    const types = parts(typeOf(node));
    return types.every((type) => type.isStringLiteral())
      ? types.map(({ value }) => value)
      : undefined;
  };
  const allOf = (type) => type.getProperties().map(({ name }) => name);
  const nameOf = (element) => {
    const name = element.propertyName ?? element.name;
    return ts.isIdentifier(name) ? name.text : textOf(name.expression ?? name);
  };
  const outer = (node) => {
    let at = node;
    while (at.parent && bare(ts, at.parent) !== at.parent) at = at.parent;
    return at;
  };
  const isMember = (node) => {
    const at = outer(node);
    return (
      (ts.isPropertyAccessExpression(at.parent) ||
        ts.isElementAccessExpression(at.parent)) &&
      at.parent.expression === at
    );
  };
  /** Whether the value only gets a name here, whose own uses are read too. */
  const isRenamed = (node) => {
    const at = outer(node);
    return (
      ts.isVariableDeclaration(at.parent) &&
      at.parent.initializer === at &&
      !at.parent.type
    );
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
  /** The module at whose top level a declaration is: "" for the global scope, undefined inside a class or interface. */
  const moduleOf = (declaration) => {
    let at = declaration;
    if (ts.isVariableDeclaration(at)) at = at.parent.parent;
    const scope =
      ts.isSourceFile(at) || ts.isModuleDeclaration(at) ? at : at.parent;
    const module =
      scope && ts.isModuleBlock(scope) ? scope.parent : (scope ?? at);
    if (ts.isModuleDeclaration(module))
      return ts.isStringLiteral(module.name)
        ? module.name.text
        : module.name.text === "global"
          ? ""
          : undefined;
    if (!ts.isSourceFile(module)) return;
    return ts.isExternalModule(module) ? packageOf(module.fileName) : "";
  };
  /** The call that a name stands for, when it is a part of the platform or of the client that opens a connection. */
  function network(input, at) {
    const symbol = resolved(input);
    for (const declaration of symbol?.declarations ?? []) {
      if (own(declaration)) continue;
      const module = moduleOf(declaration);
      const whole =
        ts.isSourceFile(declaration) || ts.isModuleDeclaration(declaration);
      if (module === "" && networkGlobal.has(symbol.name))
        return { kind: "call", how: symbol.name };
      if (
        reachesOut(module ?? "") &&
        (whole ? !isMember(at) : !offline.test(symbol.name))
      )
        return outsideUse(
          module,
          whole ? module : `${symbol.name} from ${module}`,
        );
      if (module === packages.client && symbol.name === "boundedFetch")
        return { kind: "call", how: `${symbol.name} from ${module}` };
    }
  }
  const outsidePackage = (module) =>
    /^[./#]/.test(module) || isBuiltin(module) || module.includes(":")
      ? undefined
      : [module.split("/", module.startsWith("@") ? 2 : 1).join("/")].find(
          (name) => name !== packages.sdk && name !== packages.client,
        );

  /** What a member of an object is: a part of the global object, of a module, or of the environment. */
  function member(node, object, name, property) {
    const symbol = property ?? (name && typeOf(object).getProperty(name));
    if (isEnvironment(typeOf(object))) return { kind: "variable", name };
    if (isGlobalObject(object) && networkGlobal.has(name))
      return { kind: "call", how: name };
    return symbol && network(symbol, node);
  }

  /** Whether an identifier only names a declaration, a property or a type. */
  const isName = (node) => {
    const { parent } = node;
    return (
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      (ts.isBindingElement(parent) && parent.initializer !== node) ||
      ((ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
        parent.name === node) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      inType(node)
    );
  };

  function identifier(node) {
    const { parent } = node;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : checker.getSymbolAtLocation(node);
    const called = network(symbol, node);
    if (called) return called;
    const source = imported(symbol);
    const target = resolved(symbol);
    if (source) {
      const { module } = source;
      const name =
        source.name ??
        (ts.isPropertyAccessExpression(parent) ? parent.name.text : "");
      if (environmentModule.test(module) && name === "env") {
        const environment = source.name ? node : parent;
        return isEnvironment(typeOf(environment)) && isMember(environment)
          ? undefined
          : {
              kind: "variable",
              name:
                ts.isPropertyAccessExpression(environment.parent) &&
                isMember(environment)
                  ? environment.parent.name.text
                  : undefined,
            };
      }
      // Without the types of the module, only the import says what the name is.
      if (!target?.declarations && reachesOut(module) && !offline.test(name))
        return outsideUse(module, `${node.text} from ${module}`);
      const from = /^[./#]/.test(module)
        ? target?.declarations?.find((item) => !own(item))
        : undefined;
      const external = outsidePackage(
        from ? (moduleOf(from) ?? "./") || "./" : module,
      );
      if (external) return { kind: "package", name: external };
    }
    if (networkGlobal.has(node.text) && !symbol?.declarations)
      return { kind: "call", how: node.text };
  }

  /** An expression that holds the environment or `ctx.outside` as a whole. */
  function whole(node) {
    if (isMember(node)) return;
    const type = typeOf(node);
    if (isEnvironment(type) && !isRenamed(node)) return { kind: "variable" };
    if (holdsServices(type) && !isRenamed(node))
      return { kind: "use", services: allOf(type) };
  }

  /** The declaration that gives a name its one value. */
  const valueOf = (node) => {
    const symbol = resolved(
      ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node),
    );
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  };
  /** The IDs of the services that an expression can be, or undefined when the code does not show them. */
  function servicesOf(input, within = []) {
    const node = bare(ts, input);
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    )
      return holdsServices(typeOf(node.expression))
        ? ts.isPropertyAccessExpression(node)
          ? [node.name.text]
          : literals(node.argumentExpression)
        : servicesFrom(node, within);
    if (!ts.isIdentifier(node)) return;
    const from = valueOf(node);
    if (from && ts.isBindingElement(from) && holdsServices(typeOf(from.parent)))
      return [nameOf(from)];
    return servicesFrom(node, within);
  }
  /** The services of all values that a name or a member gets, such as those that the callers of a function pass. */
  function servicesFrom(node, within) {
    if (within.includes(node)) return;
    const given = origins(node).map((value) =>
      servicesOf(value, [...within, node]),
    );
    return given.length && given.every(Boolean)
      ? [...new Set(given.flat())]
      : undefined;
  }

  let given;
  /** What the project's code gives a declaration after its start: the arguments of a parameter, the values assigned to a variable. */
  function givenTo(declaration) {
    if (!given) {
      given = new Map();
      const add = (to, value) =>
        to && value && given.set(to, [...(given.get(to) ?? []), value]);
      const look = (node) => {
        if (ts.isCallExpression(node) || ts.isNewExpression(node))
          checker
            .getResolvedSignature(node)
            ?.declaration?.parameters?.forEach(
              (parameter, index) =>
                own(parameter) && add(parameter, node.arguments?.[index]),
            );
        else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ) {
          const { left, right } = node;
          if (ts.isIdentifier(left)) add(valueOf(left), right);
          // `this.base = base` in a constructor.
          else if (ts.isPropertyAccessExpression(left))
            add(valueOf(left.name), right);
        }
        ts.forEachChild(node, look);
      };
      for (const file of program.getSourceFiles()) if (own(file)) look(file);
    }
    return given.get(declaration) ?? [];
  }

  /** What each of these gives for the expressions that a value can come from, without going around in a circle. */
  const through = (input, within, read) => {
    const node = bare(ts, input);
    if (within.includes(node)) return [];
    const next = [...within, node];
    const found = read(node, next);
    if (found) return found;
    if (ts.isConditionalExpression(node))
      return [node.whenTrue, node.whenFalse].flatMap((side) =>
        through(side, next, read),
      );
    if (ts.isAwaitExpression(node)) return through(node.expression, next, read);
    const called =
      ts.isCallExpression(node) &&
      checker.getResolvedSignature(node)?.declaration;
    const values =
      called && own(called) && called.body
        ? returned(ts, called)
        : origins(node, next);
    return values.flatMap((value) => through(value, next, read));
  };
  /** The values of the property `key` in the objects that an expression can be. */
  const propertyIn = (object, key, within) =>
    through(object, within, (node, next) => {
      if (!ts.isObjectLiteralExpression(node)) return;
      for (const property of node.properties.toReversed()) {
        if (ts.isSpreadAssignment(property)) {
          const found = propertyIn(property.expression, key, next);
          if (found.length) return found;
        } else if (property.name && nameOf(property) === key)
          return [property.initializer ?? property.name];
      }
      return [];
    });
  /** The items of the lists that an expression can be, or only the one at `index`. */
  const itemsIn = (list, within, index) =>
    through(list, within, (node, next) =>
      ts.isArrayLiteralExpression(node)
        ? (index === undefined
            ? [...node.elements]
            : node.elements.slice(index, index + 1)
          ).flatMap((item) =>
            ts.isSpreadElement(item)
              ? itemsIn(item.expression, next)
              : ts.isOmittedExpression(item)
                ? []
                : [item],
          )
        : undefined,
    );
  /** The values that a variable, a parameter or an element of a pattern gets. */
  function valuesOf(declaration, within) {
    const { parent } = declaration;
    const start = declaration.initializer ? [declaration.initializer] : [];
    if (ts.isVariableDeclaration(declaration))
      return ts.isForOfStatement(parent.parent)
        ? itemsIn(parent.parent.expression, within)
        : [...start, ...givenTo(declaration)];
    if (ts.isParameter(declaration)) {
      // `to` of `list.map((to) => …)` is each item of the list.
      const call = outer(parent).parent;
      const callee = ts.isCallExpression(call) && bare(ts, call.expression);
      const list =
        callee &&
        ts.isPropertyAccessExpression(callee) &&
        /^(?:map|flatMap|forEach|filter|find)$/.test(callee.name.text) &&
        bare(ts, call.arguments[0]) === parent &&
        parent.parameters[0] === declaration;
      return [
        ...start,
        ...givenTo(declaration),
        ...(list ? itemsIn(callee.expression, within) : []),
      ];
    }
    if (!ts.isBindingElement(declaration)) return [];
    // `rest.url` of `{ service, ...rest }` is a property of the whole object.
    if (declaration.dotDotDotToken)
      return ts.isObjectBindingPattern(parent)
        ? valuesOf(parent.parent, within)
        : [];
    return [
      ...start,
      ...valuesOf(parent.parent, within).flatMap((value) =>
        ts.isObjectBindingPattern(parent)
          ? propertyIn(value, nameOf(declaration), within)
          : itemsIn(value, within, parent.elements.indexOf(declaration)),
      ),
    ];
  }
  /** The expressions that give a name or a member its value: `o.url` of `post({ url })`, `this.base` of `new Api(base)`. */
  function origins(node, within = []) {
    if (ts.isElementAccessExpression(node)) {
      const key = textOf(node.argumentExpression);
      return key === undefined
        ? itemsIn(node.expression, within)
        : propertyIn(node.expression, key, within);
    }
    const isAccess = ts.isPropertyAccessExpression(node);
    if (!isAccess && !ts.isIdentifier(node)) return [];
    const from = valueOf(isAccess ? node.name : node);
    if (!from || !own(from)) return [];
    if (ts.isShorthandPropertyAssignment(from)) return [from.name];
    if (
      ts.isVariableDeclaration(from) ||
      ts.isParameter(from) ||
      ts.isBindingElement(from)
    )
      return valuesOf(from, within);
    const values = [
      ...(from.initializer ? [from.initializer] : []),
      ...givenTo(from),
    ];
    return values.length || !isAccess
      ? values
      : propertyIn(node.expression, node.name.text, within);
  }

  /** The texts that an expression can start with. `whole` says that the text ends there and what follows it counts. */
  function starts(input, seen = []) {
    const node = bare(ts, input);
    const unknown = [{ text: "", whole: false }];
    if (seen.includes(node)) return unknown;
    const of = (part) => (part ? starts(part, [...seen, node]) : unknown);
    const any = (...options) => options.flatMap(of).slice(0, MAX_STARTS);
    const join = (first, ...rest) =>
      rest.reduce(
        (before, part) =>
          before
            .flatMap((left) =>
              left.whole && !absolute.test(left.text)
                ? (Array.isArray(part) ? part : of(part)).map((right) => ({
                    text: left.text + right.text,
                    whole: right.whole,
                    from: left.text ? left.from : right.from,
                  }))
                : [left],
            )
            .slice(0, MAX_STARTS),
        first,
      );
    const text = (value) => [{ text: value, whole: true, from: node }];
    if (ts.isStringLiteralLike(node)) return text(node.text);
    if (ts.isTemplateExpression(node))
      return join(
        text(node.head.text),
        ...node.templateSpans.flatMap(({ expression, literal }) => [
          expression,
          text(literal.text),
        ]),
      );
    if (ts.isConditionalExpression(node))
      return any(node.whenTrue, node.whenFalse);
    if (ts.isAwaitExpression(node)) return of(node.expression);
    if (ts.isArrayLiteralExpression(node)) return of(node.elements[0]);
    if (ts.isBinaryExpression(node))
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.PlusToken:
          return join(of(node.left), node.right);
        case ts.SyntaxKind.QuestionQuestionToken:
        case ts.SyntaxKind.BarBarToken:
          return any(node.left, node.right);
        case ts.SyntaxKind.AmpersandAmpersandToken:
          return of(node.right);
        default:
          return unknown;
      }
    if (ts.isNewExpression(node))
      return node.expression.getText() === "URL"
        ? any(...(node.arguments ?? []))
        : unknown;
    if (ts.isCallExpression(node)) {
      const callee = bare(ts, node.expression);
      const body = checker.getResolvedSignature(node)?.declaration;
      if (body && own(body) && body.body) return any(...returned(ts, body));
      if (ts.isPropertyAccessExpression(callee))
        return keepsStart.has(callee.name.text)
          ? of(callee.expression)
          : unknown;
      return callee.getText() === "String" ? of(node.arguments[0]) : unknown;
    }
    const type = typeOf(node);
    if (type.isStringLiteral()) return text(type.value);
    const values = origins(node);
    if (values.length) return any(...values);
    return ts.isPropertyAccessExpression(node) &&
      ["href", "origin"].includes(node.name.text)
      ? of(node.expression)
      : unknown;
  }

  /** The kinds of outside service whose `fetch` a function is, under any name. */
  const fetchOf = (callee) =>
    parts(typeOf(callee))
      .flatMap((part) => part.getSymbol()?.declarations ?? [])
      .filter(({ name }) => name?.getText() === "fetch")
      .map(({ parent }) => parent)
      .filter(
        (type) =>
          /^(?:Typed)?OutsideService$/.test(type.name?.text) && inKit(type),
      )
      .map(({ name }) => name.text);
  /** The IDs of the services that such a function calls, or undefined when the code does not show them. */
  function calledServices(input) {
    const node = bare(ts, input);
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    )
      return servicesOf(node.expression);
    const from = ts.isIdentifier(node) ? valueOf(node) : undefined;
    if (from && ts.isVariableDeclaration(from))
      return from.initializer && calledServices(from.initializer);
    if (!from || !ts.isBindingElement(from)) return;
    const { parent } = from.parent;
    return ts.isBindingElement(parent)
      ? holdsServices(typeOf(parent.parent))
        ? [nameOf(parent)]
        : undefined
      : parent.initializer && servicesOf(parent.initializer);
  }
  /** Whether a request can have another method than GET or HEAD, as far as its code shows. */
  function sendsData(init) {
    if (!init) return false;
    const node = bare(ts, init);
    // What comes after a spread or a computed name wins over it.
    const named = ({ name }) => name && !ts.isComputedPropertyName(name);
    const isMethod = (property) =>
      named(property) && property.name.text === "method";
    const properties = ts.isObjectLiteralExpression(node)
      ? node.properties
      : undefined;
    const last = properties?.findLastIndex(isMethod);
    if (properties?.slice(last + 1).every(named)) {
      const method = properties[last];
      if (!method) return false;
      const value = method.initializer ?? valueOf(method.name);
      return !(
        value && literals(value)?.every((name) => /^(?:GET|HEAD)$/i.test(name))
      );
    }
    const type = typeOf(node);
    return Boolean(type.getProperty("method") || type.flags & ts.TypeFlags.Any);
  }
  /** The text in the code that makes this value an address, or undefined. */
  const addressIn = (value) =>
    starts(value).find(({ text }) => absolute.test(text))?.from ??
    (parts(typeOf(value)).some(
      (type) => type.isStringLiteral() && absolute.test(type.value),
    )
      ? value
      : undefined);
  /** Whether this is `require`, also one from `createRequire`, under any name. */
  const isRequire = (node) =>
    (ts.isIdentifier(node) && node.text === "require") ||
    parts(typeOf(node)).some((type) => {
      const symbol = type.getSymbol();
      return (
        symbol?.name === "Require" &&
        symbol.declarations?.some(
          (item) => packageOf(item.getSourceFile().fileName) === "@types/node",
        )
      );
    });
  function call(node) {
    const [address, init] = node.arguments;
    if (
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      isRequire(bare(ts, node.expression))
    ) {
      const module = textOf(address) ?? "./";
      const name = outsidePackage(module);
      return reachesOut(module)
        ? outsideUse(module, module)
        : name && { kind: "package", name };
    }
    if (!address) return;
    const callee = bare(ts, node.expression);
    if (isKitType(typeOf(callee), "Deliver")) {
      const message = init && typeOf(init);
      // A type such as DeliveryMessage has each option, so it does not tell.
      const lacks = (option) =>
        Boolean(message) &&
        !(message.flags & ts.TypeFlags.Any) &&
        !message.getProperty(option);
      return {
        kind: "message",
        services: literals(address),
        unread: lacks("readAnswer"),
        again: !lacks("attempt"),
      };
    }
    const types = fetchOf(callee);
    if (!types.length) return;
    const written = addressIn(address);
    if (written)
      return {
        kind: "address",
        node: written,
        typed: types.includes("TypedOutsideService"),
      };
    const body = init && typeOf(init).getProperty("body");
    return {
      kind: "request",
      services: calledServices(callee),
      body:
        Boolean(body?.declarations?.some(own)) &&
        !(
          checker.getTypeOfSymbolAtLocation(body, init).flags &
          (ts.TypeFlags.Undefined | ts.TypeFlags.Null)
        ),
      sends: sendsData(init),
      escape: "raw-send",
    };
  }

  return function read(node) {
    if (ts.isIdentifier(node))
      return isName(node) ? undefined : (identifier(node) ?? whole(node));
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const target = bare(ts, node.expression);
      const dotted = ts.isPropertyAccessExpression(node);
      if (holdsServices(typeOf(target)))
        return {
          kind: "use",
          services: dotted
            ? [node.name.text]
            : (literals(node.argumentExpression) ?? allOf(typeOf(target))),
        };
      const name = dotted ? node.name.text : textOf(node.argumentExpression);
      if (
        name &&
        ts.isPropertyAccessExpression(target) &&
        target.name.text === "outside"
      )
        return { kind: "hidden", hidden: name };
      return (
        member(
          node,
          target,
          name,
          dotted ? checker.getSymbolAtLocation(node.name) : undefined,
        ) ?? whole(node)
      );
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const type = typeOf(node.parent);
      const name = node.dotDotDotToken ? undefined : nameOf(node);
      if (holdsServices(type))
        return { kind: "use", services: name ? [name] : allOf(type) };
      return member(node, node.parent, name);
    }
    if (ts.isCallExpression(node)) return call(node);
    // A message for ctx.deliver, wherever the code makes it.
    if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      ["to", "readBack"].includes(nameOf(node))
    ) {
      const message = checker.getContextualType(node.parent);
      const written =
        message &&
        isKitType(message, "DeliveryMessage") &&
        addressIn(node.initializer ?? node.name);
      if (written) return { kind: "address", node: written };
    }
  };
}

/**
 * The finding for a call of a service that the add-on reads, when its declaration has no example of an answer. Without
 * one, the tests and the checks see only what the add-on does with an answer that it cannot read.
 */
export function readFinding(item, { kind, services, at }, outside = {}) {
  if (kind !== "request") return;
  const silent = services?.find(
    (id) =>
      outside[id]?.reads?.length &&
      !Object.keys(outside[id].answers ?? {}).length,
  );
  return (
    silent && {
      code: "E_OUTSIDE_ANSWERS",
      item,
      at,
      message: `${item} calls outside.${silent} at ${at}, and the spec has no example of what comes back. The tests, the local host and npm run ready then answer {"ok":true}, so nobody sees what the add-on does with a real answer. Write one for each path in \`outside.${silent}.answers\`, as text or JSON: { "": <the answer to every path> }.`,
    }
  );
}

/**
 * The finding for one thing that `read` saw in the code of a handler. `outside` is the block of the spec. With a
 * `reason`, a comment in the code accepts the finding.
 */
export function outsideFinding(
  item,
  { kind, how, name, typed, services, unread, body, sends, files, at, reason },
  outside = {},
) {
  /** The finding for data that goes to a service whose declaration does not say so. */
  const unsaid = (data) => {
    const silent = services?.find((id) => !outside[id]?.sends?.length);
    return (
      silent && {
        code: "E_OUTSIDE_SENDS",
        item,
        at,
        message: `${item} sends ${data} to outside.${silent} at ${at}, and the spec does not say that the add-on sends anything there. Say in \`outside.${silent}.sends\` what it is, for the person who approves the add-on.`,
      }
    );
  };
  switch (kind) {
    case "call":
      return {
        code: "E_OUTSIDE_UNDECLARED",
        item,
        at,
        message: `${item} calls a host by itself with ${how} at ${at}, so nobody who approves the add-on sees where data goes. Declare the service in \`outside\` in addon.spec.json: whose address it is, what the add-on sends or reads, and its operator variables. Then call it with ctx.outside.<id>.fetch(…), or send it a message from a job with ctx.deliver("<id>", …). Both also work with a plain http address of the same computer, such as http://127.0.0.1:4000, when the operator gives it in address.variable. ${withoutValue} Clockify itself is on ctx.clockify.`,
      };
    case "program": {
      const message = `${item} starts another program with ${how} at ${at}. It can send data to any host, such as curl does, and nobody who approves the add-on sees where.`;
      const about = { code: "E_OUTSIDE_UNDECLARED", item, at };
      return reason
        ? { ...about, reason, message: `${message} Reason given: ${reason}` }
        : {
            ...about,
            message: `${message} Declare the service in \`outside\` in addon.spec.json and call it with ctx.outside.<id>.fetch(…). If the program sends nothing, write // raw-program: <reason> above the call.${reason === "" ? " The raw-program comment above the call gives no reason. Write one after the colon." : ""}`,
          };
    }
    case "message": {
      const undeclared = services?.find((id) => !Object.hasOwn(outside, id));
      if (services && undeclared === undefined) {
        const slack =
          unread &&
          services.find((id) => slackWebApi.test(outside[id].address?.url));
        return (
          unsaid("a message") ||
          (slack
            ? {
                code: "E_ANSWER_UNREAD",
                item,
                at,
                message: `${item} sends a message to outside.${slack} at ${at} without readAnswer. The Slack Web API answers 200 for a failure too and names it in the body, so the message counts as delivered when nobody gets it. Give the message readAnswer, which says what the body means. The recipe slack-message.md shows it for Slack.`,
              }
            : undefined)
        );
      }
      return {
        code: "E_OUTSIDE_UNDECLARED",
        item,
        at,
        message: `${item} sends a message with ctx.deliver at ${at}, and ${
          services
            ? `the spec does not declare the service ${undeclared}, so nobody who approves the add-on sees where data goes. Add "${undeclared}" to \`outside\` in addon.spec.json: whose address it is, what the add-on sends there, and its operator variables. Then run npm run regenerate.`
            : "the check cannot see to which service. Write the ID of the service in the call."
        }`,
      };
    }
    case "address":
      return {
        code: "E_OUTSIDE_ADDRESS",
        item,
        at,
        message: `${item} writes the address of an outside service in the code at ${at}. ${
          typed === undefined
            ? "The address belongs in `outside` in addon.spec.json, as address.url. Then pass only the path that continues it. When a person types the address, pass the stored one."
            : typed
              ? "Its spec entry says that a person types the address. Pass the stored address, or declare this one as address.url in `outside`."
              : "Its address is in `outside` in addon.spec.json. Pass only the path that continues it."
        }`,
      };
    case "request": {
      const silent = body && unsaid("a body");
      if (silent || !sends || attended.test(item)) return silent || undefined;
      const message = `${item} sends data with ctx.outside at ${at}, where nobody waits for the answer.`;
      const about = { code: "E_RAW_SEND", item, at };
      return reason
        ? { ...about, reason, message: `${message} Reason given: ${reason}` }
        : {
            ...about,
            message: `${message} When the service answers 429, or its answer is lost, the data is lost or sent twice. Send it with ctx.deliver("<id>", …) from a job. A call that only reads must show its method GET. If the handler needs the answer of the service, and a repeat does no harm, write // raw-send: <reason> above the call. If the add-on must take it back later, store a record before the call, and delete it only when the service confirms that it is gone: after a lost answer the service may have it. The page outside-service.md of the skill shows how.${reason === "" ? " The raw-send comment above the call gives no reason. Write one after the colon." : ""}`,
          };
    }
    case "variable":
      return {
        code: "E_VARIABLE_UNDECLARED",
        item,
        at,
        message: `${item} reads ${name ? `the variable ${name}` : "a variable"} from the environment at ${at}. ${
          Object.hasOwn(insteadOf, name ?? "")
            ? `The runtime reads this variable itself. ${insteadOf[name]}`
            : files
              ? `This file also uses node:fs. Keep the data of the add-on with ctx.storage.put, or with ctx.db in a table of \`migrations\`: both lie in the add-on's own database and need no variable. When the variable is for something else, declare it in \`variables\` in addon.spec.json and read ctx.variables.${name ?? "NAME"}.`
              : `The deploy command, the generated documents and the start-up check do not know it. Declare it in \`variables\` in addon.spec.json and read ctx.variables.${name ?? "NAME"}. When it belongs to an outside service, declare it in \`outside.<id>.variables\` and read ctx.outside.<id>.variables.${name ?? "NAME"}. A value that one workspace chooses belongs in \`settings\`, and a secret that a person types in ctx.secrets. ${withoutValue}`
        }`,
      };
  }
}
