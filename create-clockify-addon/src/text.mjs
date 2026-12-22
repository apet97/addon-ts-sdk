import { createHash } from "node:crypto";
import { format } from "prettier";

const formattable = /\.(?:mjs|ts|json|md)$/;

/** A file as the generator writes it, in the default format of Prettier. */
export async function formatted(name, source) {
  return formattable.test(name) ? format(source, { filepath: name }) : source;
}

/**
 * A text without the choices that Prettier leaves to a project or keeps from the source: line endings, line
 * width, quotes and expanded objects. A text that Prettier cannot parse stands for itself.
 */
export async function unstyled(name, text) {
  const lines = text.replaceAll("\r\n", "\n");
  if (!formattable.test(name)) return lines;
  const options = {
    filepath: name,
    printWidth: Infinity,
    objectWrap: "collapse",
    quoteProps: "consistent",
    proseWrap: "never",
  };
  return format(lines, options).catch(() => lines);
}

/** Whether two texts of a file are equal but for their format. */
export async function sameText(name, one, other) {
  return (
    one === other ||
    (await unstyled(name, one)) === (await unstyled(name, other))
  );
}

/** The first five names of a list, and how many more there are. */
export function listed(names) {
  const named = names.slice(0, 5);
  const rest = names.length - named.length;
  return named.join(", ") + (rest ? ` and ${rest} more` : "");
}

/** A number with its noun, as in "1 handler" and "2 handlers". */
export const counted = (count, noun) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export function digest(text) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The digest of a file. A change of its format alone does not change it. */
export async function fingerprint(name, text) {
  return digest(await unstyled(name, text));
}
