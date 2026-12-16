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

export function singleStatement(text: string, dialect?: SqlDialect): string {
  if (text.includes("\0")) throw new Error("SQL must not contain NUL.");
  const pg = dialect === "postgres";
  if (!text.includes(";") && (!pg || !text.includes("?")) && /^\s*\w/.test(text)) return text;
  let phase: "empty" | "statement" | "ended" = "empty";
  let output = "";
  let start = 0;
  let param = 0;
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (text.startsWith("--", i)) {
      const end = text.slice(i).search(pg ? /[\r\n]/ : /\n/);
      i = end < 0 ? text.length : i + end;
    } else if (text.startsWith("/*", i)) {
      i = endOfComment(text, i, pg || !dialect);
    } else if (ch === ";") {
      if (phase === "statement") phase = "ended";
      i++;
    } else {
      if (phase === "ended") throw new Error("Use one SQL statement per SqlStatement.");
      phase = "statement";
      if (ch === "'" || ch === '"' || (!pg && (ch === "[" || ch === "`"))) {
        const escape =
          ch === "'" &&
          (pg || !dialect) &&
          /(?:^|[^a-z0-9_$])e$/i.test(text.slice(Math.max(0, i - 2), i));
        i = endOfQuote(text, i, escape);
      } else if (ch === "$" && (pg || !dialect) && !/[\w$]/.test(text[i - 1] ?? "")) {
        const tag = /^\$(?:[a-z_]\w*)?\$/i.exec(text.slice(i))?.[0];
        if (!tag) {
          i++;
          continue;
        }
        const end = text.indexOf(tag, i + tag.length);
        if (end < 0) throw new Error("Unterminated SQL dollar quote.");
        i = end + tag.length;
      } else {
        if (pg && ch === "?") {
          output += text.slice(start, i) + "$" + ++param;
          start = i + 1;
        }
        i++;
      }
    }
  }
  if (phase === "empty") throw new Error("Expected one SQL statement.");
  return output + text.slice(start);
}
