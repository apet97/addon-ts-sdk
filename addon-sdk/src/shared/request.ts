export interface AddonRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly query?: URLSearchParams;
  readonly body?: unknown;
  readonly rawBody?: Uint8Array;
  /** The `:name` segments of the matched route path, percent-decoded. Empty for a route without them. */
  readonly params?: Readonly<Record<string, string>>;
}
