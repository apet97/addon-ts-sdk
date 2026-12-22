const loads: (() => Promise<unknown>)[] = [];

/**
 * Load a module on its first use and keep it. Each `import()` of a loaded module asks the loader again. With a loader
 * for TypeScript on Node 22, each question goes to another thread and back, which takes about 3 ms, and the kit needs
 * some modules for each request. After a load that failed or gave nothing, the next use tries again.
 */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  const use = () =>
    (loaded ??= load().then(
      (module) => {
        if (module === undefined) loaded = undefined;
        return module;
      },
      (error: unknown) => {
        loaded = undefined;
        throw error;
      },
    ));
  loads.push(use);
  return use;
}

/** Load now what the kit loads on first use, as far as its parts are imported. */
export const loadAll = () => Promise.allSettled(loads.map((load) => load()));
