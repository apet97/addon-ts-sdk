import type { AddonInstance } from "../define";
import { compilePathPattern } from "../shared/path";
import type { InvariantEmulator } from "./invariants";

/**
 * Let a step's call fail when no route of the add-on takes it. The add-on answers 404 there, and a step that does not
 * look at the answer would pass although it did nothing. `app` is undefined while the add-on is down.
 */
export function onlyDeclaredRoutes(
  clock: InvariantEmulator,
  pages: readonly { readonly method: "GET" | "POST"; readonly path: string }[],
  app: () => AddonInstance | undefined,
) {
  const check = (method: "GET" | "POST", called: string) => {
    const { pathname } = new URL(called, "https://addon.invalid");
    const path = pathname.replace(/(?<=.)\/$/, "");
    const routes = app()?.getRegisteredRequests();
    if (
      !routes ||
      routes.some(
        (route) =>
          route.method === method &&
          (route.path === path || compilePathPattern(route.path)?.match(path)),
      )
    )
      return;
    const own = pages.filter((page) => page.method === method).map((page) => page.path);
    const [one, all] =
      method === "POST" ? ["action", "actions"] : ["page or view", "pages and views"];
    throw new TypeError(
      `${method} ${path} is no ${one} of the add-on. Its ${all}: ${own.join(", ") || "none"}.`,
    );
  };
  const { sendComponent, sendFromComponent } = clock;
  clock.sendComponent = async (path, options) => {
    if (path !== undefined) check("GET", path);
    return sendComponent(path, options);
  };
  clock.sendFromComponent = async (path, options) => {
    check(options?.method ?? "GET", path);
    return sendFromComponent(path, options);
  };
}
