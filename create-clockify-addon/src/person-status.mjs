import { bare, givenValue, memberName, wraps } from "./syntax.mjs";
import { client, sdk } from "./compile.mjs";

/** The statuses that `users.list` can filter by. A person's own `status` says ACTIVE for a deactivated member too. */
const statuses = new Set(["ACTIVE", "INACTIVE", "PENDING"]);
const activeList = `listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false })`;

/** What the stub of a handler says below `users.list`. */
export const personNote =
  '  The `status` of a person stays ACTIVE after a deactivation. Before you give a person work, look for their ID in the list with status: "ACTIVE".';

export const personStatusRead = {
  escape: "person-status",
  does: (what) =>
    `compares ${what} to find out whether a person is deactivated`,
  advice: `Clockify leaves it at ACTIVE after somebody deactivated the person, so this finds nobody. Look for the ID of the person in ${activeList} instead: who is not in it is deactivated or never joined.`,
};

/**
 * Find a comparison of a person's `status` that takes the place of the filter of `users.list`. In a project that asks for
 * the list of one status, such a comparison changes nothing and is no finding.
 */
export function personStatus({ ts, checker, files, packageOf }) {
  /** The texts that a node is compared with, or undefined when the code does something else with it. */
  function comparedWith(node) {
    let whole = node;
    while (wraps(ts, whole.parent)) whole = whole.parent;
    const { parent } = whole;
    if (
      ts.isBinaryExpression(parent) &&
      /^[!=]==?$/.test(parent.operatorToken.getText())
    )
      return [parent.left === whole ? parent.right : parent.left];
    const list =
      ts.isCallExpression(parent) &&
      memberName(ts, parent.expression) === "includes" &&
      bare(ts, parent.expression.expression);
    return list && ts.isArrayLiteralExpression(list) ? list.elements : [];
  }
  const asksForStatus = (node) =>
    (ts.isCallExpression(node) &&
      node.arguments.some(
        (argument) =>
          ts.isObjectLiteralExpression(argument) &&
          argument.properties.some((item) => {
            const value = givenValue(ts, item, "status");
            return (
              value &&
              ts.isStringLiteralLike(bare(ts, value)) &&
              statuses.has(bare(ts, value).text)
            );
          }),
      ) &&
      /\busers\b/.test(node.getText())) ||
    Boolean(ts.forEachChild(node, asksForStatus));
  let filtered;
  return (node) => {
    if (memberName(ts, node) !== "status") return;
    const texts = comparedWith(node).map((text) => bare(ts, text));
    if (
      !texts.length ||
      !texts.every(
        (text) => ts.isStringLiteralLike(text) && statuses.has(text.text),
      )
    )
      return;
    const type = checker.getNonNullableType(
      checker.getTypeAtLocation(node.expression),
    );
    const from = type
      .getProperty("status")
      ?.declarations?.map((item) => packageOf(item.getSourceFile().fileName));
    // The status of an installation, or of another record of the client, such as a task.
    const isUser = Boolean(type.getProperty("email"));
    if (from?.includes(sdk) || (from?.includes(client) && !isUser)) return;
    const values = texts.map(({ text }) => text);
    if (!isUser && !values.includes("INACTIVE") && values.length < 2) return;
    filtered ??= files().some(asksForStatus);
    return filtered ? undefined : node.getText();
  };
}
