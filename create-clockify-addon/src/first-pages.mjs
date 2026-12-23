import { client, peer, sdk } from "./compile.mjs";
import { bare } from "./syntax.mjs";

/**
 * How a list takes its page, as Clockify's recordings show it: the names of the page and of its size in the request,
 * such as `detailedFilter.page` of a report. Undefined for a call that answers everything at once, as the list of
 * holidays does, although its documentation names a page.
 */
export const pagesOf = (behavior, operation) =>
  behavior(operation).pageSize?.find(({ value }) => value?.pageParam)?.value;

/** A value that the code computes, so another call can have another one. */
const computed = Symbol("computed");
/** The code does not name the field, but the type of the request has it, as for the function that a list helper calls. */
const possible = Symbol("possible");

/** The check of a direct list call: Clockify answers one page, and its rows do not say that there are more. */
export function pageChecks({ ts, checker, directory, values }) {
  const { valuesOf, callOf } = values;
  let behavior;

  function constant(node) {
    const type = checker.getTypeAtLocation(node);
    if (type.isLiteral()) return type.value;
    return checker.typeToString(type) === "true" ? true : computed;
  }
  /** What a request holds under a name such as `detailedFilter.page`, or undefined when it holds nothing there. */
  function held(input, name, seen = new Set()) {
    const node = input && bare(ts, input);
    if (!node || seen.has(node)) return;
    seen.add(node);
    const [first, ...rest] = name.split(".");
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties.toReversed()) {
        let value;
        if (ts.isSpreadAssignment(property))
          value = held(property.expression, name, seen);
        else if (property.name.text === first) {
          const given = property.initializer ?? property.name;
          value = rest.length
            ? held(given, rest.join("."), seen)
            : constant(given);
        }
        if (value !== undefined) return value;
      }
      return;
    }
    const found = valuesOf(node).map((value) => held(value, name, seen));
    if (found.length)
      return found.includes(computed)
        ? computed
        : found.find((value) => value !== undefined);
    // A helper of the client that builds this part takes the same names: detailedFilter({ page: 1 }).
    if (ts.isCallExpression(node)) {
      const value = held(node.arguments[0], name, seen);
      if (value !== undefined) return value;
    }
    return has(checker.getTypeAtLocation(node), [first, ...rest], node)
      ? possible
      : undefined;
  }
  /** Whether a type, or a member of a union such as a body in one of two forms, has a property inside a property. */
  function has(type, [name, ...rest], node) {
    if (!name || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      return true;
    if (type.isUnion())
      return type.types.some((member) => has(member, [name, ...rest], node));
    const property = type.getProperty(name);
    return (
      Boolean(property) &&
      has(checker.getTypeOfSymbolAtLocation(property, node), rest, node)
    );
  }
  /** The client takes the fields of a body directly or inside `body`, as the stub of a handler shows them. */
  const sent = (request, name) =>
    held(request, name) ?? held(request, `body.${name}`);
  const isFirst = (page) => page === undefined || page === 1;
  /** Whether the same file asks this list for another page, as a loop over the pages does. */
  function goesOn(call, pageParam) {
    const { declaration } = checker.getResolvedSignature(call) ?? {};
    const asks = (node) => {
      if (
        ts.isCallExpression(node) &&
        node !== call &&
        checker.getResolvedSignature(node)?.declaration === declaration
      ) {
        const page = sent(node.arguments[0], pageParam);
        if (!isFirst(page) && page !== possible) return true;
      }
      return ts.forEachChild(node, asks) ?? false;
    };
    return Boolean(declaration) && asks(call.getSourceFile());
  }

  /** Where an answer holds its rows, such as `expenses?.expenses`: in the list beside the number of all rows. */
  function rowsIn(type, node, deep = true) {
    const fields = checker.getPropertiesOfType(type).map((field) => ({
      name: field.name,
      type: checker.getNonNullableType(
        checker.getTypeOfSymbolAtLocation(field, node),
      ),
    }));
    if (fields.some(({ name }) => name === "count" || name === "total"))
      return fields.find((field) => checker.isArrayLikeType(field.type))?.name;
    for (const field of deep ? fields : []) {
      if (checker.isArrayLikeType(field.type)) continue;
      const rows = rowsIn(field.type, node, false);
      if (rows) return `${field.name}?.${rows}`;
    }
  }

  /** A list of which the code reads one page. */
  function firstPage(operation, access) {
    behavior ??= peer(client + "/behavior", directory).behavior;
    const pages = pagesOf(behavior, operation);
    const call = pages && callOf(access);
    if (!call) return; // It has no pages, or a list helper gets the method and reads every page.
    const { pageParam, sizeParam } = pages;
    const [request] = call.arguments;
    if (!isFirst(sent(request, pageParam)) || goesOn(call, pageParam)) return;
    // One row is a look for the newest record or for any record. An exact name has few records, and a person one timer.
    if (sent(request, sizeParam) === 1) return;
    for (const narrow of ["strict-name-search", "in-progress"])
      if (held(request, narrow) === true) return;
    const answer = checker.getAwaitedType(checker.getTypeAtLocation(call));
    // listAll takes a list whose answer is the rows. That of the expenses holds them inside an object.
    const rows = answer && pageParam === "page" && rowsIn(answer, call);
    const every =
      sizeParam === "page-size" && answer && checker.isArrayLikeType(answer)
        ? `Read the whole list with await listAll(ctx.clockify.${operation}, { … }) from "${sdk}/define".`
        : rows
          ? `Read the whole list with await listAll(({ page, "page-size": size }: PaginatedRequest) => mapPage(ctx.clockify.${operation}({ …, page, ${JSON.stringify(sizeParam)}: size }), (answer) => answer.${rows} ?? [])). listAll comes from "${sdk}/define", mapPage and PaginatedRequest from "${client}/iter".`
          : `Ask for ${pageParam} 2, 3 and so on, until a page has fewer rows than ${sizeParam}.`;
    // Recorded for both reports with pages: each page has the totals of the whole report.
    const totals = answer?.getProperty("totals")
      ? " Its totals cover all pages: for them alone, ask for one row."
      : "";
    return {
      code: "E_FIRST_PAGE",
      operation,
      escape: "first-page",
      says: (id, at) =>
        `${id} reads one page of ${operation} at ${at}, and no code asks for the next one.`,
      advice: `Clockify's rows do not say that there are more, so the add-on misses them without an error. ${every}${totals} If one page is enough, write a // first-page: <reason> comment above the line.`,
    };
  }

  return { firstPage };
}
