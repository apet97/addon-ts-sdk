import type { SqlDialect } from "./sql";

function endOfQuote(text: string, start: number, escape: boolean) {
  const quote = text[start];
  const end = quote === "[" ? "]" : quote;
  for (let i = start + 1; i < text.length; i++) {
    if (escape && text[i] === "\\") i++;
    else if (text[i] === end) {
      if (end !== "]" && text[i + 1] === end) i++;
      else return i + 1;
    }
  }
  throw new Error("Unterminated SQL quote.");
}

function endOfComment(text: string, start: number, nested: boolean) {
  let depth = 1;
  for (let i = start + 2; i < text.length; i++) {
    if (text.startsWith("*/", i)) {
      if (--depth === 0) return i + 2;
      i++;
    } else if (nested && text.startsWith("/*", i)) {
      depth++;
      i++;
    }
  }
  return text.length;
}

interface Part {
  readonly kind: "space" | "quote" | "other";
  readonly text: string;
  readonly start: number;
}

/** The parts of a statement: a white space character or a comment, a quoted text, or one other character. */
function* partsOf(text: string, dialect?: SqlDialect): Generator<Part> {
  const pg = dialect === "postgres";
  for (let start = 0; start < text.length;) {
    const ch = text[start];
    let kind: Part["kind"] = "other";
    let end = start + 1;
    if (/\s/.test(ch)) kind = "space";
    else if (text.startsWith("--", start)) {
      const length = text.slice(start).search(pg ? /[\r\n]/ : /\n/);
      kind = "space";
      end = length < 0 ? text.length : start + length;
    } else if (text.startsWith("/*", start)) {
      kind = "space";
      end = endOfComment(text, start, pg || !dialect);
    } else if (ch === "'" || ch === '"' || (!pg && (ch === "[" || ch === "`"))) {
      const escape =
        ch === "'" &&
        (pg || !dialect) &&
        /(?:^|[^a-z0-9_$])e$/i.test(text.slice(Math.max(0, start - 2), start));
      kind = "quote";
      end = endOfQuote(text, start, escape);
    } else if (ch === "$" && (pg || !dialect) && !/[\w$]/.test(text[start - 1] ?? "")) {
      const tag = /^\$(?:[a-z_]\w*)?\$/i.exec(text.slice(start))?.[0];
      if (tag) {
        const close = text.indexOf(tag, start + tag.length);
        if (close < 0) throw new Error("Unterminated SQL dollar quote.");
        kind = "quote";
        end = close + tag.length;
      }
    }
    yield { kind, text: text.slice(start, end), start };
    start = end;
  }
}

export function singleStatement(text: string, dialect?: SqlDialect): string {
  if (text.includes("\0")) throw new Error("SQL must not contain NUL.");
  const pg = dialect === "postgres";
  if (!text.includes(";") && (!pg || !text.includes("?")) && /^\s*\w/.test(text)) return text;
  let phase: "empty" | "statement" | "ended" = "empty";
  let output = "";
  let copied = 0;
  let param = 0;
  for (const part of partsOf(text, dialect)) {
    if (part.kind === "space") continue;
    if (part.text === ";") {
      if (phase === "statement") phase = "ended";
      continue;
    }
    if (phase === "ended") throw new Error("Use one SQL statement per SqlStatement.");
    phase = "statement";
    if (pg && part.text === "?") {
      output += text.slice(copied, part.start) + "$" + ++param;
      copied = part.start + 1;
    }
  }
  if (phase === "empty") throw new Error("Expected one SQL statement.");
  return output + text.slice(copied);
}

/**
 * The text of one statement without its layout. White space and comments count as one space, and as nothing beside a
 * bracket or a comma. The last semicolon does not count. A quoted text stays as it is. White space beside an operator
 * counts, because PostgreSQL reads `=-` and `= -` differently.
 */
export function withoutLayout(text: string, dialect: SqlDialect): string {
  let output = "";
  let space = false;
  let tight = true;
  for (const part of partsOf(text, dialect)) {
    if (part.kind === "space") space = true;
    if (part.kind === "space" || part.text === ";") continue;
    const punctuation = /^[(),]$/.test(part.text);
    output += (space && !tight && !punctuation ? " " : "") + part.text;
    tight = punctuation;
    space = false;
  }
  return output;
}
