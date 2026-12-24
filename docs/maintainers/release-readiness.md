# Release Readiness

This maintainer record owns exact published versions, release procedures and evidence receipts. A receipt proves only the source SHA and the environment that it names. `CHANGELOG.md` owns the change list of each release.

## Published versions

The current release candidate is:

- `@apet97/clockify-addon-sdk@2.0.0`
- `create-clockify-addon@2.0.0`

The latest registry publication remains 1.3.1 until the 2.0.0 publish receipt is recorded below. Version 1.4.0 was prepared but never published.

Install the SDK with `npm install @apet97/clockify-addon-sdk` or create a project with `npm create clockify-addon@latest`. npm versions are immutable: each release needs a new version and explicit npm-owner approval for that exact publish attempt.

## Documentation-only maintenance boundary

When a documentation-only pass keeps the published versions, run:

```bash
npm run ci:verify
npm run verify:schema-live
```

Do not run `npm run release:verify` for it: its `release:dry-run` step rejects published versions. Documentation verification creates no release candidate, registry receipt, authenticated Clockify receipt or Marketplace submission evidence.

## Future release checklist

Run these commands from the repository root:

```bash
npm ci
npm run local:setup
npm run release:preflight
npm run release:verify
```

- `release:preflight` reads both package versions and fails unless the configured registry has neither. It also fails when `CHANGELOG.md` has breaking changes and a version stays on the line of the last release, and when the range of the SDK that the creator writes into each project does not accept the SDK's version. The last check is for `@apet97/clockify115-sdk` and `@apet97/clockify115-testkit`: it fails when npm has no version in the range that the creator writes for them (`clockifyRanges` in `create-clockify-addon/src/project.mjs`), because `npm install` would then fail in each new project. Run it immediately before you publish. It fails fast, so an accidental reused version fails before the long gates. It needs the network, and is not part of `ci:verify` or `release:verify`.
- `release:verify` runs `ci:verify` (public API snapshot check included), `verify:schema-live` and the publish dry runs. `verify:schema-live` reads Clockify's live schema endpoint, so keep it out of deterministic CI. Dry runs upload nothing.
- Run `release:verify` only for unpublished workspace versions. After publication, `release:dry-run` fails at npm's immutable-version check. Use `verify:registry` instead.
- A release with a change under `src/**` since the last live receipt needs a new one (install, component authentication, webhook delivery, uninstall cleanup) before it counts as Marketplace-proven. A documentation-only release can stay registry-only and reuse the last live receipt.

The dry-run publish commands of the two packages:

```bash
npm publish --dry-run -w @apet97/clockify-addon-sdk --access public
npm publish --dry-run -w create-clockify-addon --access public
```

## Publish boundary

Before you publish a new version, confirm:

- The working tree is clean after `npm run release:verify`.
- `CHANGELOG.md` has the version and its date in place of `Unreleased`. From then on `distribution-docs.test.ts` names
  each page that still says that the version is not on npm. The READMEs and the skill go into the packages, so remove
  the notes before you publish.
- `addon-sdk/public-api.snapshot.md` matches the built declarations.
- `npm whoami` identifies the intended owner account, and that owner has given explicit npm-owner
  approval for the exact package name, version, and publish command.
- The new versions do not already exist in the npm registry.
- The person publishing understands that the SDK supports ESM and CommonJS consumers while the
  creator's programmatic export is ESM-only.
- A fresh authenticated developer-workspace pass has accepted the generated manifest and exercised
  installation, component authentication, webhook delivery, and uninstall cleanup before any
  Marketplace-readiness claim.

Publish the packages that have a new version in this order, because generated projects depend on all four. Go on only after the upload before it succeeds, and do not retry a package whose publish succeeded:

1. `@apet97/clockify115-sdk`, from `clockify-ts-sdk`
2. `@apet97/clockify115-testkit`, from `clockify-ts-sdk`. On 2026-12-22 it is not on npm, and `clockify-ts-sdk` has no release workflow for it. Publish it from the root of that checkout with `npm publish -w @apet97/clockify115-testkit --access public --no-provenance`: npm makes the provenance that its manifest asks for only in CI.
3. `@apet97/clockify-addon-sdk`
4. `create-clockify-addon`

`release:preflight` fails until npm has the first two in the ranges that the creator writes. When one of them goes to a new release line, change `clockifyRanges` before you publish the creator.

After publishing, test both registry artifacts from a temporary consumer outside this repository:

```bash
npm run verify:registry
```

`verify:registry` reads the versions from both manifests and checks registry visibility up to seven times, five seconds apart. It lists only the package versions still absent. An HTTP error, timeout, abort, invalid JSON or malformed metadata fails at once. Then it:

- imports the SDK from ESM, CommonJS and TypeScript, and imports the creator API
- runs the installed creator's help command
- starts one project from a request and one from the shape `team-report` with the version-pinned `npm create`. The second must resolve the exact SDK version and pass its `verify:fast` and its `test`, which installs the add-on, opens its pages and removes it.

It removes its temporary files. A dry-run publish is not registry installation proof.

## Expected package shape

The dry-run package of the SDK holds npm's `package.json` and `dist`, `docs`, `schemas/clockify-manifests`, `helper-operations.json`, `THIRD_PARTY_NOTICES.md`, `LICENSE` and `README.md`. That of the creator holds `package.json`, `bin`, `shapes`, `src` (with the programmatic declaration), `addon.spec.schema.json`, `skill`, `LICENSE` and `README.md`. Neither holds `node_modules`, `coverage`, tarballs, workspace root files or proof artifacts.

## Final-SHA manual checkpoint

On 2026-07-12, an authenticated Firefox developer-workspace pass at runtime commit `e74e1f7c1b307791b485f0a25b10a0df0fe7e725` accepted a packed Node all-features scaffold. It delivered `INSTALLED` and a `NEW_TIME_ENTRY` webhook, rendered the signed component with the exact developer parent origin, and delivered `DELETED` on uninstall. The disposable two-hour entry, installation, tunnel, server, proxy and files were removed. The route and status receipt is in [Marketplace coverage](marketplace-coverage.md). It proves that runtime SHA only, not a Marketplace submission.

## Release evidence

Each release below passed `release:verify` before publication, was published SDK first, and then passed `verify:registry`. Dependency audits reported zero vulnerabilities where recorded, and the production dependency tree is `jose` alone (1.2.0 receipt). The receipts of 1.0.3 to 1.3.0 record that no Git tag or Marketplace submission was created. Schema 1.7 is unsupported.

| Version | Source commit                              | SDK CI run (Node 22.13.0 and 24.x)                                                                                                                                         | Tests passed    | Authenticated workspace pass                                          |
| ------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------------------------------------- |
| 1.3.1   | `7864b479cb69dc3e5d54191f9f59a28c85bf618b` | [`34031203378`](https://github.com/apet97/addon-ts-sdk/actions/runs/34031203378); Workers [`34031203392`](https://github.com/apet97/addon-ts-sdk/actions/runs/34031203392) | 599 in 50 files | No                                                                    |
| 1.3.0   | `64e668afd7bf330be4908c58d8671bdd27951608` | [`31325254062`](https://github.com/apet97/addon-ts-sdk/actions/runs/31325254062); Workers [`31325254066`](https://github.com/apet97/addon-ts-sdk/actions/runs/31325254066) | 572 in 50 files | No                                                                    |
| 1.2.0   | `f067e5b73be0c903abcf516e1da91e95d395def9` | [`31215466365`](https://github.com/apet97/addon-ts-sdk/actions/runs/31215466365)                                                                                           | 528             | Yes, after release                                                    |
| 1.1.0   | `919639e1c0b7f4bcb4d85a0b32fb37ba4c4b81d7` | [`31204639564`](https://github.com/apet97/addon-ts-sdk/actions/runs/31204639564)                                                                                           | 480             | Yes, before release                                                   |
| 1.0.5   | `d46723956b9b5ff7fb5587bdc03fc8858c90113f` | [`29324693717`](https://github.com/apet97/addon-ts-sdk/actions/runs/29324693717)                                                                                           | 435 in 46 files | No                                                                    |
| 1.0.4   | `0e2fde5a49e8d6860961339b7945ba6d2a177c07` | `29305622131`                                                                                                                                                              | 335 in 39 files | No                                                                    |
| 1.0.3   | `303f9c6a732707b572f418b592e75575811a7447` | `29299563485`                                                                                                                                                              | 316 in 39 files | Yes, with the published tarballs ([receipt](marketplace-coverage.md)) |

Coverage (statements, branches, functions, lines) was 97.66%, 94.9%, 99.17%, 98.67% for 1.3.1 and 97.63%, 94.73%, 98.75%, 98.65% for 1.3.0. The 1.3.0 and 1.3.1 receipts name no live lifecycle check: the 1.2.0 receipt is the latest one.

### Authenticated passes of 1.2.0 and 1.1.0

The 1.2.0 runtime change merged at `85bffc9790afd1eb19b56feeb0536fec6cee4f5f` and passed [run `31214619268`](https://github.com/apet97/addon-ts-sdk/actions/runs/31214619268). The version bump `f067e5b73be0c903abcf516e1da91e95d395def9` then passed the run in the table.

- **1.2.0** (after publication): a temporary add-on from the published `create-clockify-addon@1.2.0`, exposed through a `cloudflared` tunnel. It was installed on `https://developer.clockify.me` with all seven time-entry webhook events of schema 1.6 (Clockify has no read or list webhook event). API-driven time-entry CRUD verified `INSTALLED`, `DELETED`, the signed component and five webhooks (`NEW_TIME_ENTRY`, `TIME_ENTRY_UPDATED`, `TIME_ENTRY_DELETED`, `NEW_TIMER_STARTED`, `TIMER_STOPPED`), each with signature check, constant-time token comparison and `204`. `TIME_ENTRY_SPLIT` and `TIME_ENTRY_RESTORED` were not exercised: neither has a discoverable public REST endpoint, so they need a UI action.
- **1.1.0** (before publication): a `cloudflared` pass with an unpublished tarball scaffold accepted the manifest and, as the publisher confirmed, exercised installation, component authentication, webhook delivery and uninstall cleanup.

The 1.1.0 pass also added vendored schema `1.6` with provenance. Against vendored `1.5` it adds only the webhook `TIME_OFF_REQUEST_STARTED` and the component type `timeentries.action.uiblocks`. The unsupported-version probe moved to `1.7` (live endpoint: HTTP 400).

### Registry digests

**1.3.1**

- `@apet97/clockify-addon-sdk@1.3.1`: SHA-1 `337fe45f49d056ca2291603e1d8bdfc3b520f4c0`; SHA-512
  `sha512-8f4/JT1vjASicAGAFZS7eg5f6rX3xfScQi1GhRXNC8ENPfZ1S7kEoal7Qy6IQy2Nm3fny0B1td2ZTof2HXB03A==`
- `create-clockify-addon@1.3.1`: SHA-1 `f26e6e6e4f05bd7d9ac8d38cd3620234c656b87d`; SHA-512
  `sha512-VVpUQ6xLX/z+4zrGsPjwQ7IRt5GrAmyVSX0CZIZGTtvGPAyJaVz03rup+/TPS5my5nDgz/Q25giQNy8zp7NUfg==`

**1.3.0**

- `@apet97/clockify-addon-sdk@1.3.0`: SHA-1 `eebed77d7cd6e133c8fb73f85dc205ab2ae05162`; SHA-512
  `sha512-zgGcpwJmt9BXNEjpywLrqarN0yKBOEewxjlsl/temvvPCJB8RLV5RVN41MVjZH0jQ6/JjWjV3O9ZJ9RjjfEcKw==`
- `create-clockify-addon@1.3.0`: SHA-1 `67cf6cb7f892275938bde6e5fe80835718fdd35f`; SHA-512
  `sha512-VxztQmpskL0cbN/ggqO2nrRzh8vGW+75ijJsYLpMmqT0BKTNAjgepFrjq8Qfo4YiLXZaQz+/aiAqLp4zYzzWqA==`

**1.2.0**

- `@apet97/clockify-addon-sdk@1.2.0`: SHA-1 `244e416522ec7501092633f96696012e6b785061`; SHA-512
  `sha512-V2OXR6dzKdTfBwOWaHV77gxh8rcKczQf4cyz/1oQQeuPG/8R0LcT8/pIKiMs+/avMsfY5aJptEF5fqHU6afuZg==`
- `create-clockify-addon@1.2.0`: SHA-1 `8967649c7f4c626e14a838bcd8e1681f81a2ecc6`; SHA-512
  `sha512-IklYGgmeMJlq698lwBdsSBpCmu/Zsw7jBhUQNmBhmrQzYUzfWdaL1mlDXerg9u3Xl9SK0rrpycUnw7rWTDXLyg==`

**1.1.0**

- `@apet97/clockify-addon-sdk@1.1.0`: SHA-1 `7069765c3299de3154aadf100e9253a91ad6c7d7`; SHA-512
  `sha512-d68r8kdrq0XlQBThR/Ugzia6XUlIO/2y+tQFphPxYy/nO0VIslqDZNXHoN7bgBVdgHH+WAa8OvzIO93yg4L4QA==`
- `create-clockify-addon@1.1.0`: SHA-1 `789af5419ac8444f49d368de8ac88d874351c830`; SHA-512
  `sha512-jlriOSmcDnGKGsDNK3NZOfK2cLQE7ShkH38l0IW4ldcVANiKM+CmlypJnGzzfjf9N8cQOnXiamkwAXO8KBvscA==`

**1.0.5**

- `@apet97/clockify-addon-sdk@1.0.5`: SHA-1 `853a6701dfc53df18fa9086f04c08d5fda6904f8`; SHA-512
  `sha512-CeWpMkPPDvke9hGYc211Hol3l4tbTgBkK7OR/QPgYUitffLLBisEsZ0dbvL8e7L/4kcY4U5+gm7MSSd2ZxTB0Q==`
- `create-clockify-addon@1.0.5`: SHA-1 `770f864ba8ed67d2954cd486ec4231c474d41e63`; SHA-512
  `sha512-gNaRwuek8M+sH0XI4fwwUcdXvNiqffmjOtCud8E8FvosIy0pgdkZfrs2JSOyFRPvArtoH+3YhG4kPRl404NDVQ==`

**1.0.4**

- `@apet97/clockify-addon-sdk@1.0.4`: SHA-1 `3442f2cf37f1d058fba8f82ad051227f90647e0a`
- `create-clockify-addon@1.0.4`: SHA-1 `879475363645aaa534a60630285d6af3b8f378ee`

**1.0.3**

- `@apet97/clockify-addon-sdk@1.0.3`: SHA-1 `933248cf9f3b4cfc3b66391a61615dcd3518591b`
- `create-clockify-addon@1.0.3`: SHA-1 `c18c65a9ffcd4fc1003b86cfb7fd0d6d5c1531b7`
