/** The records of a CSV text, or the row where a quoted field does not close. */
export type ParsedCsv =
  | { readonly ok: true; readonly records: readonly (readonly string[])[] }
  | { readonly ok: false; readonly openRow: number };

/** Read comma-separated records as RFC 4180 writes them. Record N is row N of a spreadsheet; a blank line stays a record. */
export function parseCsv(text: string): ParsedCsv {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let openRow = 0;
  for (let at = text.startsWith("\uFEFF") ? 1 : 0; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[at + 1] === '"') field += text[++at];
      else quoted = false;
    } else if (char === '"' && field === "") {
      quoted = true;
      openRow = records.length + 1;
    } else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += char;
  }
  if (quoted) return { ok: false, openRow };
  if (field !== "" || record.length > 0) records.push([...record, field]);
  return { ok: true, records };
}
