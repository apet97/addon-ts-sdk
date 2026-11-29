export function hasAsciiControl(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function isCanonicalRequestPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !/[\\?# ]/.test(path) &&
    !hasAsciiControl(path) &&
    !/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path) &&
    new URL(path, "http://localhost").pathname === path
  );
}
