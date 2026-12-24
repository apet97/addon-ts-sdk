/**
 * The collections of `clockify_addon_data` that belong to the kit. Each name has a slash, and `ctx.storage` refuses such a
 * name, so an add-on cannot read or overwrite them. The kit reaches them with `kit.own`.
 */
export const KIT_COLLECTIONS = {
  /** A webhook that arrived while another one about the same record ran, until it has run too. */
  deliveries: "kit/deliveries",
  /** The present credential of each feed link. */
  feedLinks: "kit/feed-links",
  /** The last revocation of the page links of a subject. */
  pageLinks: "kit/page-links",
  /** Until when one process has the install migrations of an installation. */
  migrations: "kit/migrations",
  /** How far the hourly correction of a projection came, by the name of the projection. */
  projections: "kit/projections",
  /** The encrypted values of `ctx.secrets`. */
  secrets: "kit/secrets",
  /** The `UnfinishedSetup` of an installation, by the name of the job. */
  setup: "kit/setup",
  /** The settings whose unfit saved value the owner of the add-on has heard of. */
  unfitSettings: "kit/unfit-settings",
} as const;
