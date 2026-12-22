/**
 * The Clockify resources that one walk of the code passes to the project's own functions, as in
 * `budgetsOf(project, ctx.clockify.tasks)`. The scope check reads `tasks.list(…)` inside the function as a call of
 * each resource that a call passes for the parameter. `bare` strips parentheses and casts from an expression.
 */
export function resourceFlow(ts, checker, own, bare) {
  /** What calls pass for each parameter: the names of resources, and whether one passes the whole client. */
  const passed = new Map();
  /** The arguments that the walk binds to a parameter. */
  const bound = new Set();
  /** The call and the parameter of each argument whose type is `any` and whose resource the code does not name. */
  const untyped = new Map();

  /** What a name or `object.name` stands for, through imports. */
  function symbolOf(node) {
    const name = ts.isPropertyAccessExpression(node) ? node.name : node;
    const symbol = ts.isIdentifier(name)
      ? checker.getSymbolAtLocation(name)
      : undefined;
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  }
  /** The object literal that an expression stands for. */
  function literal(expression) {
    const node = bare(expression);
    if (ts.isObjectLiteralExpression(node)) return node;
    const initializer = symbolOf(node)?.valueDeclaration?.initializer;
    return initializer && literal(initializer);
  }
  /** The function of the project that an expression stands for, also when a type or an overload describes it. */
  function implementation(expression, seen = new Set()) {
    const node = expression && bare(expression);
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (ts.isFunctionLike(node))
      return node.body && own(node) ? node : undefined;
    if (ts.isClassLike(node))
      return node.members.find(
        (item) => ts.isConstructorDeclaration(item) && item.body,
      );
    const object =
      ts.isPropertyAccessExpression(node) && literal(node.expression);
    const property =
      object && checker.getTypeAtLocation(object).getProperty(node.name.text);
    for (const declaration of [symbolOf(node), property].flatMap(
      (found) => found?.declarations ?? [],
    )) {
      const value = ts.isShorthandPropertyAssignment(declaration)
        ? checker.getShorthandAssignmentValueSymbol(declaration)
            ?.valueDeclaration
        : declaration;
      // The caller chooses the function of a parameter.
      if (!value || ts.isParameter(value)) continue;
      const found = implementation(
        ts.isFunctionLike(value) || ts.isClassLike(value)
          ? value
          : value.initializer,
        seen,
      );
      if (found) return found;
    }
  }

  return {
    /** The names of the resources that calls pass for a parameter. */
    names: (parameter) => [...(passed.get(parameter)?.names ?? [])],
    /** Whether a call passes a resource for a parameter. The check reports one without a name at the call. */
    isBound: (parameter) => passed.has(parameter),
    /** Whether a call passes the whole client for a parameter. */
    isClient: (parameter) => passed.get(parameter)?.client ?? false,
    /**
     * Record what a call passes. Returns the parameters that got something new, and whether an argument is a
     * resource that the code does not name.
     */
    pass(call, resourcesOf, isWorkspace) {
      const declared = checker.getResolvedSignature(call)?.declaration;
      const target =
        declared?.body && own(declared)
          ? declared
          : implementation(call.expression);
      const parameters = (target?.parameters ?? []).filter(
        ({ name }) => name.getText() !== "this",
      );
      const gained = [];
      let unnamed = false;
      for (const [index, argument] of (call.arguments ?? []).entries()) {
        // The arguments after a spread have no known position.
        if (ts.isSpreadElement(argument)) break;
        const parameter = parameters[index];
        if (!parameter || parameter.dotDotDotToken) break;
        bound.add(argument);
        const held = resourcesOf(argument);
        const client = isWorkspace(argument);
        unnamed ||= held.unnamed;
        if (
          held.named.length ||
          !(checker.getTypeAtLocation(argument).flags & ts.TypeFlags.Any)
        )
          untyped.delete(argument);
        else untyped.set(argument, { call, parameter });
        if (!held.named.length && !held.unnamed && !client) continue;
        const before = passed.get(parameter);
        const names = new Set([
          ...(before?.names ?? []),
          ...held.named.map(({ name }) => name),
        ]);
        if (
          before &&
          names.size === before.names.size &&
          (before.client || !client)
        )
          continue;
        passed.set(parameter, {
          names,
          client: client || (before?.client ?? false),
        });
        gained.push(parameter);
      }
      return { gained, unnamed };
    },
    /** The calls that pass a value of type `any` where another call passes a resource. */
    untypedCalls: () =>
      [...untyped.values()]
        .filter(({ parameter }) => passed.get(parameter)?.names.size)
        .map(({ call }) => call),
    /** Whether an expression goes to a place where the walk does not follow its value, such as an object or a list. */
    leaves(node) {
      let child = node;
      let { parent } = child;
      while (
        bare(parent) !== parent ||
        (ts.isConditionalExpression(parent) && child !== parent.condition) ||
        (ts.isBinaryExpression(parent) && isChoice(ts, parent))
      ) {
        child = parent;
        ({ parent } = child);
      }
      if (ts.isCallExpression(parent) || ts.isNewExpression(parent))
        return child !== parent.expression && !bound.has(child);
      if (ts.isBinaryExpression(parent))
        return (
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          child === parent.right
        );
      if (ts.isVariableDeclaration(parent))
        return (
          child === parent.initializer &&
          !ts.isIdentifier(parent.name) &&
          parent.name.elements.some((element) => element.dotDotDotToken)
        );
      return (
        (ts.isPropertyAssignment(parent) && child === parent.initializer) ||
        (ts.isPropertyDeclaration(parent) && child === parent.initializer) ||
        (ts.isArrowFunction(parent) && child === parent.body) ||
        ts.isShorthandPropertyAssignment(parent) ||
        ts.isArrayLiteralExpression(parent) ||
        ts.isSpreadElement(parent) ||
        ts.isSpreadAssignment(parent) ||
        ts.isReturnStatement(parent) ||
        ts.isYieldExpression(parent)
      );
    },
  };
}

/** Whether an expression gives one of its two sides: `??`, `||` or `&&`. */
export const isChoice = (ts, node) =>
  [
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
  ].includes(node.operatorToken.kind);
