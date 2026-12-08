import { WritableSignal } from '@angular/core';
import { AuthService } from '@core/auth/auth.service';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitView } from '@core/errors/rate-limit';

/** What was refused with a 401, and how the page that sent it sends it again. */
export interface Refused {
  /** Which of the page's actions this is, where one page holds several to a replay each. */
  readonly key?: string;
  /** Where the 401's banner stands. */
  readonly error: WritableSignal<DisplayError | null>;
  /** Whether what was refused is still what the page would send. */
  readonly still: () => boolean;
  /** Sends it again, and says whether a request went out. */
  readonly send: () => boolean;
  /** What to show once signed in with nothing sent; null where the page already says it. */
  readonly unsent: () => DisplayError | null;
}

/**
 * Spec §6's 401 row: sign in, then send what was refused again, once
 * (`docs/client-architecture.md` §22). On the web the replay is never reached,
 * because `signIn()` is a redirect the page does not survive (spec §4.1); the
 * native strategy returns with the page still standing (spec §4.2).
 */
export class ReplayOnce {
  /**
   * The keys whose one replay is out or used. A 401 answered by a sign-in
   * answered by another 401 is a loop, not a replay.
   */
  private readonly spent = new Set<string>();

  constructor(
    private readonly auth: AuthService,
    private readonly rateLimit: RateLimitView,
  ) {}

  /** The next 401 may be replayed: a send got through, or the page holds a new entry. */
  rearm(key = ''): void {
    this.spent.delete(key);
  }

  rearmAll(): void {
    this.spent.clear();
  }

  signInAndReplay({ key = '', error, still, send, unsent }: Refused): void {
    const refused = this.subject();

    this.auth.signIn().then(
      () => {
        // The same command under anybody else is a different one, which they
        // never asked for; with nobody refused there is no one to hold it to.
        if (refused === null || this.subject() !== refused || !still()) return;

        // A window that opened meanwhile would refuse it, so the replay stays owed.
        const blocked = this.rateLimit.blocked();
        if (!blocked && this.replay(key, send)) return;

        // Signed in with nothing sent: the 401's banner is no longer true. An
        // open window's own countdown takes its place.
        if (error()?.kind === 'signIn') error.set(blocked ? null : unsent());
      },
      // `unknown`: `signIn()` can reject with a bare string when discovery fails.
      (failure: unknown) => error.set(mapError(failure)),
    );
  }

  /**
   * Read when the sign-in resolves, not when the 401 landed: two 401s pending
   * at once would both find the bound unspent. Spent before the send, so a
   * reply that re-arms it is not overwritten, and given back if nothing went.
   */
  private replay(key: string, send: () => boolean): boolean {
    if (this.spent.has(key)) return false;
    this.spent.add(key);
    if (send()) return true;
    this.spent.delete(key);
    return false;
  }

  private subject(): string | null {
    return this.auth.user()()?.subject ?? null;
  }
}
