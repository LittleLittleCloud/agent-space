export type ErrorCode =
  | "not_found"
  | "forbidden"
  | "invalid_input"
  | "conflict"
  | "space_required"
  | "nothing_to_undo"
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

  get httpStatus(): 400 | 403 | 404 | 409 | 503 {
    switch (this.code) {
      case "not_found":
        return 404;
      case "forbidden":
        return 403;
      case "conflict":
        return 409;
      case "unavailable":
        return 503;
      default:
        return 400;
    }
  }
}
