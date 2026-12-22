import { client, peer, sdk } from "./compile.mjs";
import { wraps } from "./syntax.mjs";

/** The handlers that run in a job. */
const jobs = ["Job", "ProjectionReconciled"];

/**
 * The check of a write that Clockify applies again each time that it comes. A job runs again after an error, and an
 * answer can get lost after the change, so a job sends such a write through a helper that sends it again only when
 * nothing was applied. `reach` gives the code of a handler file.
 */
export function writeChecks(analysis) {
  const { ts, checker, program, own, directory, values, reach } = analysis;
  const { callsTo, resenderOf } = analysis.time;
  let behavior;

  /** The declaration that a name stands for, also through an import. */
  function declared(node) {
    const symbol = values.symbolOf(node);
    return (
      symbol && symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol
    )?.valueDeclaration;
  }

  /**
   * How the function that calls `access` runs in the code of a handler: "bare" for a run by the job itself, and "hidden"
   * for one that the code does not show. A run through a helper adds nothing.
   */
  function waysOf(access, id) {
    const nodes = new Set(reach(`src/handlers/${id}.ts`)?.nodes);
    const inside = (node) =>
      ts.findAncestor(node, (item) => nodes.has(item)) !== undefined;
    const seen = new Set();

    /** The places where a function, a variable or a parameter is used. */
    function usesOf(name) {
      const target = declared(name);
      const uses = [];
      const look = (node) => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
          return;
        if (
          ts.isIdentifier(node) &&
          node !== name &&
          declared(node) === target &&
          inside(node)
        )
          uses.push(node);
        ts.forEachChild(node, look);
      };
      for (const file of program.getSourceFiles()) if (own(file)) look(file);
      return uses;
    }
    /** `value` is a function, or an expression that stands for one. */
    function runs(value) {
      if (seen.has(value)) return [];
      seen.add(value);
      let node = value;
      while (wraps(ts, node.parent)) node = node.parent;
      const { parent } = node;
      if (ts.isCallExpression(parent) || ts.isNewExpression(parent))
        return parent.expression === node
          ? around(parent)
          : passed(parent, node);
      const named =
        ts.isFunctionDeclaration(value) || ts.isBindingElement(value)
          ? value
          : parent;
      if (
        named.name &&
        ts.isIdentifier(named.name) &&
        (named === value || ts.isVariableDeclaration(named))
      ) {
        const byKit =
          ts.getCombinedModifierFlags(named) & ts.ModifierFlags.Default;
        return byKit ? ["bare"] : usesOf(named.name).flatMap(runs);
      }
      if (ts.isExportAssignment(parent) || ts.isSourceFile(parent))
        return ["bare"];
      const calls = ts.isFunctionLike(value)
        ? callsTo(value).filter(inside)
        : [];
      return calls.length ? calls.flatMap(around) : ["hidden"];
    }
    /** How the function around a call runs. */
    function around(call) {
      const outer = ts.findAncestor(call.parent, ts.isFunctionLike);
      return outer ? runs(outer) : ["bare"];
    }
    /** How a call runs a function that it gets. */
    function passed(call, node) {
      const declaration = checker.getResolvedSignature(call)?.declaration;
      const index = call.arguments.indexOf(node);
      if (index === 0 && resenderOf(declaration)) return [];
      // A function of a library runs it in place, as `map` does.
      if (!declaration || !own(declaration)) return around(call);
      const parameter = declaration.body && declaration.parameters[index]?.name;
      return parameter && ts.isIdentifier(parameter)
        ? usesOf(parameter).flatMap(runs)
        : ["hidden"];
    }

    return runs(access);
  }

  /** A write of a job that is not safe to repeat and that goes through no helper. */
  function bareWrite(operation, access) {
    behavior ??= peer(client + "/behavior", directory).behavior;
    const isUnsafe = ({ value }) => value?.repeat === "unsafe";
    if (!behavior(operation).repeatSafe?.some(isUnsafe)) return;
    return {
      code: "E_BARE_WRITE",
      operation,
      escape: "bare-write",
      applies: (id, { slots }) =>
        slots.some((slot) => slot.id === id && jobs.includes(slot.type)) &&
        waysOf(access, id).length > 0,
      says: (id, at) =>
        `${id} sends ${operation} at ${at} ${waysOf(access, id).includes("bare") ? "without writeOnce" : "in a function that the check cannot follow to writeOnce"}, and Clockify applies this write again each time that it comes.`,
      advice: `A job runs again after an error, so a lost answer or a later error makes the change twice. Send it with writeOnce(() => ctx.clockify.${operation}(…), { readBack }) from "${sdk}/define", in the function where the write is or in one that you give it by name. Store which writes were sent, so that the next run leaves them out. If a repeat does no harm here, write a // bare-write: <reason> comment above the line.`,
    };
  }

  return { bareWrite };
}
