import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";

export const STANDARD = ["Billable-Review", "Overtime", "On-call", "Travel"];

type Tag = { id: string; name: string; archived?: boolean };
type TagClient = {
  list(request: PaginatedRequest): Promise<Tag[]>;
  create(request: { name: string }): Promise<Tag>;
  update(request: {
    tagId: string;
    name: string;
    archived: boolean;
  }): Promise<Tag>;
};

const PASSES = 5;
const normal = (name: string) => name.trim().toLowerCase();
const running = new Map<string, Promise<unknown>>();

/** Names from the extra-tags setting: comma-separated, blanks ignored. */
export const extraTags = (value: unknown) =>
  String(value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

/** Make sure each tag exists and is active, one run at a time per workspace. */
export function ensureTags(
  workspaceId: string,
  tags: TagClient,
  names: string[],
) {
  const wanted = new Map<string, string>();
  for (const name of names.map((item) => item.trim()).filter(Boolean))
    if (!wanted.has(normal(name))) wanted.set(normal(name), name);
  const todo = async () => {
    const byName = new Map<string, Tag>();
    for await (const { items } of iterPages(
      (page: PaginatedRequest) => tags.list({ ...page }),
      {},
      { pageSize: 50, maxPages: 1000 },
    ))
      for (const tag of items) byName.set(normal(tag.name), tag);
    return [...wanted]
      .map(([key, name]) => ({ name, tag: byName.get(key) }))
      .filter(({ tag }) => !tag || tag.archived);
  };
  // A write answered 429 or 5xx may have been applied (AM-4), so it is never resent as such. Each
  // pass reads the tags again and writes only what is still missing or archived.
  const job = async () => {
    let left = await todo();
    for (let pass = 1; left.length && pass <= PASSES; pass++) {
      for (const { name, tag } of left)
        await writeOnce(() =>
          tag
            ? tags.update({ tagId: tag.id, name: tag.name, archived: false })
            : tags.create({ name }),
        );
      left = await todo();
    }
    if (left.length) throw new Error(`${left.length} tags are still missing.`);
  };
  const next = (running.get(workspaceId) ?? Promise.resolve()).then(job, job);
  running.set(
    workspaceId,
    next.catch(() => undefined),
  );
  return next;
}
