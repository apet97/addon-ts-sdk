/**
 * What the code of the pages must do for a person: draw a way to call each action, and say how many rows there are
 * when a table or list holds only some of them. scopes.mjs gives the TypeScript program of the project.
 */

const generated = /\/src\/generated\//;
const blocks = { table: "rows", list: "items" };

/** The template or string text of a node, with `\0` for each substitution, or undefined for another node. */
function textOf(ts, node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return [
      node.head.text,
      ...node.templateSpans.map((span) => span.literal.text),
    ].join("\0");
}

/** Whether a text names a route. A substitution, or a segment of text, can fill a path parameter. */
function names(path) {
  const pattern = path
    .split("/")
    .map((part) =>
      part.startsWith(":")
        ? "[^/?#\\s]+"
        : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
  const expression = new RegExp(`(?<![\\w/-])${pattern}(?![\\w/-])`);
  return (text) => expression.test(text);
}

/**
 * Findings about the pages of a project.
 * `E_ACTION_UNREACHABLE`: an action without a generated button whose path no code names, so nobody can call it.
 * `E_ROWS_CUT`: a table or list whose rows come from `.slice(0, …)` or an SQL `LIMIT` without `total`.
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
  const texts = [];
  const cuts = [];
  /** The calls of each function of the project. */
  const calls = new Map();
  const collect = (node) => {
    if (ts.isCallExpression(node)) {
      const called = checker.getResolvedSignature(node)?.declaration;
      if (called && own(called))
        calls.set(called, [...(calls.get(called) ?? []), node]);
    }
    ts.forEachChild(node, collect);
  };
  for (const file of files) collect(file);

  const declarationOf = (node) => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const found = symbol?.valueDeclaration;
    return found && own(found) ? found : undefined;
  };
  const isArray = (node) => {
    const type = checker.getTypeAtLocation(node);
    return checker.isArrayType(type) || checker.isTupleType(type);
  };
  /** The place in a function of the project that limits the rows of its own query, if there is one. */
  function limited(root) {
    let found;
    const visit = (node) => {
      const text = textOf(ts, node);
      if (text !== undefined && /\bLIMIT\s+(?!1\b)[?\d\0$]/i.test(text))
        found ??= node;
      ts.forEachChild(node, visit);
    };
    visit(root);
    return found;
  }
  /**
   * Where an expression loses rows: a `.slice(0, …)` of an array, or a call of a project function whose query has a
   * LIMIT. It follows variables, the arguments of the calls that fill a parameter, the members of an awaited `Promise.all`, and methods such as `map` and `filter`.
   */
  function cutAt(node, seen = new Set()) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return cutAt(node.expression, seen);
    const declaration = ts.isIdentifier(node) ? declarationOf(node) : node;
    if (!declaration) return;
    if (declaration !== node || !ts.isCallExpression(node)) {
      if (ts.isVariableDeclaration(declaration))
        return cutAt(declaration.initializer, seen);
      if (ts.isParameter(declaration)) {
        const index = declaration.parent.parameters.indexOf(declaration);
        for (const call of calls.get(declaration.parent) ?? []) {
          const cut = cutAt(call.arguments[index], seen);
          if (cut) return cut;
        }
        return;
      }
      if (
        ts.isBindingElement(declaration) &&
        ts.isArrayBindingPattern(declaration.parent) &&
        ts.isVariableDeclaration(declaration.parent.parent)
      ) {
        let source = declaration.parent.parent.initializer;
        while (source && ts.isAwaitExpression(source))
          source = source.expression;
        const list =
          source && ts.isCallExpression(source) && source.arguments[0];
        if (list && ts.isArrayLiteralExpression(list))
          return cutAt(
            list.elements[declaration.parent.elements.indexOf(declaration)],
            seen,
          );
      }
      return;
    }
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee) && isArray(callee.expression)) {
      const [start, end] = node.arguments;
      if (callee.name.text === "slice" && end && start?.getText() === "0")
        return node;
      return cutAt(callee.expression, seen);
    }
    const called = checker.getResolvedSignature(node)?.declaration;
    if (called && own(called) && limited(called)) return node;
  }

  const visit = (node) => {
    const text = textOf(ts, node);
    if (text !== undefined) texts.push(text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const block = node.expression.text;
      const options = node.arguments[0];
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (
        Object.hasOwn(blocks, block) &&
        declaration &&
        !own(declaration) &&
        options &&
        ts.isObjectLiteralExpression(options)
      ) {
        const property = (name) =>
          options.properties.find((item) => item.name?.getText() === name);
        const rows = property(blocks[block]);
        const value =
          rows &&
          (ts.isShorthandPropertyAssignment(rows)
            ? checker.getShorthandAssignmentValueSymbol(rows)?.valueDeclaration
            : rows.initializer);
        const cut = cutAt(value);
        if (cut && !property("total"))
          cuts.push({ block, at: where(node), cut: where(cut) });
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(file);

  const findings = [];
  for (const { id, route } of slots.filter((slot) => slot.unoffered)) {
    if (texts.some(names(route.path))) continue;
    const button = !route.path.includes("/:") && /^actions\./.test(id);
    findings.push({
      code: "E_ACTION_UNREACHABLE",
      item: id,
      ...(stubs && { stub: true }),
      message:
        `${id} has no button, and no code names its path ${route.path}, so nobody can call it. ` +
        `Draw a form with action: "${route.path}" on a page` +
        (button
          ? `. An action that needs no fields gets a button when you move it under the actions of a component.`
          : "."),
    });
  }
  for (const { block, at, cut } of cuts)
    findings.push({
      code: "E_ROWS_CUT",
      item: at,
      at,
      message: `The ${block} at ${at} gets only some of the rows (${cut}) and does not say so. Give total, the number of all rows, or show the list in parts with rowPart from "@apet97/clockify-addon-sdk/ui/blocks".`,
    });
  return findings;
}
