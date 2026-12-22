import assert from "node:assert/strict";
import { test } from "node:test";
import { storeSnapshot } from "../src/lib/store.js";

type Storage = Parameters<typeof storeSnapshot>[0];
type Snapshot = Parameters<typeof storeSnapshot>[2];

test("a snapshot is stored in the chunks that its entries need, and no empty one", async () => {
  for (const [entries, chunks] of [
    [0, []],
    [3, ["m1/00000"]],
  ] as const) {
    const stored: string[] = [];
    const storage = {
      put: (_: string, key: string) => {
        stored.push(key);
        return Promise.resolve(1);
      },
    } as unknown as Storage;
    const snapshot = {
      entries: Array.from({ length: entries }, (_, n) => ({ id: String(n) })),
      skipped: [],
    } as unknown as Snapshot;
    assert.equal(
      (await storeSnapshot(storage, "m1", snapshot)).chunks,
      chunks.length,
    );
    assert.deepEqual(stored, [...chunks, "m1/meta"]);
  }
});
