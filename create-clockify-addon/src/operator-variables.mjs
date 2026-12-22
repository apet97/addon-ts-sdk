import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** Variables that say where the process runs, not how an operator set up the add-on. */
const notOperators = new Set(["NODE_ENV", "NO_COLOR", "HOME", "PATH", "TZ"]);
const malformed = "not a valid value";

/**
 * Record each environment variable that the project's own code reads, from now on. Call it before the add-on is
 * imported. `withMalformed(name, act)` runs `act` while the variable holds a value that no address, number or key has.
 */
export function watchOperatorVariables(directory) {
  const source = join(directory, "src") + sep;
  const places = [source, pathToFileURL(source).href];
  const names = new Set();
  const original = process.env;
  process.env = new Proxy(original, {
    get(target, name) {
      if (typeof name === "string" && !names.has(name)) {
        const { stack = "" } = new Error();
        // Frame 1 is this trap, frame 2 the code that reads the variable.
        const reader = stack.split("\n")[2] ?? "";
        if (
          !notOperators.has(name) &&
          places.some((place) => reader.includes(place))
        )
          names.add(name);
      }
      return target[name];
    },
  });
  return {
    names,
    async withMalformed(name, act) {
      const before = original[name];
      original[name] = malformed;
      try {
        return await act();
      } finally {
        if (before === undefined) delete original[name];
        else original[name] = before;
      }
    },
  };
}
