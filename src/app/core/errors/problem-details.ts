/**
 * RFC 9457, as the platform sends it. `title` and `detail` are the backend's
 * words and are shown as sent (spec §6). `code`, `correlationId` and `traceId`
 * are not the RFC's but `Common.Web`'s.
 */
export interface ProblemDetails {
  readonly type?: string;
  readonly title?: string;
  readonly status?: number;
  readonly detail?: string;
  /** The stable identifier to switch on, since `detail` is prose (`client-architecture.md` §5). */
  readonly code?: string;
  /** Read from here and never from `X-Correlation-Id` (`client-architecture.md` §10). */
  readonly correlationId?: string;
  readonly traceId?: string;
  /** On a validation problem only, keyed by field (`ValidationExceptionHandler.cs`). */
  readonly errors?: Readonly<Record<string, readonly string[]>>;
}

/**
 * The problem in an error's body, or an empty one. A `responseType: 'text'` request
 * keeps the body as the string it arrived in, so a string is parsed first.
 */
export function readProblemDetails(body: unknown): ProblemDetails {
  let read = body;
  if (typeof body === 'string') {
    try {
      read = JSON.parse(body);
    } catch {
      return {};
    }
  }
  return isProblemDetails(read) ? read : {};
}

export function isProblemDetails(body: unknown): body is ProblemDetails {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}
