/** Match the same SDK class in both module formats without branding consumer subclasses as peers. */
export function brandClass(type: { prototype: object }, name: string): void {
  const tag = Symbol.for("@apet97/clockify-addon-sdk/" + name);
  Object.defineProperty(type.prototype, tag, { value: true });
  Object.defineProperty(type, Symbol.hasInstance, {
    value(this: typeof type, value: unknown) {
      return this === type
        ? Object.getPrototypeOf(Object(value))?.[tag] === true
        : Function.prototype[Symbol.hasInstance].call(this, value);
    },
  });
}
