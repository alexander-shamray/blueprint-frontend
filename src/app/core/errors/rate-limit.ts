import { DestroyRef, Injectable, Signal, computed, inject, signal } from '@angular/core';
import { DisplayError } from './error-mapper';

/**
 * What a page binds to. It gives no way to open or close a window, because the
 * gateway decides that and `rateLimitInterceptor` is what hears it.
 */
export interface RateLimitView {
  /** Seconds left in the window; 0 when no window is open. */
  readonly remaining: Signal<number>;
  /**
   * True while the platform has told this client to wait. Pages bind it into
   * the action's `[disabled]`, so the refusal the gateway already made is not
   * one the customer has to discover by being refused again.
   */
  readonly blocked: Signal<boolean>;
  /**
   * The refusal that opened the window, so a page with no failure of its own
   * can still say why its action is dead — `[error]="error() ?? rateLimit.refusal()"`.
   * Null whenever no window is open.
   */
  readonly refusal: Signal<DisplayError | null>;
}

/**
 * The countdown of spec §6's 429 row, and the action disabled while it runs;
 * `mapError` parses the `Retry-After`. One per gateway limiter policy and not
 * per page, since pages share a bucket (`client-architecture.md` §10).
 */
export class RateLimitWindow implements RateLimitView {
  private readonly refusalState = signal<DisplayError | null>(null);
  private readonly remainingState = signal(0);
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * When the window ends, by the clock. Each tick computes the countdown from
   * it and does not subtract one: a background tab throttles its timers and a
   * suspended WebView stops them, so counted ticks would outlast the window.
   */
  private deadline = 0;

  /** Moved by every refusal, so that `close` can tell an older request's success. */
  private epochCounter = 0;

  readonly remaining: Signal<number> = this.remainingState.asReadonly();
  readonly refusal: Signal<DisplayError | null> = this.refusalState.asReadonly();
  readonly blocked = computed(() => this.remainingState() > 0);

  get epoch(): number {
    return this.epochCounter;
  }

  constructor(destroyRef: DestroyRef) {
    // No page owns a window, so nothing else would stop its interval from
    // writing to a signal after the injector is gone.
    destroyRef.onDestroy(() => this.close());
  }

  /**
   * A fresh refusal restarts the window: the platform's latest word on how
   * long to wait replaces its previous one rather than letting the first
   * one's remainder stand.
   */
  open(refusal: DisplayError): void {
    this.stop();
    this.epochCounter++;

    const seconds = Math.max(0, Math.ceil(refusal.retryAfterSeconds ?? 0));
    this.remainingState.set(seconds);

    if (seconds === 0) {
      // `Retry-After: 0` means retry now, so no other page has a wait to
      // explain. The page that made the request renders its own mapped error.
      this.deadline = 0;
      this.refusalState.set(null);
      return;
    }

    this.deadline = Date.now() + seconds * 1000;
    this.refusalState.set(refusal);
    this.timer = setInterval(() => this.tick(), 1000);
  }

  /**
   * Ends the window. `epoch` is what the caller read before its request went
   * out: without it, a success already in flight when another request was
   * refused would cancel the window that refusal opened.
   */
  close(epoch?: number): void {
    if (epoch !== undefined && epoch !== this.epochCounter) return;

    this.stop();
    this.deadline = 0;
    this.remainingState.set(0);
    this.refusalState.set(null);
  }

  private tick(): void {
    const left = Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000));
    this.remainingState.set(left);
    if (left <= 0) this.close();
  }

  private stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Which of the gateway's two limiter policies a request will be judged by. */
export type RateLimitPartition = 'catalogue' | 'authenticated';

/**
 * One window per limiter policy the gateway has (`client-architecture.md` §10).
 * The gateway picks by route and not by caller, so `catalogue` governs a
 * signed-in customer's listing too, though its policy is named `anonymous`.
 */
@Injectable({ providedIn: 'root' })
export class RateLimitWindows {
  private readonly destroyRef = inject(DestroyRef);

  private readonly windows: Readonly<Record<RateLimitPartition, RateLimitWindow>> = {
    catalogue: new RateLimitWindow(this.destroyRef),
    authenticated: new RateLimitWindow(this.destroyRef),
  };

  /** The public catalogue reads: 100 a minute, per IP. */
  readonly catalogue: RateLimitView = this.windows.catalogue;
  /** Every other gateway route: 300 a minute, per subject. */
  readonly authenticated: RateLimitView = this.windows.authenticated;

  /**
   * For `rateLimitInterceptor` alone: it returns the window that can be opened
   * and closed, where the fields above give a page only the view.
   */
  forPartition(partition: RateLimitPartition): RateLimitWindow {
    return this.windows[partition];
  }
}
