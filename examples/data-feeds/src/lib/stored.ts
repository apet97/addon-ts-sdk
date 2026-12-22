import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";

/** Every value of a collection in the add-on's storage. The storage gives one page at a time. */
export async function stored<T>(
  storage: WorkspaceData,
  collection: string,
): Promise<T[]> {
  const all: T[] = [];
  let after: string | undefined;
  do {
    const page = await storage.list<T>(collection, { after });
    all.push(...page.items.map(({ value }) => value));
    after = page.next;
  } while (after);
  return all;
}
