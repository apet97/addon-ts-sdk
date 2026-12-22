# Adversarial Review: Design Choices and Deviations

Deliberate TypeScript design choices of the Java port. Read it before a parity change that could blur an intentional adaptation.

1. **Monorepo.** A monorepo gives root-level validation scripts and governance targets. The primary code stays in `addon-sdk`.
2. **Type-state builders.** TypeScript uses type-state interfaces for the step builder: the compiler forces the required setters in order, and `.build()` validates missing inputs at run time.
3. **`jose` for JWT.** It is light, native to Node and Web environments and needs no complex cryptographic configuration. It verifies RS256 tokens in line with the JJWT configuration of Java.
4. **Exact routing, 404 and 405.** An unknown path returns 404 Not Found. When the exact path exists for another method, the router returns 405 Method Not Allowed with an `Allow` header. Unknown paths and wrong methods are not equivalent.
5. **Manifest serialization.** Plain objects serialize with `JSON.stringify()`. Serialized state uses no private class properties, because `JSON.stringify()` omits them.
