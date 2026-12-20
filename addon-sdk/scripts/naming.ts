function capitalize(value: string): string {
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function normalizeUppercaseOnlyValue(value: string): string {
  return value.toUpperCase() === value ? value.toLowerCase() : value;
}

export function toMethodName(value: string): string {
  const parts: string[] = [];
  for (const segment of value.split(/[.\-_]/)) {
    const normalized = normalizeUppercaseOnlyValue(segment);
    const words = normalized.split(/(?=\p{Lu})/u);
    if (/^\p{Lu}/u.test(normalized)) words.unshift("");
    for (const word of words) parts.push(word.toLowerCase());
  }
  if (parts.length <= 1) return normalizeUppercaseOnlyValue(value);
  return parts[0].toLowerCase() + parts.slice(1).map(capitalize).join("");
}

export function toClassName(value: string): string {
  return capitalize(toMethodName(value));
}
