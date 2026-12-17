import { brandClass } from "./brand";

/** A storage failure the SDK describes itself, such as stored credentials that the configured codec cannot read. */
export class AddonStorageError extends Error {
  static {
    brandClass(this, "AddonStorageError");
  }

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AddonStorageError";
  }
}

export class ValidationException extends Error {
  static {
    brandClass(this, "ValidationException");
  }

  constructor(message: string) {
    super(message);
    this.name = "ValidationException";
  }
}

export class IllegalArgumentException extends Error {
  static {
    brandClass(this, "IllegalArgumentException");
  }

  constructor(message: string) {
    super(message);
    this.name = "IllegalArgumentException";
  }
}

export function isAddonInputError(
  error: unknown,
): error is ValidationException | IllegalArgumentException {
  return error instanceof ValidationException || error instanceof IllegalArgumentException;
}
