/**
 * What the code of the pages must do for a person: draw a way to call each action, say how many rows there are when a
 * table or list holds only some of them, and send only what the action takes. scopes.mjs gives the TypeScript program
 * of the project.
 */
import { textReader, unknown } from "./code-texts.mjs";

const generated = /\/src\/generated\//;
const blocks = { table: "rows", list: "items" };
/** The format of a day, without a time after it. */
const typedDay = /\bYYYY-MM-DD\b(?![ T]*HH)/i;
/** A query that gives only its first rows. LIMIT 1 reads one record. */
const limited = /\bSELECT\b[^]*\bLIMIT\s+(?!1\b)[?\d\0$:@]/i;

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

/** A choice with more options is a list to open, in `ui/blocks` of the kit. */
const MAX_RADIOS = 7;

/**
 * Findings about the pages of a project.
 * `E_ACTION_UNREACHABLE`: an action without a generated button whose path no code names, so nobody can call it.
 * `E_ROWS_CUT`: a table or list without `total` whose rows come from `.slice(0, …)`, a query with a LIMIT or the
 * first page of `ctx.storage.list`.
 * `E_FIELD_EMPTY`: a field of a form that a person may leave empty, for an action whose `body` refuses an empty one.
 * `E_DATE_TYPED`: a text field that asks a person to type a day as YYYY-MM-DD.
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

  const { bare, declarationOf, listOf, textsOf } = textReader({
    ts,
    checker,
    own,
  });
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
    node = bare(node);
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
    node = bare(node);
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
    node = bare(node);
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
  /** The text that a property of a form field always has, such as its type. */
  function literalOf(field, key) {
    const property = checker.getTypeAtLocation(field).getProperty(key);
    const type = property && checker.getTypeOfSymbolAtLocation(property, field);
    return type?.isStringLiteral() ? type.value : undefined;
  }
  /** The value that the code writes for an option of a form field, as `sets` reads it, or undefined. */
  function written(node, option) {
    node = bare(node);
    const declaration = node && ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration))
      return written(declaration.initializer, option);
    if (node && ts.isCallExpression(node)) {
      const called = checker.getResolvedSignature(node)?.declaration;
      return called && !own(called)
        ? written(node.arguments[0], option)
        : undefined;
    }
    if (!node || !ts.isObjectLiteralExpression(node)) return;
    for (const item of node.properties.toReversed()) {
      if (item.name?.getText() === option) return item.initializer;
      if (!item.name) {
        // A spread that says nothing about the option can still hold it.
        const inner = written(item.expression, option);
        if (inner || sets(item.expression, option) !== false) return inner;
      }
    }
  }
  /**
   * Whether a choice always has one selected option: a short list is a group of radio buttons, whose first one comes from
   * `value`, and nobody can clear them. `values` are those of the form, which win over the one of the field.
   */
  function alwaysChosen(field, id, values) {
    if (literalOf(field, "type") !== "DROPDOWN_SINGLE") return false;
    if (values) {
      const saved = bare(values);
      if (
        !ts.isObjectLiteralExpression(saved) ||
        saved.properties.some(
          ({ name }) =>
            !name || ts.isComputedPropertyName(name) || name.text === id,
        )
      )
        return false;
    }
    const start = written(field, "value");
    const options = listOf(written(field, "allowedValues"));
    return (
      start !== undefined &&
      ts.isStringLiteralLike(start) &&
      start.text !== "" &&
      options !== undefined &&
      options.length <= MAX_RADIOS &&
      options.every((item) => ts.isStringLiteralLike(item) && item.text) &&
      options.some((item) => item.text === start.text)
    );
  }
  /** The fields of a form that a person may leave empty and that its action does not take without a value. */
  function emptyFields(form) {
    const options = bare(form.arguments[0]);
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
      // A box that is not checked sends false. The two others have a value, or a rule of their own for an empty text.
      if (["CHECKBOX", "HIDDEN", "SECRET"].includes(literalOf(field, "type")))
        return [];
      // The page does not send a field that nobody can change, also when it has a value.
      const locked = sets(field, "readOnly");
      if (locked === undefined) return [];
      const id = literalOf(field, "id");
      if (
        !locked &&
        (sets(field, "required") !== false ||
          alwaysChosen(field, id, option("values")?.initializer))
      )
        return [];
      return takers
        .filter(({ descriptor }) => /[^?]$/.test(descriptor.body[id] ?? ""))
        .map((slot) => ({ id, slot, locked, at: where(field) }));
    });
  }

  const texts = [];
  const cuts = [];
  const empty = [];
  const typed = [];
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
        declaration &&
        !own(declaration) &&
        literalOf(node, "type") === "TXT" &&
        node.arguments[0].properties?.some(
          (item) =>
            /^(?:name|placeholder|description)$/.test(item.name?.getText()) &&
            item.initializer &&
            textsOf(item.initializer).some((text) => typedDay.test(text)),
        )
      )
        typed.push(where(node));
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
  const paged = slots.some(({ type }) => type === "Component");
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
        (paged
          ? (query.length
              ? `A form sends its fields in the body, so declare ${query.join(", ")} under body and not under query, then draw`
              : "Draw") +
            ` a form with action: "${route.path}" on a page. ` +
            (button
              ? "An action that needs no fields gets a button when you move it under the actions of a component. "
              : "") +
            "When only a caller outside the pages uses the action, name that caller in calledBy of the action in addon.spec.json."
          : "The add-on has no page, and an action needs none: name its caller in calledBy of the action in addon.spec.json. When a person must start it in Clockify, declare a component and move the action under its actions."),
    });
  }
  for (const { id, slot, locked, at } of empty) {
    const type = slot.descriptor.body[id];
    findings.push({
      code: "E_FIELD_EMPTY",
      item: slot.id,
      at,
      message: locked
        ? `The page does not send the field ${id} (${at}), because it is readOnly, but the body of ${slot.id} has "${id}": "${type}", so the action refuses the form each time with HTTP 400. Take "${id}" out of the body in addon.spec.json, or write "${id}": "${type}?". To send a value that nobody changes, use hidden({ id, value }) from "@apet97/clockify-addon-sdk/ui/blocks", and check it in the action.`
        : `A person may leave the field ${id} empty (${at}), but the body of ${slot.id} has "${id}": "${type}", which refuses an empty field with HTTP 400. Write "${id}": "${type}?" in addon.spec.json: ctx.body.${id} is then undefined for an empty field. When the action needs a value, give the field required: true.`,
    });
  }
  for (const at of typed)
    findings.push({
      code: "E_DATE_TYPED",
      item: at,
      at,
      message: `The text field at ${at} asks a person to type a day as YYYY-MM-DD, and refuses the way they write it at home, such as 16.12.2026. Use date({ id, name }) from "@apet97/clockify-addon-sdk/ui/blocks": the browser shows a calendar in the person's own format, and the action still gets YYYY-MM-DD.`,
    });
  for (const { block, at, cut } of cuts)
    findings.push({
      code: "E_ROWS_CUT",
      item: at,
      at,
      message: `The ${block} at ${at} gets only some of the rows (${cut}) and does not say so. Read all rows and give them all, give total, the number of all rows, or show the list in parts with rowPart from "@apet97/clockify-addon-sdk/ui/blocks".`,
    });
  return findings;
}
