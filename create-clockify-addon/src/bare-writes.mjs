import { client, peer, sdk } from "./compile.mjs";
import { wraps } from "./syntax.mjs";

/**
 * The handlers that run again after an error: a job by itself, and one that gets a delivery because Clockify sends the
 * delivery again. So does a feed, because another system calls it again.
 */
const repeated = [
  "Job",
  "ProjectionReconciled",
  "ProjectionChanged",
  "Webhook",
];
const getsDelivery = /^(?:webhooks\.|projections\.[^.]+\.changed$)/;
const isLink = (id) => id.startsWith("links.");
const isFeed = (id, { links }) =>
  isLink(id) && Boolean(links?.[id.slice("links.".length)]?.feed);
/** The handler files of an ID. The page of a link and what takes its calls have one ID. */
const filesOf = (id) =>
  (isLink(id) ? [id, id + ".submit"] : [id]).map(
    (name) => `src/handlers/${name}.ts`,
  );

/** The operations that make a new record. The other writes change one that exists. */
const makesRecord = /\.(?:create|duplicate|copy|submit)/;

/**
 * The check of a write that Clockify applies again each time that it comes. A job and a webhook run again after an error,
 * and an answer can get lost after the change, so they send such a write through a helper that sends it again only when
 * nothing was applied. `reach` gives the code of a handler file.
 */
export function writeChecks(analysis) {
  const { ts, checker, program, own, directory, values, reach } = analysis;
  const { callsTo, resenderOf } = analysis.time;
  let behavior, findOperation;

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
   * How the function that calls `access` runs in the code of a handler: "bare" for a run by the handler itself, and
   * "hidden" for one that the code does not show. A run through a helper adds nothing, or with `through` counts as one
   * of the handler. `ctx.processRow` runs its `send` itself, so that one is hidden then.
   */
  function waysOf(access, id, { through = false } = {}) {
    const nodes = new Set(
      filesOf(id).flatMap((file) => reach(file)?.nodes ?? []),
    );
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
      if (index === 0 && resenderOf(declaration))
        return through ? around(call) : [];
      // A function of a library runs it in place, as `map` does.
      if (!declaration || !own(declaration)) return around(call);
      const parameter = declaration.body && declaration.parameters[index]?.name;
      return parameter && ts.isIdentifier(parameter)
        ? usesOf(parameter).flatMap(runs)
        : ["hidden"];
    }

    return runs(access);
  }

  /** A write of a job, a webhook or a feed that is not safe to repeat and that goes through no helper. */
  function bareWrite(operation, access) {
    behavior ??= peer(client + "/behavior", directory).behavior;
    findOperation ??= peer(client + "/operations", directory).findOperation;
    const isUnsafe = ({ value }) => value?.repeat === "unsafe";
    if (!behavior(operation).repeatSafe?.some(isUnsafe)) return;
    const runsAgain = (id, { slots }) =>
      slots.some((slot) => slot.id === id && repeated.includes(slot.type));
    return {
      code: "E_BARE_WRITE",
      operation,
      escape: "bare-write",
      applies: (id, addon) =>
        (isFeed(id, addon.spec) || runsAgain(id, addon)) &&
        waysOf(access, id).length > 0,
      /** Whether a job or a webhook makes a new record here and no key says for which one it is. */
      unkeyed: (id, addon) =>
        makesRecord.test(operation) &&
        runsAgain(id, addon) &&
        waysOf(access, id, { through: true }).includes("bare"),
      says: (id, at) =>
        `${id} sends ${operation} at ${at} ${waysOf(access, id).includes("bare") ? "without writeOnce" : "in a function that the check cannot follow to writeOnce"}, and Clockify applies this write again each time that it comes.`,
      advice: (id) => {
        /** Who sends the call of the handler again, what the call is, and what tells one from another. */
        const [again, call, from = ""] = isLink(id)
          ? [
              "The sender calls again when it gets no 2xx, and can send the same call twice",
              "call",
            ]
          : getsDelivery.test(id)
            ? [
                "Clockify sends a failed delivery again",
                "delivery",
                " made of the ID of the record",
              ]
            : [];
        const unnamed = findOperation(operation)?.actsOnCurrent !== undefined;
        const send = makesRecord.test(operation)
          ? `Send a new record with ctx.processRow({ rowKey, marker, send, readBack }), which stores the key before the send and sends once for each key. Its send makes the create with runWrite(() => ctx.clockify.${operation}(…)) from "${client}/write-outcome".`
          : `Send it with writeOnce(${unnamed ? "(current)" : "()"} => ctx.clockify.${operation}(…), { ${unnamed ? "read, readBack" : "readBack"} }) from "${sdk}/define", in the function where the write is or in one that you give it by name.${unnamed ? " The request does not name the record that it changes, so another one can be in its place at the next send. read finds the record again directly before each send and returns undefined when it is gone. Take what the request points at, such as the order of an invoice line, from current and from nowhere else. Without read, writeOnce does not send it again after a 429." : ""} Store which writes were sent, so that the next run leaves them out.`;
        const how = again
          ? `${again}, so a lost answer or a later error makes the change twice. Insert a row with a unique key${from} (ON CONFLICT DO NOTHING) and start a job: then a ${call} that comes again, or a second one at the same time, adds no second write. In the job: ${send} This check also accepts writeOnce in the handler, but that helps only when an answer is lost.`
          : `A job runs again after an error, so a lost answer or a later error makes the change twice. ${send}`;
        return `${how} If a repeat does no harm here, write a // bare-write: <reason> comment above the line. Another record with the same values, such as an entry with the same times, does not show that yours was sent.`;
      },
    };
  }

  return { bareWrite };
}
