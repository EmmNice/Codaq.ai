export type ModelErrorKind =
  | "rate_limited"
  | "quota_exhausted"
  | "overloaded"
  | "unavailable"
  | "denied"
  | "invalid_request"
  | "timeout"
  | "provider_error"
  | "aborted"
  | "unknown";

const RETRYABLE: ReadonlySet<ModelErrorKind> = new Set(["rate_limited", "overloaded", "timeout", "provider_error"]);

/**
 * A failed model call, classified the same way for every provider. `name` stays the provider's
 * error name, because existing callers still decide on it.
 */
export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly retryable: boolean;

  constructor(kind: ModelErrorKind, cause: unknown) {
    const source = cause as { name?: string; message?: string };
    super(source?.message ?? String(cause), { cause });
    this.name = source?.name ?? "Error";
    this.kind = kind;
    this.retryable = RETRYABLE.has(kind);
  }
}
