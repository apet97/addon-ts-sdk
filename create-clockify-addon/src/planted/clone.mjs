// Also copied beside runtime.mjs, so it imports nothing.
const lastClone = new WeakMap();

/**
 * A clone to read or to send, while somebody still needs the original. On Node before 22.21 and on 24.0 to 24.4, the
 * original loses its body when the clone is garbage-collected, and its next use throws "Body has already been
 * consumed". So the original keeps its last clone, which is the one that such a Node watches.
 */
export function cloneOf(original) {
  const clone = original.clone();
  lastClone.set(original, clone);
  return clone;
}
