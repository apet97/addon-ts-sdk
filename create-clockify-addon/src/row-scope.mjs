/** Queries that take the rows of every workspace. One database holds the rows of all customers of an add-on. */
import { textReader, unknown } from "./code-texts.mjs";

const generated = /\/src\/generated\//;
/** An INSERT needs no look: the database refuses a row without its workspace. */
const query = /^\s*(?:SELECT|WITH|UPDATE|DELETE)\b/i;
const named = /\b(?:FROM|JOIN|UPDATE)\s+(?:ONLY\s+)?((?:"[^"]+"|[\w$.])+)/gi;
/** The part of a query that chooses rows. */
const choice = /\b(?:WHERE|ON|USING)\b[^]*/i;

const plain = (name) =>
  name.split(".").at(-1).replaceAll('"', "").toLowerCase();

/**
 * `E_ROWS_UNSCOPED`: a query on a table with a `workspace_id` column that does not choose its rows by it. The check
 * reads what the code gives to `sql(…)` or writes as the `sql` of a statement. A query of which it cannot see each
 * part gets no finding. `tables` tells for each table of the add-on whether it has the column.
 */
export function rowFindings({ ts, program, checker, own, where, tables }) {
  const scoped = new Set(
    [...tables].flatMap(([name, has]) => (has ? [plain(name)] : [])),
  );
  if (!scoped.size) return [];
  const { textsOf } = textReader({ ts, checker, own });
  const findings = [];
  const judge = (node) => {
    const table = textsOf(node)
      .filter(
        (text) =>
          query.test(text) &&
          !/\bworkspace_id\b/i.test(choice.exec(text)?.[0] ?? "") &&
          !text.includes(unknown),
      )
      .flatMap((text) =>
        [...text.matchAll(named)].map(([, name]) => plain(name)),
      )
      .find((name) => scoped.has(name));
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
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === "sql" &&
      checker.getTypeAtLocation(node.initializer).flags &
        ts.TypeFlags.StringLike
    )
      judge(node.initializer);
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
