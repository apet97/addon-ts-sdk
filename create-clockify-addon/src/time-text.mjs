import { client, packageAround, sdk } from "./compile.mjs";
import { bare, memberName, returned } from "./syntax.mjs";

/** The helpers of the kit and the client that give a day or an instant as text. */
const textHelpers = ["clockHourIn", "startOfDayIn", "dayIn"];
/** The members that hold a day, an instant or a duration as text in the types of the kit and the client. */
const textMember =
  /^(?:start|end|from|through|day|date|duration|\w+(?:Start|End|Date|Time|At))$/;

/** What to write in place of a time text that becomes a number. */
export const timeTextAdvice = `The text is no number, so the result is NaN, and each comparison with it is false. Use Date.parse(text) for an instant and entryMilliseconds(entry) from ${sdk}/define for the length of an entry.`;

/**
 * Finds a time that the code has as text and turns into a number with `+` or `Number`. The type check accepts both.
 * Returns the code of the conversion, or undefined for every other node.
 */
export function timeText(ts, checker) {
  const packages = new Map();
  /** Whether the kit or the client declares a symbol or a signature. */
  const ours = (declaration) => {
    const file = declaration?.getSourceFile().fileName;
    if (!file) return false;
    if (!packages.has(file)) packages.set(file, packageAround(file)?.name);
    return [sdk, client].includes(packages.get(file));
  };
  const isText = (node) =>
    Boolean(
      checker.getNonNullableType(checker.getTypeAtLocation(node)).flags &
      ts.TypeFlags.StringLike,
    );
  const isMember = (symbol) =>
    Boolean(
      symbol && textMember.test(symbol.name) && symbol.declarations?.some(ours),
    );
  function isTime(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node) || !isText(node)) return false;
    seen.add(node);
    const any = (nodes) => nodes.some((item) => item && isTime(item, seen));
    if (ts.isConditionalExpression(node))
      return any([node.whenTrue, node.whenFalse]);
    if (ts.isBinaryExpression(node))
      return (
        [
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.BarBarToken,
        ].includes(node.operatorToken.kind) && any([node.left, node.right])
      );
    const key = memberName(ts, node);
    if (key !== undefined)
      return isMember(
        checker
          .getNonNullableType(checker.getTypeAtLocation(node.expression))
          .getProperty(key),
      );
    if (ts.isCallExpression(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      const name = declaration?.name?.getText();
      if (textHelpers.includes(name)) return ours(declaration);
      if (name === "toISOString") return true;
      return declaration && ts.isFunctionLike(declaration)
        ? any(returned(ts, declaration))
        : false;
    }
    if (!ts.isIdentifier(node)) return false;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return false;
    if (ts.isBindingElement(declaration))
      return isMember(
        checker
          .getTypeAtLocation(declaration.parent)
          .getProperty(
            (declaration.propertyName ?? declaration.name).getText(),
          ),
      );
    return (
      ts.isVariableDeclaration(declaration) && any([declaration.initializer])
    );
  }
  return (node) => {
    const value =
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.PlusToken
        ? node.operand
        : ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === "Number"
          ? node.arguments[0]
          : undefined;
    return value && isTime(value) ? node.getText() : undefined;
  };
}
