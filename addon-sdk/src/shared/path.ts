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

const PARAMETER = /^:([A-Za-z_][A-Za-z0-9_]*)$/;

/** The names of the `:name` segments of a route path, in order. */
export function pathParameterNames(path: string): string[] {
  return path
    .split("/")
    .map((segment) => PARAMETER.exec(segment)?.[1])
    .filter((name): name is string => name !== undefined);
}

/** The route path with each `:name` segment written as `:`, so two routes of the same shape compare equal. */
export function pathShape(path: string): string {
  return path
    .split("/")
    .map((segment) => (PARAMETER.test(segment) ? ":" : segment))
    .join("/");
}

export interface PathPattern {
  readonly path: string;
  readonly names: readonly string[];
  match(path: string): Readonly<Record<string, string>> | undefined;
}

/**
 * Compile a route path with `:name` segments, such as `/api/sweeps/:jobId`. Each parameter matches one
 * non-empty segment, percent-decoded. Returns undefined for a path without parameters.
 */
export function compilePathPattern(path: string): PathPattern | undefined {
  const segments = path.split("/");
  const names = pathParameterNames(path);
  if (!names.length) return undefined;
  if (new Set(names).size !== names.length)
    throw new TypeError(`Route ${path} names a path parameter twice.`);
  return {
    path,
    names,
    match(candidate) {
      const parts = candidate.split("/");
      if (parts.length !== segments.length) return undefined;
      const params: Record<string, string> = {};
      for (let index = 0; index < parts.length; index++) {
        const name = PARAMETER.exec(segments[index])?.[1];
        if (name === undefined) {
          if (parts[index] !== segments[index]) return undefined;
          continue;
        }
        let value: string;
        try {
          value = decodeURIComponent(parts[index]);
        } catch {
          return undefined;
        }
        if (!value) return undefined;
        params[name] = value;
      }
      return Object.freeze(params);
    },
  };
}
