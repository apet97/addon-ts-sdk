# Security Policy

## Report a vulnerability

Do not put Clockify tokens, webhook signatures, workspace data, private keys or a working exploit in a public issue. Report the vulnerability privately through the GitHub security contact of the repository owner.

Include the affected npm version or commit, the runtime, a minimal reproduction, the impact and any known mitigation. Supported published code is the current npm `latest` release. `main` can contain unreleased changes.

## Application security remains application-owned

The SDK provides fail-closed request verification, encrypted installation-store contracts, bounded request adapters, hardened response helpers and static manifest validation. These controls do not make an add-on secure by themselves. Your application owns TLS, durable encrypted storage, access control, secret rotation, retention, dependency review, monitoring, incident response and a privacy policy.

- Keep installation and webhook credentials on the server.
- Never log tokens, signatures, private keys or outbound query strings.
- Configure exact public and iframe parent origins.
- Resolve Clockify hosts from the verified installation context.
- Replace local ephemeral stores before production.

## Security guidance

- [Secure server recipe](addon-sdk/docs/secure-server-recipe.md)
- [Token and environment validation](addon-sdk/docs/token-validation.md)
- [Installation and storage](docs/guides/installation-and-storage.md)
- [Components and UI](docs/guides/components-and-ui.md)
- [Webhooks and idempotency](docs/guides/webhooks-and-idempotency.md)
- [Calling Clockify](docs/guides/calling-clockify.md)
- [Deployment and operations](docs/guides/deployment-and-operations.md)

A passed gate, audit or validation is evidence for that check only. It does not prove that an application, deployment, dependency set or Marketplace installation is secure.
