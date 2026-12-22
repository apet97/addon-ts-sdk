import type { AddonJobs } from "@apet97/clockify-addon-sdk/define";
import type { JobRow } from "@apet97/clockify-addon-sdk/jobs";
import type { EntryBody } from "./clockify.js";
import type { SourceKind } from "./source.js";

/**
 * The sends of one source account are rows of one job subject, `import:<source>:<account>`. The SDK's `processRow`
 * sends each row key at most once and keeps its outcome until uninstall, so a second migration of the same account
 * sees what the first one wrote. The import and the final check both run on that subject.
 */
export function importSubject(migration: {
  readonly source: SourceKind;
  readonly accountId: string;
}): string {
  return `import:${migration.source}:${migration.accountId}`;
}

export type RowKind = "entry" | "project";

export function rowKey(kind: RowKind, sourceId: string): string {
  return `${kind}:${sourceId}`;
}

/** What a row's marker records: the migration that sent it, the source payload hash and what was sent. */
export interface Marker {
  readonly migrationId: string;
  /** The start of the migration that sent it. */
  readonly start?: number;
  readonly hash: string;
  /** The entry that was sent, for the read-back. */
  readonly body?: EntryBody;
  /** The project name that was sent, for the read-back. */
  readonly name?: string;
}

export function marker(value: Marker): string {
  return JSON.stringify(value);
}

export function markerOf(text: string): Marker {
  return JSON.parse(text) as Marker;
}

/** The SDK row outcome of one source row, as the plan reads it. */
export interface Receipt {
  readonly state: JobRow["status"];
  readonly hash: string;
  readonly migrationId: string;
  readonly targetId?: string;
}

const PAGE = 1_000;

/** Every row outcome of one kind of a source account, by source ID. */
export async function receiptsOf(
  jobs: Pick<AddonJobs, "rows">,
  migration: { readonly source: SourceKind; readonly accountId: string },
  kind: RowKind,
): Promise<Map<string, Receipt>> {
  const subject = importSubject(migration);
  const prefix = rowKey(kind, "");
  const found = new Map<string, Receipt>();
  for (let after: string | undefined; ;) {
    const page = await jobs.rows(subject, {
      ...(after && { after }),
      limit: PAGE,
    });
    for (const row of page) {
      if (!row.rowKey.startsWith(prefix)) continue;
      const { hash, migrationId } = markerOf(row.marker);
      found.set(row.rowKey.slice(prefix.length), {
        state: row.status,
        hash,
        migrationId,
        ...(row.status === "created" && { targetId: row.targetId }),
      });
    }
    if (page.length < PAGE) return found;
    after = page.at(-1)!.rowKey;
  }
}
