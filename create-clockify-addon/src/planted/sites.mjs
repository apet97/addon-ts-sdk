/**
 * The code bugs to plant in an add-on's own source: a comparison that moves its boundary, a period that moves the
 * wrong way and a length that is always 0. Everything here is pure: source text in, changed source text out.
 */

const flipped = { "<": "<=", "<=": "<", ">": ">=", ">=": ">" };
const timeWords = new Set(
  (
    "day days week weeks month months year years hour hours minute minutes second seconds ms millis milliseconds " +
    "period start started starts end ended ends from to through until since date time now today duration at"
  ).split(" "),
);
/** Milliseconds or seconds in a minute, an hour, a day and a week. */
const timeNumbers = new Set([
  3_600, 86_400, 604_800, 60_000, 3_600_000, 86_400_000, 604_800_000,
]);

const isTimeName = (name) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_$]+/)
    .some((word) => timeWords.has(word));

function some(ts, node, test) {
  return (
    test(node) || !!ts.forEachChild(node, (child) => some(ts, child, test))
  );
}

const aboutTime = (ts, node) =>
  some(
    ts,
    node,
    (part) =>
      (ts.isIdentifier(part) && isTimeName(part.text)) ||
      (ts.isNumericLiteral(part) && timeNumbers.has(Number(part.text))),
  );

/** A number made of literals and CONSTANTS only, such as `24 * HOUR_MS`. Any test that uses it notices a change. */
const constant = (ts, node) =>
  !some(
    ts,
    node,
    (part) =>
      ts.isCallExpression(part) ||
      (ts.isIdentifier(part) && !/^[A-Z][A-Z0-9_]*$/.test(part.text)),
  );

const isText = (ts, node) =>
  some(
    ts,
    node,
    (part) => ts.isStringLiteralLike(part) || ts.isTemplateExpression(part),
  ) &&
  !some(
    ts,
    node,
    (part) => ts.isCallExpression(part) || ts.isElementAccessExpression(part),
  );

/** Every place in one source file where a bug can be planted, in the order of the file. */
export function codeSites(ts, file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const sites = [];
  const visit = (node, scaled) => {
    let inScaled = scaled;
    if (ts.isBinaryExpression(node)) {
      const { left, right, operatorToken } = node;
      const operator = operatorToken.getText(source);
      const time = aboutTime(ts, node);
      let kind;
      if (flipped[operator]) kind = time ? "period-boundary" : "boundary";
      else if (time && !constant(ts, node)) {
        if (operator === "+" || operator === "-") {
          if (!isText(ts, left) && !isText(ts, right)) kind = "direction";
        } else if ((operator === "*" || operator === "/") && !scaled) {
          kind = "zero";
          inScaled = true;
        }
      }
      if (kind) {
        const start = node.getStart(source);
        const operatorStart = operatorToken.getStart(source);
        const { line } = source.getLineAndCharacterOfPosition(start);
        const code = (to) => to.getText(source).replace(/\s+/g, " ");
        const change = flipped[operator] ?? (operator === "+" ? "-" : "+");
        sites.push({
          // Both sums of `a + b + c` begin at one place, and each has its own operator.
          id: `${file}:${operatorStart}`,
          file,
          line: line + 1,
          kind,
          original: code(node),
          changed:
            kind === "zero" ? "0" : `${code(left)} ${change} ${code(right)}`,
          at: {
            start,
            end: node.getEnd(),
            operator,
            operatorStart,
            operatorEnd: operatorToken.getEnd(),
            change,
          },
        });
      }
    }
    ts.forEachChild(node, (child) => visit(child, inScaled));
  };
  visit(source, false);
  return sites;
}

function edited(text, edits) {
  let result = "";
  let from = 0;
  for (const { start, end, text: insert } of edits) {
    result += text.slice(from, start) + insert;
    from = end;
  }
  return result + text.slice(from);
}

/** The source with the bug of one site. */
export function plantSite(text, { kind, at }) {
  return edited(
    text,
    kind === "zero"
      ? [
          { start: at.start, end: at.start, text: "(0 * (" },
          { start: at.end, end: at.end, text: "))" },
        ]
      : [{ start: at.operatorStart, end: at.operatorEnd, text: at.change }],
  );
}

/**
 * The source with a probe at every site. A probe returns the unchanged value and notes whether the planted value
 * would have been another one, so a bug that changes nothing in any test is known without a run of its own.
 */
export function probeSites(text, sites, runtime) {
  const inserts = [];
  for (const { id, kind, at } of sites) {
    const name = kind === "zero" ? "zero" : "either";
    const size = at.end - at.start;
    inserts.push({
      start: at.start,
      end: at.start,
      text: `$planted.${name}(${JSON.stringify(id)}, `,
      order: [2, -size],
    });
    if (kind !== "zero")
      inserts.push({
        start: at.operatorStart,
        end: at.operatorEnd,
        text: `, ${JSON.stringify(at.operator)}, `,
        order: [1, 0],
      });
    inserts.push({ start: at.end, end: at.end, text: ")", order: [0, size] });
  }
  inserts.sort(
    (a, b) =>
      a.start - b.start || a.order[0] - b.order[0] || a.order[1] - b.order[1],
  );
  return `import * as $planted from ${JSON.stringify(runtime)}; ${edited(text, inserts)}`;
}

const kindOrder = ["period-boundary", "zero", "direction", "boundary"];

/** At most `limit` sites, one from each kind and file in turn, so that no single file takes them all. */
export function chooseSites(sites, limit) {
  const groups = new Map();
  for (const site of [...sites].sort(
    (a, b) =>
      kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) ||
      (a.file < b.file ? -1 : a.file > b.file ? 1 : a.at.start - b.at.start),
  )) {
    const key = `${site.kind} ${site.file}`;
    groups.set(key, [...(groups.get(key) ?? []), site]);
  }
  const chosen = [];
  while (chosen.length < limit && groups.size)
    for (const [key, group] of groups) {
      if (chosen.length === limit) break;
      chosen.push(group.shift());
      if (!group.length) groups.delete(key);
    }
  return chosen;
}
