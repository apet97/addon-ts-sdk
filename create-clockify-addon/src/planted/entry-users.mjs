/**
 * The code that can use what one read of entries gives. A test shows what one user of a read does with an entry. That says
 * nothing about another user, or about a branch that no test runs.
 */
import { relative } from "node:path";

const mutators = new Set(["add", "append", "push", "set", "splice", "unshift"]);

/** A finder for a program. `usersOf(nodes)` takes the places of the read, and gives its uses and the pieces of code. */
export function entryUsers({ ts, program, directory }) {
  const checker = program.getTypeChecker();
  const fileOf = (node) =>
    relative(directory, node.getSourceFile().fileName).replaceAll("\\", "/");
  const isOwn = (node) => /^src\/(?!generated\/)/.test(fileOf(node));
  const textOf = (node) => node.getText().replace(/\s+/g, " ");
  const described = (node) => {
    const at = node.getStart();
    const { line } = node.getSourceFile().getLineAndCharacterOfPosition(at);
    const code = textOf(node);
    return {
      place: `${fileOf(node)}:${line + 1}`,
      code: code.length > 60 ? `${code.slice(0, 60)}…` : code,
    };
  };
  const target = (symbol) => {
    if (!symbol) return;
    const last =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    return checker.getExportSymbolOfSymbol(last);
  };
  const symbolAt = (name) =>
    target(
      ts.isShorthandPropertyAssignment(name.parent)
        ? checker.getShorthandAssignmentValueSymbol(name.parent)
        : checker.getSymbolAtLocation(name),
    );

  let index;
  /** Each use of a symbol as a value in the add-on's own code. */
  const usesOf = (symbol) => {
    if (!index) {
      index = new Map();
      const visit = (node) => {
        if (
          ts.isImportDeclaration(node) ||
          ts.isExportDeclaration(node) ||
          ts.isTypeNode(node)
        )
          return;
        if (
          ts.isIdentifier(node) &&
          node.parent.name !== node &&
          !ts.isExportAssignment(node.parent)
        )
          add(node);
        else if (
          ts.isIdentifier(node) &&
          node.parent.name === node &&
          (ts.isPropertyAccessExpression(node.parent) ||
            ts.isShorthandPropertyAssignment(node.parent))
        )
          add(node);
        ts.forEachChild(node, visit);
      };
      const add = (node) => {
        const found = symbolAt(node);
        if (found) index.set(found, [...(index.get(found) ?? []), node]);
      };
      for (const file of program.getSourceFiles())
        if (isOwn(file)) ts.forEachChild(file, visit);
    }
    return index.get(symbol) ?? [];
  };

  const isLoop = (node) => ts.isIterationStatement(node, false);
  const namesIn = (name) =>
    ts.isIdentifier(name)
      ? [name]
      : name.elements.flatMap((part) => (part.name ? namesIn(part.name) : []));
  const functionValue = (node) => {
    let value = node;
    while (
      value &&
      (ts.isParenthesizedExpression(value) ||
        ts.isAsExpression(value) ||
        ts.isSatisfiesExpression(value))
    )
      value = value.expression;
    return value && ts.isFunctionLike(value) ? value : undefined;
  };

  /**
   * From a use outwards: the code after it in each function around it, up to a function or a constant with a name. The
   * uses of that name come next.
   */
  const outwards = (use, regions) => {
    let from = use.getStart();
    for (let node = use; node.parent; node = node.parent) {
      const { parent } = node;
      if (isLoop(parent)) from = parent.getStart();
      if (ts.isFunctionLike(parent)) {
        regions.push({ node: parent, from, chain: true });
        from = parent.getStart();
        if (ts.isFunctionDeclaration(parent))
          return parent.name ? [symbolAt(parent.name)] : [parent.symbol];
      }
      if (ts.isClassDeclaration(parent) && parent.name)
        return [symbolAt(parent.name)];
      if (ts.isExportAssignment(parent)) return [parent.symbol];
      if (
        ts.isVariableDeclaration(parent) &&
        (functionValue(parent.initializer) ||
          ts.isSourceFile(parent.parent.parent.parent))
      )
        return namesIn(parent.name).map(symbolAt);
    }
    return [];
  };

  const mutates = (name) => {
    const { parent } = name;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === name &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    )
      return mutators.has(parent.name.text);
    let left = name;
    while (
      (ts.isPropertyAccessExpression(left.parent) ||
        ts.isElementAccessExpression(left.parent)) &&
      left.parent.expression === left
    )
      left = left.parent;
    const { parent: whole } = left;
    return (
      ts.isBinaryExpression(whole) &&
      whole.left === left &&
      whole.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      whole.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  };

  const inRegion = (node, { from }) => node.getEnd() > from;
  const functionAround = (node) => {
    let around = node.parent;
    while (around && !ts.isFunctionLike(around)) around = around.parent;
    return around;
  };
  const primitive =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null;
  const isPrimitive = (type) =>
    type.isUnion()
      ? type.types.every(isPrimitive)
      : Boolean(type.flags & primitive);

  /** Whether a name can hold a part of what was read. An input of the function that reads, or a fixed value before, cannot. */
  const carries = (name, regions) => {
    const declaration = symbolAt(name)?.valueDeclaration;
    if (
      !declaration ||
      !isOwn(declaration) ||
      !(
        ts.isVariableDeclaration(declaration) ||
        ts.isBindingElement(declaration) ||
        ts.isFunctionDeclaration(declaration) ||
        ts.isParameter(declaration)
      )
    )
      return false;
    const around = functionAround(declaration);
    if (!around) return false;
    const chain = regions.filter((one) => one.chain && one.node === around);
    if (!chain.length) return true;
    let root = declaration;
    while (ts.isBindingElement(root)) root = root.parent.parent;
    if (ts.isParameter(root)) return false;
    return !(
      chain.every(({ from }) => root.getEnd() <= from) &&
      root.parent.flags & ts.NodeFlags.Const &&
      isPrimitive(checker.getTypeAtLocation(name))
    );
  };

  const some = (node, test) =>
    test(node) || Boolean(ts.forEachChild(node, (child) => some(child, test)));

  /** The function or the class that a declaration gives a name to. */
  const declared = (declaration) => {
    if (ts.isFunctionLike(declaration) || ts.isClassLike(declaration))
      return declaration;
    if (ts.isExportAssignment(declaration))
      return functionValue(declaration.expression);
    return functionValue(declaration.initializer);
  };

  /** How a probe enters before this piece of code: as a statement of a list, as a body without braces or as an expression. */
  const pieceKind = (node) => {
    const { parent } = node;
    if (ts.isStatement(node) && !ts.isBlock(node)) {
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node)
      )
        return;
      if (ts.isBlock(parent) || ts.isCaseOrDefaultClause(parent))
        return "statement";
      if (ts.isIfStatement(parent) || ts.isIterationStatement(parent, false))
        return "body";
      return;
    }
    if (
      (ts.isConditionalExpression(parent) && node !== parent.condition) ||
      (ts.isArrowFunction(parent) &&
        node === parent.body &&
        !ts.isBlock(node)) ||
      (ts.isBinaryExpression(parent) &&
        node === parent.right &&
        /^(?:&&|\|\||\?\?)$/.test(parent.operatorToken.getText()))
    )
      return parent.questionToken === node || parent.colonToken === node
        ? undefined
        : "expression";
  };

  return (nodes) => {
    const regions = [];
    const uses = new Set(nodes);
    const shared = nodes.length > 1 ? [...nodes] : [];
    const seen = new Set();
    const queue = [...nodes];
    for (const use of queue)
      for (const symbol of outwards(use, regions)) {
        if (!symbol || seen.has(symbol)) continue;
        seen.add(symbol);
        const next = usesOf(symbol);
        if (next.length > 1) shared.push(...next);
        for (const one of next) uses.add(one);
        queue.push(...next);
      }
    const holds = (node) =>
      some(
        node,
        (part) =>
          uses.has(part) || (ts.isIdentifier(part) && carries(part, regions)),
      );
    /** Whether a function gets the entries: as an argument, from the function around it, or as a callback of something else. */
    const gets = (name, called) => {
      if (functionAround(called)) return true;
      const callee =
        ts.isPropertyAccessExpression(name.parent) && name.parent.name === name
          ? name.parent
          : name;
      const { parent } = callee;
      if (
        !(ts.isCallExpression(parent) || ts.isNewExpression(parent)) ||
        parent.expression !== callee
      )
        return true;
      return (
        (callee !== name && holds(callee.expression)) ||
        Boolean(parent.arguments?.some(holds))
      );
    };
    // The functions that the code after the read hands the entries to, or what was made of them.
    const functions = new Set(regions.map(({ node }) => node));
    for (const region of regions)
      some(region.node, (node) => {
        if (!ts.isIdentifier(node) || !inRegion(node, region)) return false;
        const symbol = symbolAt(node);
        const declaration = symbol?.valueDeclaration;
        if (!declaration || !isOwn(declaration)) return false;
        const called = declared(declaration);
        if (called && !functions.has(called) && gets(node, called)) {
          functions.add(called);
          regions.push({ node: called, from: called.getStart() });
        }
        // A list or a map of the module that keeps a part of the entries for other code.
        if (!functionAround(declaration) && mutates(node))
          shared.push(...usesOf(symbol).filter((one) => one !== node));
        return false;
      });
    const pieces = new Map();
    for (const region of regions)
      some(region.node, (node) => {
        const kind = inRegion(node, region) && pieceKind(node);
        if (kind && holds(node)) {
          const [start, end] = [node.getStart(), node.getEnd()];
          const file = fileOf(node);
          const id = `reach:${file}:${start}`;
          pieces.set(id, { id, file, kind, start, end, ...described(node) });
        }
        return false;
      });
    return { shared: shared.map(described), pieces: [...pieces.values()] };
  };
}

/** The source with a probe before each piece, which notes that it runs. */
export function probePieces(text, pieces, runtime) {
  const inserts = pieces.flatMap(({ id, kind, start, end }) => {
    const probe = `$reach.reach(${JSON.stringify(id)})`;
    const [before, after] =
      kind === "statement"
        ? [`${probe}; `, ""]
        : kind === "body"
          ? [`{ ${probe}; `, " }"]
          : [`(${probe}, (`, "))"];
    return [
      { at: start, text: before, order: [1, -end] },
      { at: end, text: after, order: [0, -start] },
    ];
  });
  inserts.sort(
    (a, b) => a.at - b.at || a.order[0] - b.order[0] || a.order[1] - b.order[1],
  );
  let result = `import * as $reach from ${JSON.stringify(runtime)}; `;
  let from = 0;
  for (const { at, text: insert } of inserts) {
    result += text.slice(from, at) + insert;
    from = at;
  }
  return result + text.slice(from);
}

/** The pieces that no test ran, without those inside another one of them. */
export const unrunPieces = (pieces, ran) => {
  const unrun = pieces.filter(({ id }) => !ran.has(id));
  return unrun.filter(
    (one) =>
      !unrun.some(
        (other) =>
          other !== one &&
          other.file === one.file &&
          other.start <= one.start &&
          other.end >= one.end,
      ),
  );
};
