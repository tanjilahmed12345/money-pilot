/**
 * Error thrown by the client API layer for any non-2xx response. Carries the HTTP status so
 * callers (the store's mutate helper) can tell a duplicate (409) from a missing row (404),
 * a rate limit (429) or a server fault (5xx). Network failures are plain TypeErrors and have
 * no status.
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message || `API error ${status}`);
    this.name = "ApiError";
    this.status = status;
  }
}

/** HTTP status of a thrown value, or undefined for network / non-HTTP failures. */
export function errorStatus(err: unknown): number | undefined {
  return err instanceof ApiError ? err.status : undefined;
}
