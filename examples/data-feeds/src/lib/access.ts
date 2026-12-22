import { iterPages } from "@apet97/clockify115-sdk/iter";

const ADMIN_ROLES = new Set(["WORKSPACE_OWN", "WORKSPACE_ADMIN"]);

type ListUsers = (request: {
  readonly "include-roles": boolean;
  readonly status?: "ACTIVE";
  readonly page?: number;
  readonly "page-size"?: number;
}) => PromiseLike<
  readonly {
    readonly id?: string;
    readonly status?: string;
    readonly roles?: unknown;
  }[]
>;

/**
 * Whether a user is still an active admin or owner of the workspace. A feed serves nothing otherwise, so it never
 * shows more than the admin who defined it could see today. A workspace with more users than the pages read counts
 * as no access, never as access.
 */
export async function ownerHasAccess(listUsers: ListUsers, owner: string) {
  for await (const page of iterPages(
    (request: Parameters<ListUsers>[0]) => listUsers(request),
    { "include-roles": true, status: "ACTIVE" },
    { pageSize: 200, maxPages: 50 },
  ))
    for (const user of page.items) {
      if (user.id !== owner) continue;
      const roles = Array.isArray(user.roles) ? user.roles : [];
      return (
        user.status === "ACTIVE" &&
        roles.some((binding: unknown) =>
          ADMIN_ROLES.has(String((binding as { role?: unknown } | null)?.role)),
        )
      );
    }
  return false;
}
