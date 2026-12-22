import { resolve, sep } from "node:path";

/** The parsed type declarations of packages, for each copy of TypeScript that a project brings. */
const registries = new WeakMap();

/**
 * A compiler host for a program over one project. The programs of a process share the parsed type declarations of
 * packages and of TypeScript's library, because most of the time of a check goes into parsing them. TypeScript's own
 * registry shares a file only between options that parse it alike. It parses the file again when its text changed. The
 * text decides, not the time of the file: npm gives each file of a package the same time.
 *
 * The files of the project itself are never shared.
 */
export function compilerHost(ts, directory, options) {
  if (!registries.has(ts))
    registries.set(
      ts,
      ts.createDocumentRegistry(ts.sys.useCaseSensitiveFileNames),
    );
  const registry = registries.get(ts);
  const own = resolve(directory) + sep;
  const ofPackage = (name) =>
    /\.d\.[cm]?ts$/.test(name) &&
    (name.includes("/node_modules/") || !resolve(name).startsWith(own));
  const host = ts.createCompilerHost(options);
  const { getSourceFile } = host;
  host.getSourceFile = (name, parse, ...rest) => {
    const text = ofPackage(name) ? host.readFile(name) : undefined;
    return text === undefined
      ? getSourceFile(name, parse, ...rest)
      : registry.acquireDocument(
          name,
          options,
          ts.ScriptSnapshot.fromString(text),
          text,
          undefined,
          parse,
        );
  };
  return host;
}
