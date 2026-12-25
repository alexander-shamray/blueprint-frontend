import { Signal, computed, effect, signal, untracked } from '@angular/core';
import { Observable } from 'rxjs';
import { CursorPage } from '@core/api/types';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitView } from '@core/errors/rate-limit';

/** What Ionic's refresher and infinite scroll hand over, and wait on. */
export interface ScrollEvent {
  readonly target: { readonly complete: () => void };
}

export interface PagedListSource<T> {
  /** Asks for the page at `cursor`, or the first page for null. */
  readonly fetch: (cursor: string | null) => Observable<CursorPage<T>>;
  /** The window of the bucket `fetch` draws on. */
  readonly rateLimit: RateLimitView;
  /** The claim the read needs, which its 403 does not name. */
  readonly permission?: string;
  /** Restarts the list each time it moves from what it is at construction. */
  readonly refresh?: Signal<number>;
  /** A restart is about to ask for its first page. */
  readonly restarting?: () => void;
  /** A page landed and is about to show; `first` when it replaces the rows. */
  readonly landed?: (page: CursorPage<T>, first: boolean) => void;
}

/**
 * A list read a cursor page at a time (`docs/client-architecture.md` §22): its
 * rows, its states, and which reply may still change them. Its effects need an
 * injection context, so a page builds one in a field.
 */
export class PagedList<T> {
  private readonly cursor = signal<string | null>(null);

  /**
   * Captured by each read and checked when its reply lands. One a later restart
   * overtook would otherwise append its rows to the new sequence and move its
   * cursor (`docs/client-architecture.md` §12).
   */
  private generation = 0;

  private readonly itemsState = signal<readonly T[]>([]);
  private readonly errorState = signal<DisplayError | null>(null);
  /**
   * What the platform said, and only that: a null `nextCursor` is the last page.
   * A failed read says nothing about whether more exist, so it does not touch this.
   */
  private readonly hasMoreState = signal(true);
  /** Cleared only by the current generation's reply, so a late one cannot end a newer wait. */
  private readonly loadingState = signal(false);
  /**
   * The rows belong to a sequence a restart discarded, and stay until its first
   * page replaces them. A failed restart leaves this set, so `retry()` still is one.
   */
  private readonly restartingState = signal(false);
  /** A restart was asked for inside an open window, and is taken once it closes. */
  private readonly held = signal(false);

  readonly items: Signal<readonly T[]> = this.itemsState.asReadonly();
  readonly error: Signal<DisplayError | null> = this.errorState.asReadonly();
  readonly hasMore: Signal<boolean> = this.hasMoreState.asReadonly();
  readonly loading: Signal<boolean> = this.loadingState.asReadonly();

  /** Loading with nothing yet to show. A failed first page is the banner's, not this. */
  readonly showSkeleton = computed(
    () => this.loadingState() && this.itemsState().length === 0 && this.errorState() === null,
  );
  /** The platform said there is nothing. */
  readonly isEmpty = computed(
    () => !this.loadingState() && this.errorState() === null && this.itemsState().length === 0 && !this.hasMoreState(),
  );
  readonly reachedEnd = computed(() => !this.hasMoreState() && this.itemsState().length > 0);

  /**
   * A page has landed and named the next. False before the first read and after
   * `clear()`, when whether to read at all is the page's to decide.
   */
  readonly hasNextCursor = computed(() => this.cursor() !== null);

  /** Whether the infinite scroll may ask for another page on its own: four reasons to stop it. */
  readonly canLoadMore = computed(
    () =>
      this.hasMoreState() &&
      // Asking again into a 429 is how a limit becomes a loop, so after a failure
      // only Try again asks.
      this.errorState() === null &&
      // A request this list never made can open the window.
      !this.source.rateLimit.blocked() &&
      // A first page is out, so there is no later one to ask for yet. A later page
      // does not stop it: Ionic holds its own scroll until `complete()`, and
      // disabling it mid-load turns that call into a no-op.
      !(this.loadingState() && (this.itemsState().length === 0 || this.restartingState())),
  );

  constructor(private readonly source: PagedListSource<T>) {
    const { refresh, rateLimit } = source;
    if (refresh !== undefined) {
      // An effect runs once at creation, for a version the first read covers.
      const built = untracked(refresh);
      effect(() => {
        if (refresh() !== built) untracked(() => this.restartOrHold());
      });
    }
    effect(() => {
      if (this.held() && !rateLimit.blocked()) untracked(() => this.restart());
    });
  }

  /** Starts again at the first page, keeping the rows until it lands. */
  restart(done?: () => void): void {
    this.held.set(false);
    this.generation++;
    this.cursor.set(null);
    this.source.restarting?.();
    this.restartingState.set(true);
    this.load(done);
  }

  /**
   * A restart nobody pressed for. Inside an open window it waits: the client
   * already expects that read to be refused, which would start the window again.
   */
  restartOrHold(): void {
    if (this.source.rateLimit.blocked()) this.held.set(true);
    else this.restart();
  }

  /** Forgets the rows and drops what is out, and reads nothing. */
  clear(): void {
    this.held.set(false);
    this.generation++;
    this.cursor.set(null);
    this.itemsState.set([]);
    this.errorState.set(null);
    this.hasMoreState.set(true);
    this.loadingState.set(false);
    this.restartingState.set(false);
  }

  /** Pull to refresh: a restart whose spinner closes when its own reply lands. */
  refresh(event?: ScrollEvent): void {
    this.restart(() => event?.target.complete());
  }

  /**
   * The scroll and `LoadUntilFullDirective` both ask, so a page may be out already:
   * a second read of one cursor would append its rows twice.
   */
  loadMore(event?: ScrollEvent): void {
    if (this.loadingState()) {
      event?.target.complete();
      return;
    }
    this.load(() => event?.target.complete());
  }

  /**
   * Try again. Resumes at the page that failed, since a failure leaves the
   * cursor alone. The generation moves so that two taps do not apply one page twice.
   */
  retry(): void {
    this.generation++;
    this.load();
  }

  private load(done?: () => void): void {
    const generation = this.generation;
    this.loadingState.set(true);

    this.source.fetch(untracked(this.cursor)).subscribe({
      next: (page) => {
        // Before the guard: the scroll element outlives a restart, and never
        // asks again until it is told its own read is over.
        done?.();
        if (generation !== this.generation) return;

        const first = this.restartingState();
        this.source.landed?.(page, first);
        this.loadingState.set(false);
        this.errorState.set(null);
        this.itemsState.update((rows) => (first ? page.items : [...rows, ...page.items]));
        this.restartingState.set(false);
        this.cursor.set(page.nextCursor);
        this.hasMoreState.set(page.nextCursor !== null);
      },
      error: (failure: unknown) => {
        done?.();
        if (generation !== this.generation) return;

        this.loadingState.set(false);
        this.errorState.set(mapError(failure, { permission: this.source.permission }));
      },
    });
  }
}
