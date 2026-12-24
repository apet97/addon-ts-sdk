# Installation and Storage

`INSTALLED` creates the server-side installation record that every later privileged action uses. The lifecycle JWT proves the sender. The payload supplies the installation and webhook credentials. Verify before you store, and store before you return success.

Clockify refuses the new installation token with 401 and code 4017 until the add-on has answered `INSTALLED`, and accepts it 1 to 2 ms after the answer. A handler that calls Clockify fails, and Clockify does not install the add-on. Answer first and do the work afterwards. With `defineAddon`, `onInstalled: { start: "<job>" }` starts a job that waits until the token works, and starts it again after a failed run.

Clockify sends lifecycle callbacks as `POST` requests with an `X-Addon-Lifecycle-Token` header.

| Event       | Body                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `INSTALLED` | `workspaceId`, `addonId`, `addonUserId`, `asUser`, `apiUrl`, `authToken` and optional per-route webhook tokens |
| `DELETED`   | `workspaceId`, `addonId`, `asUser`. No `installedAt` or other installation generation.                         |

## Verification

`verifyClockifyLifecycleRequest()` and `withClockifyInstalledLifecycleRequest()` do not require `exp` in the header JWT by default. An expired supplied `exp` fails. Pass `{ requireExpiration: true }` to require it. The installed wrapper also matches the body's workspace and add-on IDs to the signed claims before your code gets `authToken`.

## The stored record

`ClockifyInstallationContext` is the complete storage shape:

- `workspaceId`, `addonId`, `addonUserId`, `asUser`
- payload `apiUrl`, installation `authToken`, optional signed `backendUrl`
- `installedAt`, which your application assigns
- optional `webhooks`, each with path, `webhookType` and `authToken`

## Store it

Save the payload, with its `apiUrl`, and the signed `backendUrl` in one atomic write. The encryption wrapper encrypts the credentials before that write.

```typescript
const installationStore = wrapClockifyInstallationStoreWithEncryption(
  durableStore,
  codec,
);

addon.registerVerifiedInstalledLifecycle(
  "/lifecycle/installed",
  { parser },
  async (_request, payload, claims) => {
    await installationStore.save({
      ...payload,
      backendUrl: claims.backendUrl,
      installedAt: Date.now(),
    });
    return { status: 204 };
  },
);
```

Assign `installedAt` once, after verification. A durable store must keep the SDK generation rules: an older save never replaces a newer generation, and a qualified delete compares the generation atomically. In production, keep the records encrypted with managed keys: wrap the durable store. `InMemoryClockifyInstallationStore` is only for tests and single-process development.

For a later job, load the decrypted record by both IDs. `ClockifyAddonClient.fromInstallation(record)` uses its token and signed base. A record without `backendUrl` needs a verified URL before you can create a client.

## Encryption

`wrapClockifyInstallationStoreWithEncryption()` encrypts the installation credential and every webhook credential.

- A corrupt record loads as `null`, like no installation, so the caller fails closed. A third `onDecodeError` argument reports it without changing what `load()` returns. Alert on it without logging ciphertext or credentials.
- The AES-GCM codec writes `enc:v2` envelopes. Additional authenticated data binds each credential to the installation metadata and its field.
- `enc:v1` envelopes stay readable with their key. Save the decrypted record again to upgrade it.
- **A new key for a `/define` add-on:** never replace `ADDON_KEY` alone. The add-on then reads no installation: each webhook answers 401, each job fails, and the first of them logs `Cannot read the stored credentials of workspace …`. The start logs nothing, and `/healthz` and the pages still answer 200, because a page calls Clockify with the token of its viewer. Nothing is lost: put the old key back and it works again. Change the key in this order:
  1. Make a key with `openssl rand -base64 32` and keep it in your secret store.
  2. Stop the old processes, because they cannot read what the new key saves. Start with the old key in `ADDON_KEY` and the new one in `ADDON_KEY_NEW`. On Workers, `wrangler secret put ADDON_KEY_NEW` does this.
  3. The start saves every installation token, webhook token and `ctx.secrets` value with the new key. Then the log says `Each stored token and secret has the new key now`. If it names a workspace instead, neither key opens its values.
  4. Put the new key in `ADDON_KEY`, then remove `ADDON_KEY_NEW`.
- After step 4, links that `ctx.links` signed with the old key stop. Page links last 7 days if you give no `expiresIn`, so wait that long if people still use them. Feed links do not expire: their users need new ones. A backup from before the change needs the old key.
- **With a codec of your own,** pass `createRotatingClockifyTokenCodec(newCodec, oldCodec)` in step 2 and `newCodec` alone in step 4. An add-on without `defineAddon` must save each installation again itself.

Never put credentials into component HTML, browser storage, logs or error messages. Before `onError` sees a request, the SDK redacts `authToken`, `x-addon-token`, `clockify-signature` and similar fields, removes raw bytes and replaces unstructured bodies. It cannot redact what your code logs directly:

```typescript
// WRONG — logs the raw authToken and every webhooks[].authToken:
console.log(request.body);

// RIGHT — logs the same request with known secret fields replaced:
import { redactAddonRequest } from "@apet97/clockify-addon-sdk";
console.log(redactAddonRequest(request));
```

## Delete it

| Result    | Meaning                                                                            |
| --------- | ---------------------------------------------------------------------------------- |
| `deleted` | The matching record was removed                                                    |
| `missing` | No record matched. Cleanup stays idempotent.                                       |
| `stale`   | Your `installedAt` did not match the current generation, so the newer record stays |

A delete with `installedAt` is generation-qualified. A delete without it removes the record of the workspace and add-on unconditionally. The `DELETED` payload has no generation, so its fields cannot separate a late uninstall from a newer reinstall. Do not invent an `installedAt`. Use a trusted correlation of your own if you have one.

On PostgreSQL, a delete locks the installation's job leases first, then its job subjects, as job writes do. It waits for a write in progress and does not deadlock with it. If PostgreSQL still ends the delete for a deadlock or serialization conflict, the store runs it again, at most 3 times in all.

## Failure behavior

- Missing, duplicate, invalid, expired or context-mismatched lifecycle credentials get `401`.
- A generated project without its database does not start on Node, and answers `503` in a Worker, unless ephemeral storage is on.
- With a store, the deletion handler deletes the record, then awaits your optional `onDeleted`.
- A failed save or a handler exception gives `500`. Never return `204` before the save commits.

## Prove it

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/request-verification.test.ts tests/installation-store.test.ts
```

In an integration environment, prove these three facts. The database holds no plain installation or webhook token. A stale qualified delete keeps the newer record. `INSTALLED` succeeds only after the durable write.

## Reference

- [How an add-on works: storage lifecycle](../how-an-addon-works.md#storage-lifecycle)
- [Secure server recipe](../../addon-sdk/docs/secure-server-recipe.md)
- [Installation-store contract](../../addon-sdk/src/clockify/clockify-installation-store.ts)
- [Lifecycle payloads and matching](../../addon-sdk/src/clockify/clockify-lifecycle.ts)
- [Lifecycle request wrappers](../../addon-sdk/src/clockify/clockify-request-handlers.ts)
