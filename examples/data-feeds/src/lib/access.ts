import { isWorkspaceAdmin, listAll } from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";

/**
 * Whether a user is still an active admin or owner of the workspace. A feed serves nothing otherwise, so it never
 * shows more than the admin who defined it could see today.
 */
export async function ownerHasAccess(
  clockify: Pick<Context["links.feed"]["clockify"], "users">,
  owner: string,
): Promise<boolean> {
  const active = await listAll(clockify.users.list, {
    "include-roles": true,
    status: "ACTIVE",
  });
  const person = active.find(({ id }) => id === owner);
  return person !== undefined && isWorkspaceAdmin(person);
}
