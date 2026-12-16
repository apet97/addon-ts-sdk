import { brandClass } from "../shared/brand";
import { hasAsciiControl, isCanonicalRequestPath } from "../shared/path";

export class InvalidRequestTargetError extends Error {
  static {
    brandClass(this, "InvalidRequestTargetError");
  }

  constructor(readonly requestTarget: string) {
    super("Request target must be an origin-form path starting with '/'.");
    this.name = "InvalidRequestTargetError";
  }
}

export function parseHttpRequestTarget(requestTarget: string | undefined): URL {
  const target = requestTarget || "";

  if (
    !isCanonicalRequestPath(target.split("?", 1)[0]) ||
    target.includes("#") ||
    hasAsciiControl(target)
  ) {
    throw new InvalidRequestTargetError(target);
  }
  return new URL(`http://localhost${target}`);
}
