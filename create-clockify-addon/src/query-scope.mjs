/**
 * Reads the text of an SQL query to tell whether it takes the rows of one workspace. It knows the parts of a query, AND,
 * OR and NOT, and no more. So each answer is one of three, and what the text does not decide is no finding: a value that
 * the query gets, a function around the column, a syntax that this reader does not know, and a scope that stands only in a
 * subquery or a joined list. `id IN (SELECT id … WHERE workspace_id = ?)` is right when no two customers share an ID, and
 * the text does not tell that.
 */

/** What a condition does to the rows. */
const chooses = "chooses";
const undecided = "undecided";
const open = "open";
/** What a query does when it is no table that it takes from every workspace. */
const fine = Symbol("fine");

const tokens =
  /(\s+|--[^\n]*|\/\*[^]*?\*\/)|('(?:[^']|'')*')|("(?:[^"]|"")*"|`[^`]*`)|([A-Za-z_$][\w$]*)|(\d[\w.]*|[?:@]\w+|\?|\$\d+)|(::|<>|!=|==|<=|>=|\|\||->>?|[^])/g;

/** The nodes of a text: words, values and signs, and a list of nodes for each pair of parentheses, or undefined. */
function nodesOf(text) {
  const stack = [[]];
  for (const [part, space, string, quoted, word, value] of text.matchAll(
    tokens,
  )) {
    if (space) continue;
    const list = stack.at(-1);
    if (part === "(") stack.push([]);
    else if (part === ")") {
      if (stack.length < 2) return undefined;
      const group = stack.pop();
      stack.at(-1).push({ group });
    } else if (quoted) list.push({ name: part.slice(1, -1).toLowerCase() });
    else if (word) list.push({ name: part.toLowerCase(), word: true });
    else list.push(string || value ? { value: part } : { sign: part });
  }
  return stack.length === 1 ? stack[0].map(joined) : undefined;
}
/** The same node, with the words that belong together as one inside its parentheses. */
const joined = (node) =>
  node.group ? { group: together(node.group.map(joined)) } : node;

const is = (node, ...words) => Boolean(node?.word && words.includes(node.name));

/** `CASE … END` as one part, and `IS [NOT] DISTINCT FROM` as the sign that it stands for. */
function together(nodes) {
  const list = [];
  const cases = [];
  for (let at = 0; at < nodes.length; at++) {
    const not = is(nodes[at + 1], "not") ? 1 : 0;
    if (is(nodes[at], "is") && is(nodes[at + 1 + not], "distinct")) {
      list.push({ sign: not ? "=" : "<>" });
      at += 2 + not;
      continue;
    }
    if (is(nodes[at], "case")) cases.push(list.length);
    list.push(nodes[at]);
    if (is(nodes[at], "end") && cases.length)
      list.push({ inner: list.splice(cases.pop()) });
  }
  return list;
}

/** The parts of a list between the nodes that `isEnd` names. */
function split(nodes, isEnd) {
  const parts = [[]];
  for (const node of nodes)
    if (isEnd(node)) parts.push([]);
    else parts.at(-1).push(node);
  return parts;
}

const isQuery = ([first]) =>
  is(first, "select", "with") || Boolean(first?.group && isQuery(first.group));
/** Each query in parentheses inside these nodes, the outermost ones. */
const queriesIn = (nodes) =>
  nodes.flatMap(({ group, inner }) =>
    group && isQuery(group) ? [group] : queriesIn(group ?? inner ?? []),
  );
const isColumn = (node) => node?.name === "workspace_id";
const names = (nodes, deep) =>
  nodes.some(
    (node) =>
      isColumn(node) ||
      ((node.group ?? node.inner) &&
        (deep || !(node.group && isQuery(node.group))) &&
        names(node.group ?? node.inner, deep)),
  );

/** The words that begin the next part of a query, behind the list of a SELECT. */
const clauses = {
  from: "from",
  where: "where",
  having: "having",
  set: "set",
  group: "rest",
  order: "rest",
  limit: "rest",
  offset: "rest",
  fetch: "rest",
  window: "rest",
  returning: "rest",
};
const joins = ["join", "left", "right", "inner", "outer", "full", "cross"];
/** Words that stand in a condition and name no column. */
const plainWords =
  "and or not is null true false in like between exists as cast collate any all".split(
    " ",
  );

/**
 * The first of the tables in `scoped` whose rows a query takes from every workspace, or undefined. `scoped` holds the
 * tables with a `workspace_id` column.
 */
export function unscopedTable(text, scoped) {
  const read = nodesOf(text);
  if (!read) return undefined;
  const nodes = together(read);
  const short = shortNames(nodes, scoped);
  const isScoped = (table) =>
    table === undefined || scoped.has(table) || short.has(table);

  /** The table of a side that is nothing but the column of the workspace, as `{ table }`, or undefined. */
  function columnOf(side) {
    if (side.length === 1 && side[0].group) return columnOf(side[0].group);
    const cast = side.findIndex(({ sign }) => sign === "::");
    const path = cast < 0 ? side : side.slice(0, cast);
    if (
      !isColumn(path.at(-1)) ||
      path.some(({ name, sign }) => !name && sign !== ".")
    )
      return undefined;
    return { table: path.at(-3)?.name };
  }
  /** Whether a side has the column alone or in a row of values, such as `(workspace_id, id)`. */
  const hasColumn = (side) =>
    Boolean(columnOf(side)) ||
    (side.length === 1 &&
      Boolean(side[0].group) &&
      split(side[0].group, ({ sign }) => sign === ",").some(columnOf));

  /** What one comparison does, or the opposite of it with `not`. */
  function comparison(nodes, not) {
    if (!names(nodes))
      return names(nodes, true) && !tiedOnly(nodes) ? undecided : open;
    const at = nodes.findIndex(
      (node) =>
        ["=", "==", "<>", "!="].includes(node.sign) || is(node, "is", "in"),
    );
    if (at < 0) return undecided;
    const isNot = is(nodes[at], "is") && is(nodes[at + 1], "not");
    const notIn = is(nodes[at], "in") && is(nodes[at - 1], "not");
    const left = nodes.slice(0, notIn ? at - 1 : at);
    const right = nodes.slice(isNot ? at + 2 : at + 1);
    const sides = [left, right].map(columnOf);
    const other = isNot || notIn || ["<>", "!="].includes(nodes[at].sign);
    // A join on the workspace holds the rows of two tables together, and takes those of every workspace. A join with
    // something else, such as a list of the values that the query got, can choose the workspace.
    if (sides.every(Boolean) && sides.every(({ table }) => isScoped(table)))
      return open;
    if (!hasColumn(left) && !hasColumn(right)) return undecided;
    return other === not ? chooses : open;
  }
  /** Whether the queries inside name the workspace only to hold the rows of two tables together. */
  const tiedOnly = (nodes) =>
    queriesIn(nodes).every((query) => {
      const parts = arms(query);
      return parts.every(({ list, conditions, sources }) =>
        names(list) || sources.some(({ query }) => query)
          ? !names(query, true)
          : conditions.every(
              (item) => !names(item, true) || condition(item) === open,
            ),
      );
    });

  /** What a condition does to the rows, or its opposite with `not`. */
  function condition(nodes, not = false) {
    if (nodes.length === 1 && nodes[0].group && !isQuery(nodes[0].group))
      return condition(nodes[0].group, not);
    for (const word of ["or", "and"]) {
      const parts = split(nodes, (node) => is(node, word));
      if (parts.length < 2) continue;
      const each = parts.map((part) => condition(part, not));
      // Each side of an OR must choose the workspace, and one side of an AND is enough. NOT turns the two around.
      if ((word === "or") === not)
        return [chooses, undecided].find((one) => each.includes(one)) ?? open;
      if (each.every((one) => one === open)) return open;
      if (each.some((one, at) => one === open && readsColumn(parts[at])))
        return open;
      return each.every((one) => one === chooses) ? chooses : undecided;
    }
    if (is(nodes[0], "not")) return condition(nodes.slice(1), !not);
    return comparison(nodes, not);
  }
  /** Whether a condition is about the row. Without a column, as in `? IS NULL`, only the values decide it. */
  const readsColumn = (nodes) =>
    nodes.some((node, at) =>
      node.group
        ? !isQuery(node.group) && readsColumn(node.group)
        : node.inner
          ? readsColumn(node.inner)
          : node.name &&
            !(node.word && plainWords.includes(node.name)) &&
            !nodes[at + 1]?.group &&
            !is(nodes[at - 1], "as") &&
            nodes[at - 1]?.sign !== "::",
    );

  /** The tables and queries behind FROM, the condition of each join, and whether one joins by the name of the column. */
  function sourcesOf(nodes) {
    const sources = [];
    const conditions = [];
    let shares = false;
    // `LEFT(name, 1)` is a function.
    const isJoin = (node, at) =>
      node.sign === "," ||
      (is(node, ...joins, "natural") && !nodes[at + 1]?.group);
    for (let at = 0; at < nodes.length; at++) {
      shares ||= is(nodes[at], "natural");
      if (isJoin(nodes[at], at) || is(nodes[at], "only", "lateral")) continue;
      const next = nodes.findIndex(
        (node, place) => place > at && isJoin(node, place),
      );
      const part = nodes.slice(at, next < 0 ? nodes.length : next);
      at += part.length - 1;
      const on = part.findIndex((node) => is(node, "on", "using"));
      const [first] = part;
      if (on > 0 && is(part[on], "on")) conditions.push(part.slice(on + 1));
      if (on > 0 && is(part[on], "using")) shares ||= names(part.slice(on));
      if (first.group && isQuery(first.group))
        sources.push({ query: first.group });
      else if (first.group && is(first.group[0], "values")) sources.push({});
      else if (first.group) {
        const inside = sourcesOf(first.group);
        sources.push(...inside.sources);
        conditions.push(...inside.conditions);
        shares ||= inside.shares;
      } else {
        const path = part.findIndex(
          (node, place) => place % 2 === 1 && node.sign !== ".",
        );
        const table = part[(path < 0 ? part.length : path) - 1];
        sources.push({ table: table?.name });
      }
    }
    return { sources, conditions, shares };
  }

  /** The parts of a query between UNION, INTERSECT and EXCEPT, each with its list, its sources and its conditions. */
  function arms(nodes) {
    const found = [];
    let from = 0;
    let before;
    for (let at = 0; at <= nodes.length; at++) {
      if (at < nodes.length && !is(nodes[at], "union", "intersect", "except"))
        continue;
      const own = nodes.slice(
        is(nodes[from], "all", "distinct") ? from + 1 : from,
        at,
      );
      // The rows behind an EXCEPT come from the part before it, and those of an INTERSECT from both.
      if (
        before === "intersect" ||
        nodes[at]?.name === "intersect" ||
        before === "except"
      )
        found.push({ list: [], sources: [], conditions: [], limited: true });
      else if (own.length === 1 && own[0].group)
        found.push(...arms(own[0].group));
      else found.push(partOf(own));
      before = nodes[at]?.name;
      from = at + 1;
    }
    return found;
  }
  function partOf(nodes) {
    const parts = {
      list: [],
      from: [],
      where: [],
      having: [],
      set: [],
      rest: [],
    };
    let part = "list";
    nodes.forEach((node, at) => {
      const isDelete = is(node, "from") && is(nodes[at - 1], "delete");
      const next =
        node.word &&
        Object.hasOwn(clauses, node.name) &&
        nodes[at - 1]?.sign !== "." &&
        clauses[node.name];
      if (isDelete || (at === 0 && is(node, "update"))) part = "from";
      else if (next) part = next;
      // `DELETE FROM a USING b` names a second table.
      else if (part === "from" && is(node, "using") && !nodes[at + 1]?.group)
        parts.from.push({ sign: "," });
      else parts[part].push(node);
      // `UPDATE a SET … FROM b` too.
      if (next === "from" && !isDelete && parts.from.length)
        parts.from.push({ sign: "," });
    });
    const { sources, conditions, shares } = sourcesOf(parts.from);
    return {
      list: [...parts.list, ...parts.set],
      sources,
      shares,
      conditions: [...conditions, parts.where, parts.having].filter(
        ({ length }) => length,
      ),
    };
  }

  /** The table that a query takes from every workspace, `fine`, or undefined when it reads no table with the column. */
  function judge(nodes, known = new Map(), copies = false) {
    const lists = new Map(known);
    let at = 0;
    if (is(nodes[0], "with")) {
      at = is(nodes[1], "recursive") ? 2 : 1;
      while (nodes[at]?.name) {
        const { name } = nodes[at];
        const body = nodes.findIndex(
          (node, place) => place > at && is(node, "as"),
        );
        const place = nodes.findIndex(
          ({ group }, index) => index > body && group,
        );
        if (body < 0 || place < 0) return fine;
        // A query that reads itself goes on from the rows that its first part chose.
        lists.set(name, fine);
        lists.set(name, judge(nodes[place].group, lists));
        at = place + 1;
        if (nodes[at]?.sign !== ",") break;
        at++;
      }
    }
    const main = nodes.slice(at);
    const found = is(main[0], "insert", "replace")
      ? judgeInsert(main, lists)
      : first(arms(main).map((arm) => judgeArm(arm, lists, copies)));
    return found ?? first(lists.values());
  }
  /** The first table among these answers, or `fine` when one of them is. */
  function first(answers) {
    const all = [...answers];
    return all.find((one) => typeof one === "string") ?? all.find(Boolean);
  }
  /** An INSERT of values needs no look: the database refuses a row without its workspace. One can also copy rows. */
  function judgeInsert(nodes, lists) {
    const conflict = nodes.findIndex(
      (node, at) => is(node, "on") && is(nodes[at + 1], "conflict"),
    );
    const own = conflict < 0 ? nodes : nodes.slice(0, conflict);
    const at = own.findIndex((node) => is(node, "select", "with"));
    return at < 0
      ? first(queriesIn(own).map((query) => judge(query, lists, true)))
      : judge(own.slice(at), lists, true);
  }
  function judgeArm(
    { list, sources, shares, conditions, limited },
    lists,
    copies,
  ) {
    // A copy that gives each row its own workspace again mixes nothing.
    if (limited || (copies && sources.length && names(list))) return fine;
    const does = conditions.map((item) => condition(item));
    const reads = sources.some(
      ({ table, query }) => query || lists.has(table) || scoped.has(table),
    );
    if (does.includes(chooses) || (reads && does.includes(undecided)))
      return fine;
    const answers = sources.map(({ table, query }) =>
      query
        ? judge(query, lists)
        : lists.has(table)
          ? lists.get(table)
          : scoped.has(table)
            ? table
            : undefined,
    );
    const others = sources.some(({ table }) => !scoped.has(table));
    if (answers.includes(fine) || (shares && others)) return fine;
    const inside = [...list, ...conditions.flat()];
    return (
      first(answers) ??
      first(queriesIn(inside).map((query) => judge(query, lists)))
    );
  }

  const isRead = is(
    nodes[0],
    "select",
    "with",
    "update",
    "delete",
    "insert",
    "replace",
  );
  if (!isRead && !(nodes[0]?.group && isQuery(nodes))) return undefined;
  const answer = first(
    split(nodes, ({ sign }) => sign === ";")
      .filter(({ length }) => length)
      .map((statement) => judge(statement)),
  );
  return typeof answer === "string" ? answer : undefined;
}

/** The names that a query gives to the tables in `scoped`, anywhere in it. */
function shortNames(nodes, scoped, found = new Set()) {
  nodes.forEach((node, at) => {
    if (node.group || node.inner)
      shortNames(node.group ?? node.inner, scoped, found);
    const next = nodes[at + (is(nodes[at + 1], "as") ? 2 : 1)];
    if (scoped.has(node.name) && next?.name) found.add(next.name);
  });
  return found;
}
