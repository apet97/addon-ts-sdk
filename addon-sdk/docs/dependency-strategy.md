# Dependency Strategy

The package ships ESM and CommonJS entry points. The `verify:dist` gate imports both built formats and runs a copy of the README quick start. A dependency upgrade must keep both formats. You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

## Published dependency boundary

`jose` is the one direct runtime dependency. `ajv` and `ajv-draft-04` are development dependencies only.

- Code generation uses AJV Draft-04 and AJV standalone output to create the committed validators for schema 1.2-1.6.
- Runtime manifest validation imports these static validators. It does not import an AJV compiler, call `eval` or `Function`, or generate code at request time. Thus it works in Workers that forbid string code generation.
- Do not describe the package as loading AJV at runtime.
- Do not add `ajv` or `ajv-draft-04` as direct dependencies without a deliberate review.

## `jose`

SDK 1.x uses `jose@6` and keeps CommonJS support. `jose@6` is ESM-only (`"type": "module"` with no `require` export condition).

- In files that also build to CommonJS, never import `jose` statically. Use `await import("jose")` in the signing and verification paths.
- Remove this rule only if the package drops its CommonJS build, or raises its minimum Node version with explicit owner approval.
- The public SDK does not expose `jose`'s removed `KeyLike` type. Use `ClockifyCryptoKey`, `ClockifyPublicKeyInput` and `ClockifyPrivateKeyInput`.

`npm run verify:package-consumer` installs the packed SDK into runtime and TypeScript ESM and CJS consumers, and runs signing and verification.

## Build and test tooling

The toolchain tracks current major versions when they keep the SDK runtime contract.

- TypeScript 6 emits the ESM and CJS declarations. The emit configs set `rootDir: "./src"`. The CJS build uses `module` and `moduleResolution: "Node16"` to avoid the deprecated Node10 resolution.
- Vitest 4 runs the tests. `npm run test:coverage` uses the V8 coverage provider with text and JSON summary reporters.
- Vite 8 powers Vitest and needs Node 22.12+ in the Node 22 line.
- ESLint 10 needs Node 22.13. This is the `engines` value of the root and both package manifests, and the oldest version in CI. Do not raise it without a support-policy review.
- TypeScript stays on major 6 and `@types/node` on major 22 until you review their compatibility lanes. Dependabot groups routine tooling updates as minor and patch changes, and ignores these two new majors.

## Optional peers

| Peer                      | Range                 | Needed for                                                                                                                                                                                              |
| ------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@apet97/clockify115-sdk` | `>=0.15.0 <2.0.0`     | The entity client, the operation catalog and the webhook codecs. Strict TypeScript consumers of `/clockify115`, `/define`, `/runtime/node`, `/runtime/worker` and `/testing` also use its declarations. |
| `pg`                      | `^8.11.0`             | A Node runtime that creates a pool from a database URL. `/stores/postgres` accepts an injected pool through a structural interface.                                                                     |
| `express`                 | `^4.17.0 \|\| ^5.0.0` | The thin Express adapter. The SDK test fixture runs on Express 5.                                                                                                                                       |

Every entry point loads at run time without the Clockify client. The SQL store, jobs and component UI entry points need neither `@apet97/clockify115-sdk` nor `pg`. An import of a runtime entry point alone does not load the Clockify client or the PostgreSQL driver.
