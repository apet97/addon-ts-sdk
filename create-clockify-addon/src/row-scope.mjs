/**
 * Queries that take the rows of every workspace, or that a person can change. One database holds the rows of all
 * customers of an add-on.
 */
import { textReader, unknown } from "./code-texts.mjs";
import { givenValue } from "./syntax.mjs";

const generated = /\/src\/generated\//;
const query = /^\s*(?:SELECT|WITH|UPDATE|DELETE)\b/i;
/** An INSERT of values needs no look: the database refuses a row without its workspace. One can also copy rows. */
const copy = /^\s*(?:INSERT|REPLACE)\b[^]*?(\b(?:SELECT|WITH)\b[^]*)/i;
/** What a SELECT gives: a copy that gives each row its own workspace again mixes nothing. */
const given = /\bSELECT\b([^]*?)\bFROM\b/i;
const name = String.raw`(?:"[^"]+"|[\w$])+`;
/** A table of a query, with the short name that the query gives it. */
const named = new RegExp(
  String.raw`\b(?:FROM|JOIN|UPDATE)\s+(?:ONLY\s+)?((?:${name}\.)*${name})(?:\s+(?:AS\s+)?(?!(?:WHERE|ON|USING|SET|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|NATURAL|ORDER|GROUP|LIMIT|UNION|RETURNING)\b)(${name}))?`,
  "gi",
);
/** The part of a query that chooses rows. */
const choice = /\b(?:WHERE|ON|USING)\b[^]*/i;
/** The parts behind it that choose none: what a conflict does, an order, a group and what a write gives back. */
const conflict = /\bON\s+CONFLICT\b[^]*/i;
const order =
  /\b(?:(?:ORDER|GROUP|PARTITION)\s+BY|RETURNING)\b(?:(?!\b(?:LIMIT|OFFSET|HAVING|UNION|INTERSECT|EXCEPT|RETURNING|ORDER|GROUP)\b)[^()]|\([^()]*\))*/gi;
const workspace = /\bworkspace_id\b/i;
const column = String.raw`(?:(${name})\s*\.\s*)?"?\bworkspace_id\b"?`;
/** A join on the workspace: it holds the rows of two tables together, and takes those of every workspace. */
const joined = new RegExp(String.raw`${column}\s*=\s*${column}`, "gi");
const using = /\bUSING\s*\([^)]*\)/gi;

/** A text with an unknown part between single quotes. */
const quoted = /^(?:[^']|'[^'\0]*')*'[^'\0]*\0/;
/** What a request or an event brings to a handler. */
const inputs = new Set(["body", "params", "payload", "query", "request"]);

const plain = (name) =>
  name.split(".").at(-1).replaceAll('"', "").toLowerCase();

/** The first of the tables in `scoped` whose rows a query takes from every workspace, or undefined. */
function unscopedTable(text, scoped) {
  const copied = copy.exec(text)?.[1].replace(conflict, "");
  if (
    copied ? workspace.test(given.exec(copied)?.[1] ?? "") : !query.test(text)
  )
    return undefined;
  const code = copied ?? text;
  const tables = [...code.matchAll(named)].map(([, table, short]) => ({
    table: plain(table),
    short: short && plain(short),
  }));
  const isScoped = (short) =>
    !short ||
    tables.some(
      (one) =>
        scoped.has(one.table) && [one.table, one.short].includes(plain(short)),
    );
  const every = tables.every(({ table }) => scoped.has(table));
  // A join with something else, such as a list of the values that the query got, can choose the workspace.
  const chosen = (choice.exec(code)?.[0] ?? "")
    .replace(conflict, "")
    .replace(order, "")
    .replace(joined, (text, one, other) =>
      isScoped(one) && isScoped(other) ? "" : text,
    )
    .replace(using, (text) => (every ? "" : text));
  if (workspace.test(chosen)) return undefined;
  return tables.find(({ table }) => scoped.has(table))?.table;
}

/**
 * `E_ROWS_UNSCOPED`: a query on a table with a `workspace_id` column that does not choose its rows by it. A join on the
 * column alone chooses none. The check reads what the code gives to `sql(…)` or writes as the `sql` of a statement. A query of which it cannot see each
 * part gets no finding. `tables` tells for each table of the add-on whether it has the column.
 *
 * `E_SQL_VALUE`: a query with a value in its text. That is any part between quotes that the code does not show, and
 * elsewhere a text that comes from the request or the event of the handler.
 */
export function rowFindings({ ts, program, checker, own, where, tables }) {
  const scoped = new Set(
    [...tables].flatMap(([name, has]) => (has ? [plain(name)] : [])),
  );
  if (!scoped.size) return [];
  const { bare, declarationOf, stepsOf, textsOf } = textReader({
    ts,
    checker,
    own,
  });
  const findings = [];
  const isParameter = (node) =>
    ts.isIdentifier(node) &&
    Boolean(declarationOf(node)) &&
    ts.isParameter(declarationOf(node));
  /** Whether an expression gives a text of the request, as it came. A test or a list between them can limit it. */
  const isInput = (node, seen = new Set()) => {
    node = bare(node);
    if (!node || seen.has(node)) return false;
    seen.add(node);
    const from = (inner) => isInput(inner, seen);
    if (ts.isTemplateExpression(node))
      return node.templateSpans.some(({ expression }) => from(expression));
    if (ts.isBinaryExpression(node)) return from(node.left) || from(node.right);
    const type = checker.getTypeAtLocation(node);
    const plainType =
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.StringLiteral;
    if (
      (type.isUnion() ? type.types : [type]).every((t) => t.flags & plainType)
    )
      return false;
    if (ts.isCallExpression(node))
      return (
        !node.arguments.some((item) => ts.isFunctionLike(item)) &&
        [node.expression, ...node.arguments].some(from)
      );
    if (ts.isPropertyAccessExpression(node))
      return (
        (inputs.has(node.name.text) && isParameter(node.expression)) ||
        from(node.expression)
      );
    if (ts.isElementAccessExpression(node)) return from(node.expression);
    let declaration = ts.isIdentifier(node) && declarationOf(node);
    if (!declaration) return false;
    if (ts.isBindingElement(declaration)) {
      const field = (declaration.propertyName ?? declaration.name).getText();
      while (ts.isBindingElement(declaration))
        declaration = declaration.parent.parent;
      if (
        inputs.has(field) &&
        (ts.isParameter(declaration) || isParameter(declaration.initializer))
      )
        return true;
    }
    if (!ts.isVariableDeclaration(declaration)) return false;
    // A step in an `if` can stand behind a test of the value.
    const steps = stepsOf(declaration).filter(
      (step) => !ts.findAncestor(step, ts.isIfStatement),
    );
    return [declaration.initializer, ...steps.map(({ right }) => right)].some(
      from,
    );
  };
  const judge = (node) => {
    if (isInput(node) || textsOf(node).some((text) => quoted.test(text))) {
      const at = where(node);
      findings.push({
        code: "E_SQL_VALUE",
        item: at,
        at,
        message: `The query at ${at} has a value in its text, so the person who enters the value can change the query and read or delete the rows of every customer. Write ? in the query and give the value in the list of parameters: sql("… WHERE id = ?", [value]). Take the name of a column from a list in your code.`,
      });
      return;
    }
    const table = textsOf(node)
      .filter((text) => !text.includes(unknown))
      .map((text) => unscopedTable(text, scoped))
      .find(Boolean);
    if (!table) return;
    const at = where(node);
    findings.push({
      code: "E_ROWS_UNSCOPED",
      item: at,
      at,
      message: `The query at ${at} takes the rows of every workspace in ${table}, so one customer sees or changes the data of another. Add workspace_id = ? to its WHERE, and give it ctx.workspaceId.`,
    });
  };
  const visit = (node) => {
    const statement = givenValue(ts, node, "sql");
    if (
      statement &&
      checker.getTypeAtLocation(statement).flags & ts.TypeFlags.StringLike
    )
      judge(statement);
    if (ts.isCallExpression(node) && node.arguments.length) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (
        declaration?.name?.getText() === "sql" &&
        !own(declaration) &&
        /\/stores\/sql\.[^/]+$/.test(declaration.getSourceFile().fileName)
      )
        judge(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of program.getSourceFiles())
    if (own(file) && !generated.test(file.fileName.replaceAll("\\", "/")))
      visit(file);
  return findings;
}
