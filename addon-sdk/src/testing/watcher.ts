import type { CompiledAddon } from "../define";

/**
 * `create-clockify-addon --ready` runs the tests of a project to see what its own run of the add-on did not show. It
 * puts this object into each of their processes before a test starts. Nothing else sets it.
 */
interface TestWatcher {
  /** Watch what an add-on does in this twin. The result takes the add-on and gives the one to start there. */
  twin(clock: object): (addon: CompiledAddon) => CompiledAddon;
  /** Take the reasons that a suite gives for writes that no run makes. */
  untried(writes: Readonly<Record<string, string>>): void;
}
const WATCHER = Symbol.for("clockify-addon-sdk.watcher");
const current = () => (globalThis as { [WATCHER]?: TestWatcher })[WATCHER];

/** Let the watcher see a new twin. Without a watcher the add-on stays as it is. */
export function watchTwin(clock: object): (addon: CompiledAddon) => CompiledAddon {
  return current()?.twin(clock) ?? ((addon) => addon);
}

/** Pass the `untriedWrites` of a suite on to the watcher. */
export function watchUntried(writes: Readonly<Record<string, string>>): void {
  current()?.untried(writes);
}
