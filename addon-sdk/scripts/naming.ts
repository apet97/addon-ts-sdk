export function capitalize(value: string): string {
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
  let result = parts[0].toLowerCase();
  for (let i = 1; i < parts.length; i++) result += capitalize(parts[i]);
  return result;
}

export function toClassName(value: string): string {
  return capitalize(toMethodName(value));
}
