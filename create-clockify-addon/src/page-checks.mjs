/**
 * What the code of the pages must do for a person: draw a way to call each action, say how many rows there are when a
 * table or list holds only some of them, and send only what the action takes. scopes.mjs gives the TypeScript program
 * of the project.
 */
import { wraps } from "./syntax.mjs";

const generated = /\/src\/generated\//;
const blocks = { table: "rows", list: "items" };
/** A text with more possible values than this counts as unknown. */
const maxTexts = 100;
/** Stands for a part of a text that the code does not show. */
const unknown = "\0";
/** A query that gives only its first rows. LIMIT 1 reads one record. */
const limited = /\bSELECT\b[^]*\bLIMIT\s+(?!1\b)[?\d\0$:@]/i;

/** The expression inside parentheses, casts and `await`. */
function bare(ts, node) {
  while (node && (wraps(ts, node) || ts.isAwaitExpression(node)))
    node = node.expression;
  return node;
}

const quoted = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Whether a text calls a route. The path is the whole text, or a script or markup in the text quotes it: a path in
 * a sentence calls nothing. An unknown part of the text can stand for any part of one segment.
 */
function calls(text, path) {
  const route = path.split("/");
  for (const [, named] of text.matchAll(/(?<=^|["'`=\0])(\/[^?#\s"'`<>]*)/g)) {
    const segments = named.split("/");
    if (
      segments.length === route.length &&
      segments.every((segment, index) =>
        route[index].startsWith(":")
          ? segment
          : new RegExp(
              `^${segment.split(unknown).map(quoted).join(".*")}$`,
            ).test(route[index]),
      )
    )
      return true;
  }
  return false;
}

/**
 * Findings about the pages of a project.
 * `E_ACTION_UNREACHABLE`: an action without a generated button whose path no code names, so nobody can call it.
 * `E_ROWS_CUT`: a table or list without `total` whose rows come from `.slice(0, …)`, a query with a LIMIT or the
 * first page of `ctx.storage.list`.
 * `E_FIELD_EMPTY`: a field of a form that a person may leave empty, for an action whose `body` refuses an empty one.
 */
export function pageFindings({
  ts,
  program,
  checker,
  own,
  where,
  slots,
  stubs,
}) {
  const files = program
    .getSourceFiles()
    .filter(
      (file) =>
        own(file) && !generated.test(file.fileName.replaceAll("\\", "/")),
    );
  /** The calls of each function of the project. */
  const callers = new Map();
  const collect = (node) => {
    if (ts.isCallExpression(node)) {
      const called = checker.getResolvedSignature(node)?.declaration;
      if (called && own(called))
        callers.set(called, [...(callers.get(called) ?? []), node]);
    }
    ts.forEachChild(node, collect);
  };
  for (const file of files) collect(file);

  const declarationOf = (node) => {
    let symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const found = symbol?.valueDeclaration;
    return found && own(found) ? found : undefined;
  };
  const isArray = (node) => {
    const type = checker.getTypeAtLocation(node);
    return checker.isArrayType(type) || checker.isTupleType(type);
  };
  const loop = (node) =>
    ts.findAncestor(node, (item) =>
      ts.isFunctionLike(item)
        ? "quit"
        : ts.isWhileStatement(item) ||
          ts.isDoStatement(item) ||
          ts.isForStatement(item),
    );
  /** The expressions that a function of the project returns. */
  function returned(declaration) {
    const body = declaration.body;
    if (!body) return [];
    if (!ts.isBlock(body)) return [body];
    const found = [];
    const visit = (node) => {
      if (ts.isReturnStatement(node) && node.expression)
        found.push(node.expression);
      if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return found;
  }

  /** The texts that an expression can have, with `unknown` for each part that the code does not show. */
  function textsOf(node, seen = new Set()) {
    node = bare(ts, node);
    if (!node || seen.has(node)) return [unknown];
    seen = new Set(seen).add(node);
    const join = (parts) =>
      parts.reduce(
        (all, next) =>
          all.length * next.length > maxTexts
            ? [unknown]
            : all.flatMap((start) => next.map((end) => start + end)),
        [""],
      );
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node))
      return join([
        [node.head.text],
        ...node.templateSpans.flatMap(({ expression, literal }) => [
          textsOf(expression, seen),
          [literal.text],
        ]),
      ]);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    )
      return join([textsOf(node.left, seen), textsOf(node.right, seen)]);
    if (ts.isConditionalExpression(node))
      return [node.whenTrue, node.whenFalse].flatMap((item) =>
        textsOf(item, seen),
      );
    const type = checker.getTypeAtLocation(node);
    const literals = type.isUnion() ? type.types : [type];
    if (literals.every((item) => item.isStringLiteral()))
      return literals.map(({ value }) => value);
    const declaration = ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration))
      return textsOf(declaration.initializer, seen);
    // `["a", "b"].map((id) => …)`: the parameter has each value of the list.
    if (
      declaration &&
      ts.isParameter(declaration) &&
      declaration.parent.parameters[0] === declaration
    ) {
      const call = declaration.parent.parent;
      const list =
        ts.isCallExpression(call) &&
        call.arguments[0] === declaration.parent &&
        ts.isPropertyAccessExpression(call.expression) &&
        ["map", "flatMap", "forEach"].includes(call.expression.name.text) &&
        listOf(call.expression.expression);
      if (list) return list.flatMap((item) => textsOf(item, seen));
    }
    return [unknown];
  }
  function listOf(node) {
    node = bare(ts, node);
    const declaration = node && ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration))
      return listOf(declaration.initializer);
    return node &&
      ts.isArrayLiteralExpression(node) &&
      !node.elements.some(ts.isSpreadElement)
      ? node.elements
      : undefined;
  }
  /** What a parameter gets: from the call that led here, or from each call of its function. */
  const given = (parameter, from) => {
    const { parent } = parameter;
    const index = parent.parameters.indexOf(parameter);
    const leading = from.get(parent);
    return (leading ? [leading] : (callers.get(parent) ?? [])).map(
      (call) => call.arguments[index],
    );
  };
  /** Whether a call sends a query with a LIMIT: `db.run(sql("SELECT … LIMIT ?"))`. */
  function sendsLimit(node, from, seen = new Set()) {
    node = bare(ts, node);
    if (!node || seen.has(node)) return false;
    seen.add(node);
    const any = (items) => items.some((item) => sendsLimit(item, from, seen));
    const declaration = ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration))
      return any([declaration.initializer]);
    if (declaration && ts.isParameter(declaration))
      return any(given(declaration, from));
    if (ts.isConditionalExpression(node))
      return any([node.whenTrue, node.whenFalse]);
    if (ts.isCallExpression(node)) {
      const called = checker.getResolvedSignature(node)?.declaration;
      return any(
        called && own(called) ? returned(called) : node.arguments.slice(0, 1),
      );
    }
    return textsOf(node).some((text) => limited.test(text));
  }
  /** Whether `ctx.storage.list` gives only its first page here: no code near the call reads `next`. */
  function firstPage(node, declaration) {
    if (
      declaration.name?.getText() !== "list" ||
      declaration.parent.name?.text !== "WorkspaceData"
    )
      return false;
    const scope =
      ts.findAncestor(node, ts.isFunctionLike) ?? node.getSourceFile();
    let read = false;
    const visit = (item) => {
      const name =
        (ts.isPropertyAccessExpression(item) && item.name) ||
        (ts.isBindingElement(item) && (item.propertyName ?? item.name));
      if (name && name.getText() === "next") read = true;
      ts.forEachChild(item, visit);
    };
    visit(scope);
    return !read;
  }

  /**
   * Where the value at `path` in an expression loses rows, such as `["rows"]` in the options of a table. It follows
   * variables, parameters, members, spreads, choices, returned values, `Promise.all` and methods such as `map`.
   */
  function cutAt(node, path, from = new Map(), seen = new Set()) {
    node = bare(ts, node);
    if (!node) return;
    const key = `${node.getSourceFile().fileName}:${node.pos}:${node.end}:${path.join(".")}:${[...from.values()].map(({ pos }) => pos)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const first = (items, at = path, leading = from) => {
      for (const item of items) {
        const cut = cutAt(item, at, leading, seen);
        if (cut) return cut;
      }
    };
    const [head, ...rest] = path;
    if (ts.isIdentifier(node)) {
      let declaration = declarationOf(node);
      while (declaration && ts.isBindingElement(declaration)) {
        const pattern = declaration.parent;
        if (declaration.dotDotDotToken) return;
        path = [
          ts.isArrayBindingPattern(pattern)
            ? String(pattern.elements.indexOf(declaration))
            : (declaration.propertyName ?? declaration.name).getText(),
          ...path,
        ];
        declaration = pattern.parent;
      }
      if (!declaration) return;
      if (ts.isVariableDeclaration(declaration))
        return first([declaration.initializer], path);
      if (ts.isParameter(declaration))
        return first(given(declaration, from), path);
      return;
    }
    if (ts.isPropertyAccessExpression(node))
      return first([node.expression], [node.name.text, ...path]);
    if (
      ts.isElementAccessExpression(node) &&
      ts.isLiteralExpression(node.argumentExpression)
    )
      return first([node.expression], [node.argumentExpression.text, ...path]);
    if (ts.isConditionalExpression(node))
      return first([node.whenTrue, node.whenFalse]);
    if (ts.isBinaryExpression(node)) return first([node.left, node.right]);
    if (ts.isObjectLiteralExpression(node)) {
      if (head === undefined) return;
      for (const item of node.properties.toReversed()) {
        if (ts.isSpreadAssignment(item)) {
          const cut = first([item.expression]);
          if (cut) return cut;
        } else if (item.name?.getText() === head)
          return first(
            [
              ts.isShorthandPropertyAssignment(item)
                ? item.name
                : item.initializer,
            ],
            rest,
          );
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node))
      return head === undefined
        ? first(
            node.elements
              .filter(ts.isSpreadElement)
              .map((item) => item.expression),
          )
        : first([node.elements[head]], rest);
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      const owner = callee.expression.getText();
      if (
        ["Promise.all", "Array.from"].includes(`${owner}.${callee.name.text}`)
      )
        return first(node.arguments.slice(0, 1));
      if (isArray(callee.expression)) {
        if (head !== undefined) return;
        const [start, end] = node.arguments;
        if (callee.name.text === "slice" && end && start?.getText() === "0")
          return node;
        return first([callee.expression]);
      }
    }
    const called = checker.getResolvedSignature(node)?.declaration;
    if (!called) return;
    if (own(called))
      return first(returned(called), path, new Map(from).set(called, node));
    // A loop reads a long list in parts, and an index gives one row.
    if (loop(node) || /^\d+$/.test(head)) return;
    if (head === "items" ? firstPage(node, called) : sendsLimit(node, from))
      return node;
  }

  /**
   * Whether the code sets an option of a form field, such as `required`, in `text({ … })`, `{ ...text({ … }), … }` or
   * a constant with one of these. Undefined when the code does not show it here.
   */
  function sets(node, option) {
    node = bare(ts, node);
    const declaration = node && ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration))
      return sets(declaration.initializer, option);
    if (node && ts.isCallExpression(node)) {
      const called = checker.getResolvedSignature(node)?.declaration;
      return called && !own(called)
        ? sets(node.arguments[0], option)
        : undefined;
    }
    if (!node || !ts.isObjectLiteralExpression(node)) return;
    for (const item of node.properties.toReversed()) {
      const inner = ts.isSpreadAssignment(item)
        ? sets(item.expression, option)
        : item.name?.getText() !== option
          ? false
          : item.initializer?.kind === ts.SyntaxKind.FalseKeyword
            ? false
            : item.initializer?.kind === ts.SyntaxKind.TrueKeyword || undefined;
      if (inner !== false) return inner;
    }
    return false;
  }
  /** The fields of a form that a person may leave empty and that its action does not take without a value. */
  function emptyFields(form) {
    const options = bare(ts, form.arguments[0]);
    if (!ts.isObjectLiteralExpression(options)) return [];
    const option = (name) =>
      options.properties.find((item) => item.name?.getText() === name);
    const paths = textsOf(option("action")?.initializer);
    const takers = slots.filter(
      ({ route, descriptor }) =>
        descriptor?.body && paths.some((text) => calls(text, route.path)),
    );
    const { initializer, name } = option("fields") ?? {};
    return (listOf(initializer ?? name) ?? []).flatMap((field) => {
      const literal = (key) => {
        const property = checker.getTypeAtLocation(field).getProperty(key);
        const type =
          property && checker.getTypeOfSymbolAtLocation(property, field);
        return type?.isStringLiteral() ? type.value : undefined;
      };
      // A box that is not checked sends false. The two others have a value, or a rule of their own for an empty text.
      if (["CHECKBOX", "HIDDEN", "SECRET"].includes(literal("type"))) return [];
      if (["required", "readOnly"].some((key) => sets(field, key) !== false))
        return [];
      const id = literal("id");
      return takers
        .filter(({ descriptor }) => /[^?]$/.test(descriptor.body[id] ?? ""))
        .map((slot) => ({ id, slot, at: where(field) }));
    });
  }

  const texts = [];
  const cuts = [];
  const empty = [];
  const visit = (node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      ts.isBinaryExpression(node)
    )
      texts.push(...textsOf(node));
    if (ts.isCallExpression(node) && node.arguments.length) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      const block = declaration?.name?.getText();
      if (
        (block === "form" || Object.hasOwn(blocks, block)) &&
        !own(declaration) &&
        /\/ui\/blocks\.[^/]+$/.test(declaration.getSourceFile().fileName)
      ) {
        const [options] = node.arguments;
        if (block === "form") empty.push(...emptyFields(node));
        else if (!checker.getTypeAtLocation(options).getProperty("total")) {
          const cut = cutAt(options, [blocks[block]]);
          if (cut) cuts.push({ block, at: where(node), cut: where(cut) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(file);

  const findings = [];
  for (const { id, route, descriptor } of slots.filter(
    (slot) => slot.unoffered,
  )) {
    if (texts.some((text) => calls(text, route.path))) continue;
    const query = Object.keys(descriptor.query ?? {}).filter(
      (name) => !descriptor.query[name].endsWith("?"),
    );
    const button =
      !route.path.includes("/:") && !query.length && /^actions\./.test(id);
    findings.push({
      code: "E_ACTION_UNREACHABLE",
      item: id,
      ...(stubs && { stub: true }),
      message:
        `${id} has no button, and no code names its path ${route.path}, so nobody can call it. ` +
        (query.length
          ? `A form sends its fields in the body, so declare ${query.join(", ")} under body and not under query, then draw`
          : "Draw") +
        ` a form with action: "${route.path}" on a page. ` +
        (button
          ? "An action that needs no fields gets a button when you move it under the actions of a component. "
          : "") +
        "When only a caller outside the pages uses the action, name that caller in calledBy of the action in addon.spec.json.",
    });
  }
  for (const { id, slot, at } of empty) {
    const type = slot.descriptor.body[id];
    findings.push({
      code: "E_FIELD_EMPTY",
      item: slot.id,
      at,
      message: `A person may leave the field ${id} empty (${at}), but the body of ${slot.id} has "${id}": "${type}", which refuses an empty field with HTTP 400. Write "${id}": "${type}?" in addon.spec.json: ctx.body.${id} is then undefined for an empty field. When the action needs a value, give the field required: true.`,
    });
  }
  for (const { block, at, cut } of cuts)
    findings.push({
      code: "E_ROWS_CUT",
      item: at,
      at,
      message: `The ${block} at ${at} gets only some of the rows (${cut}) and does not say so. Read all rows and give them all, give total, the number of all rows, or show the list in parts with rowPart from "@apet97/clockify-addon-sdk/ui/blocks".`,
    });
  return findings;
}
