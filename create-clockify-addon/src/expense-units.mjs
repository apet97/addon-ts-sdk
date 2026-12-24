import { bare, memberName } from "./syntax.mjs";

/** The operations that write an expense. Its `amount` is the only money field that Clockify takes in major units. */
const expenseWrites = ["expenses.create", "expenses.update"];
/** The functions that give the amount of one of their arguments again. */
const sameAmount =
  /^(?:Number|(?:Number\.)?parseFloat|expenseAmountToWire|round|Math\.(?:ceil|floor|max|min|round|trunc))$/;

/** What the stub of a handler says below the call of such an operation. */
export const expenseNote = (operation) =>
  expenseWrites.includes(operation)
    ? [
        "  amount: in major units, 12.5 is 12.50; in a category with a unit price, the number of units. The total in the answer is in minor units: 1250.",
      ]
    : [];

/** The check of the amount of a written expense. `bodyOf` gives the body of a call. */
export function expenseChecks({ ts, values, bodyOf }) {
  /** Whether a factor is 100, also as a constant with a name. */
  function isHundred(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    if (ts.isNumericLiteral(node)) return Number(node.text) === 100;
    return values.valuesOf(node).some((value) => isHundred(value, seen));
  }
  /** Whether a value is another one times 100, as an amount in minor units is. `toMinor` of the client gives such a one. */
  function hundredfold(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    const called = ts.isCallExpression(node) && node.expression.getText();
    if (called === "toMinor") return true;
    if (ts.isBinaryExpression(node))
      return (
        node.operatorToken.kind === ts.SyntaxKind.AsteriskToken &&
        [node.left, node.right].some((side) => isHundred(side))
      );
    // `+text` and `amount.toFixed(2)` give the same amount again.
    if (ts.isPrefixUnaryExpression(node))
      return (
        node.operator === ts.SyntaxKind.PlusToken &&
        hundredfold(node.operand, seen)
      );
    if (called && memberName(ts, node.expression) === "toFixed")
      return hundredfold(node.expression.expression, seen);
    const from =
      called && sameAmount.test(called)
        ? node.arguments
        : values.valuesOf(node);
    return from.some((value) => hundredfold(value, seen));
  }
  /** The values of `amount` in a body: in a literal, in what it spreads, or in the changes for `expenseUpdate.body`. */
  function amountsIn(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node)) return [];
    seen.add(node);
    if (ts.isObjectLiteralExpression(node))
      return node.properties.flatMap((property) =>
        ts.isSpreadAssignment(property)
          ? amountsIn(property.expression, seen)
          : property.name.text === "amount"
            ? [property.initializer ?? property.name]
            : [],
      );
    const from =
      ts.isCallExpression(node) && /\.body$/.test(node.expression.getText())
        ? node.arguments
        : values.valuesOf(node);
    return from.flatMap((value) => amountsIn(value, seen));
  }
  /** An expense whose amount the code turns into minor units, so that Clockify books 100 times too much. */
  function expenseInMinorUnits(operation, access) {
    if (!expenseWrites.includes(operation)) return;
    const body = bodyOf(access);
    if (!body || !amountsIn(body).some((amount) => hundredfold(amount))) return;
    return {
      code: "E_EXPENSE_UNITS",
      operation,
      escape: "expense-units",
      says: (id, at) =>
        `${id} multiplies the amount of ${operation} by 100 at ${at}.`,
      advice:
        "Clockify takes this amount in major units, 12.5 for 12.50. If the 100 makes minor units of it, the expense becomes 100 times too high: send the amount without it. If the 100 is a price or a number of units, it is right: write a // expense-units: <reason> comment above the line.",
    };
  }
  return { expenseInMinorUnits };
}
