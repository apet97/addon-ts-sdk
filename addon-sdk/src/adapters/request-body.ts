export function parseRequestBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
