import { brandClass } from "./brand";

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
