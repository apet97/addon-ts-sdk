import type { Operation } from "@apet97/clockify115-sdk/operations";
import { once } from "../shared/once";

export const loadOperations = /* @__PURE__ */ once(
  () => import("@apet97/clockify115-sdk/operations"),
);

/** The path of an operation as a pattern for the end of a URL's path. Its groups have the names of the path parameters. */
export const pathOf = ({ path }: Pick<Operation, "path">): RegExp =>
  new RegExp(`${path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`);

/** The Clockify operation that a request is. A path with a word there goes before one with a parameter. */
export async function operationAt(
  method: string,
  pathname: string,
): Promise<Operation | undefined> {
  const { operations } = await loadOperations();
  const parameters = ({ path }: Operation) => path.split("{").length;
  return [...operations().values()]
    .filter((operation) => operation.method === method && pathOf(operation).test(pathname))
    .sort((a, b) => parameters(a) - parameters(b))[0];
}
