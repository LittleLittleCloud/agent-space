export type ErrorCode =
  | "not_found"
  | "forbidden"
  | "invalid_input"
  | "conflict"
  | "space_required"
  | "nothing_to_undo"
  | "payload_too_large"
  | "unsupported_media_type"
  | "quota_exceeded"
  | "rate_limited"
  /** The space owner's credit is used up: paid usage (app runs) waits until they have more. */
  | "credit_exhausted"
  /** The space owner's plan does not allow it, or not any more this month. */
  | "plan_limit"
  /** The target exists but cannot answer right now (e.g. a machine is offline). */
  | "unavailable";

/** An expected failure surfaced to agents (as an MCP tool error) and to the web API. */
export class SpaceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details ?? {}) } };
  }

  get httpStatus(): 400 | 402 | 403 | 404 | 409 | 413 | 415 | 429 | 503 {
    switch (this.code) {
      case "not_found":
        return 404;
      case "forbidden":
        return 403;
      case "conflict":
        return 409;
      case "payload_too_large":
      case "quota_exceeded":
        return 413;
      case "unsupported_media_type":
        return 415;
      case "rate_limited":
        return 429;
      case "credit_exhausted":
      case "plan_limit":
        return 402;
      case "unavailable":
        return 503;
      default:
        return 400;
    }
  }
}
