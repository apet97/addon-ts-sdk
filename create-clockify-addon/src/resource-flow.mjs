/**
 * The Clockify resources that one walk of the code passes to the project's own functions, as in
 * `budgetsOf(project, ctx.clockify.tasks)`. The scope check reads `tasks.list(…)` inside the function as a call of
 * each resource that a call passes for the parameter.
 */
export function resourceFlow(ts, checker, own) {
  /** The names of the resources passed for each parameter. */
  const passed = new Map();
  return {
    /** The names of the resources that calls pass for a parameter. */
    names: (parameter) => [...(passed.get(parameter) ?? [])],
    /** Record the resources that a call passes. Returns the parameters that got a resource they did not have. */
    pass(call, resourcesOf) {
      const declaration = checker.getResolvedSignature(call)?.declaration;
      if (!declaration || !own(declaration)) return [];
      const parameters = declaration.parameters.filter(
        ({ name }) => name.getText() !== "this",
      );
      const gained = [];
      for (const [index, argument] of (call.arguments ?? []).entries()) {
        // The arguments after a spread have no known position.
        if (ts.isSpreadElement(argument)) break;
        const parameter = parameters[index];
        if (!parameter || parameter.dotDotDotToken) break;
        const names = passed.get(parameter) ?? new Set();
        const before = names.size;
        for (const { name } of resourcesOf(argument)) names.add(name);
        if (names.size === before) continue;
        passed.set(parameter, names);
        gained.push(parameter);
      }
      return gained;
    },
  };
}
