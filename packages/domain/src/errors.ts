/**
 * Base class for every rule the domain refuses to break. The `code` is stable
 * and machine-readable, so outer layers can map it to the API error shape
 * `{ error: { code, message, details } }` without parsing messages.
 */
export abstract class DomainError extends Error {
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
