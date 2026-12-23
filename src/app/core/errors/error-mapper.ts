import { HttpErrorResponse } from '@angular/common/http';
import { ProblemDetails, isProblemDetails } from './problem-details';

/**
 * Spec §6's kinds, and three more for the 409s the backend tells apart
 * (`client-architecture.md` §5). Whatever the kind, a `title` and `detail` the
 * backend sent are shown as sent.
 */
export type ErrorKind =
  | 'validation'
  | 'banner'
  | 'signIn'
  | 'forbidden'
  | 'alreadyCommitted'
  | 'inProgress'
  | 'concurrencyConflict'
  | 'idReused'
  | 'rule'
  | 'rateLimited'
  | 'unavailable'
  | 'retry';

export interface DisplayError {
  readonly kind: ErrorKind;
  readonly title: string;
  readonly detail: string | null;
  /** 400 only, keyed exactly as the backend keyed it. */
  readonly fields?: Readonly<Record<string, readonly string[]>>;
  readonly retryAfterSeconds?: number;
  /**
   * True when the countdown is this client's guess rather than the gateway's
   * number. The banner says so: a countdown presented as fact when it is a
   * fallback is a lie the user cannot detect.
   */
  readonly retryAfterIsFallback?: boolean;
  readonly correlationId?: string;
  /** 422 only: which rule refused it, for a page that answers one of them itself. */
  readonly code?: string;
  /** 403 only. Taken from the route's metadata, never from the response. */
  readonly permission?: string;
}

/**
 * For a 429 with no readable `Retry-After`. The gateway's limiters always send
 * one, and `client-architecture.md` §10 lists what can still keep it from here.
 * A minute, because that is what their budgets are counted over.
 */
export const RATE_LIMIT_FALLBACK_SECONDS = 60;

/**
 * The `code` of each 409 `Common.Web` answers (`client-architecture.md` §5).
 * `command.id_reused` is not `alreadyCommitted`: the id's earlier command
 * committed, and this one was refused without running (backend ADR-057).
 */
const CONFLICT_KINDS: Readonly<Record<string, ErrorKind>> = {
  'request.in_progress': 'inProgress',
  'command.already_committed': 'alreadyCommitted',
  'request.concurrency_conflict': 'concurrencyConflict',
  'command.id_reused': 'idReused',
};

export function mapError(
  error: unknown,
  context?: { readonly permission?: string },
): DisplayError {
  if (!(error instanceof HttpErrorResponse)) {
    // A failed sign-in is mapped here too, and `WebAuthStrategy.signIn()` can
    // reject with a bare string, from angular-oauth2-oidc's
    // `loadDiscoveryDocument()`: there is no status or body to read.
    return { kind: 'retry', title: '', detail: null };
  }

  const body: ProblemDetails = isProblemDetails(error.error) ? error.error : {};
  const title = body.title ?? '';
  const detail = body.detail ?? null;
  const correlationId = body.correlationId;

  const base = { title, detail, correlationId } as const;

  switch (error.status) {
    case 400:
      return body.errors
        ? { ...base, kind: 'validation', fields: body.errors }
        : { ...base, kind: 'banner' };

    case 401:
      // The caller invokes AuthService.signIn() and replays. Nothing is
      // decided here, because only the caller knows what to replay.
      return { ...base, kind: 'signIn' };

    case 403:
      // The permission comes from the route's own metadata. A hidden button
      // and a refused call are two different facts (spec §4.3), and the
      // response deliberately does not name a permission — echoing one would
      // be the backend describing its own policy to an unauthorised caller.
      return { ...base, kind: 'forbidden', permission: context?.permission };

    case 404:
      return { ...base, kind: 'banner' };

    case 409:
      // By `code` and never by `detail`, which is prose and may be reworded. An
      // absent or unknown code takes the kind that forbids a retry, since a
      // wrong retry can place a second order (`client-architecture.md` §5). Own
      // keys only: a plain index answers `constructor` or `__proto__` with what
      // the object literal inherits, which is not a kind.
      return {
        ...base,
        kind:
          body.code !== undefined && Object.hasOwn(CONFLICT_KINDS, body.code)
            ? CONFLICT_KINDS[body.code]
            : 'alreadyCommitted',
      };

    case 422:
      return { ...base, kind: 'rule', code: body.code };

    case 429: {
      // An empty header is tested for before it is parsed, because `Number('')`
      // is 0 and would say to retry at once. HTTP also allows a date here; the
      // gateway sends only seconds, so a date falls back as any other text does.
      const header = error.headers?.get('Retry-After');
      const trimmed = header?.trim();
      const parsed = trimmed ? Number(trimmed) : Number.NaN;
      const readable = Number.isFinite(parsed) && parsed >= 0;

      return {
        ...base,
        kind: 'rateLimited',
        retryAfterSeconds: readable ? parsed : RATE_LIMIT_FALLBACK_SECONDS,
        retryAfterIsFallback: !readable,
      };
    }

    case 503:
      return { ...base, kind: 'unavailable' };

    default:
      // Every other 5xx, the 504 a backend host answers at its deadline
      // included (backend ADR-066), and status 0: a network failure, a timeout
      // or a CORS rejection, which has no body and so no correlation id. A
      // command keeps its id after any of them, so the user's retry is the same
      // idempotent request (`client-architecture.md` §20).
      return { ...base, kind: 'retry' };
  }
}
