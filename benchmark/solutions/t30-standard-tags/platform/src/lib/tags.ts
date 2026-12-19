import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { retrying } from "./retry.js";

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
  const job = async () => {
    const byName = new Map<string, Tag>();
    for await (const { items } of iterPages(
      (page: PaginatedRequest) =>
        retrying(() => tags.list({ ...page }), { repeatable: true }),
      {},
      { pageSize: 50, maxPages: 1000 },
    ))
      for (const tag of items) byName.set(normal(tag.name), tag);
    for (const name of names.map((item) => item.trim()).filter(Boolean)) {
      const tag = byName.get(normal(name));
      if (tag && !tag.archived) continue;
      if (tag) {
        await retrying(() =>
          tags.update({ tagId: tag.id, name: tag.name, archived: false }),
        );
        tag.archived = false;
        continue;
      }
      byName.set(normal(name), await retrying(() => tags.create({ name })));
    }
  };
  const next = (running.get(workspaceId) ?? Promise.resolve()).then(job, job);
  running.set(
    workspaceId,
    next.catch(() => undefined),
  );
  return next;
}
