import { DestroyRef, Directive, ElementRef, afterNextRender, afterRenderEffect, inject, input } from '@angular/core';
import { PagedList } from '@core/flows/paged-list';

/**
 * Asks for the next page while the rows leave the scroll nothing to scroll. Ionic's
 * infinite scroll asks from a `scroll` event alone, which a viewport tall enough for the
 * first page never sends, so the list would look complete (client-architecture.md §22).
 */
@Directive({ selector: 'ion-infinite-scroll[appLoadUntilFull]', standalone: true })
export class LoadUntilFullDirective<T> {
  readonly list = input.required<PagedList<T>>({ alias: 'appLoadUntilFull' });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private scroller: HTMLElement | null = null;
  private destroyed = false;

  constructor() {
    // A hidden tab has no height to fill, and a window may grow: the observer reports
    // both the first size and each change.
    const resized = new ResizeObserver(() => void this.fill());
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      resized.disconnect();
    });

    afterNextRender(async () => {
      const scroller = await this.host.closest('ion-content')?.getScrollElement();
      if (!scroller || this.destroyed) return;
      this.scroller = scroller;
      resized.observe(scroller);
    });

    afterRenderEffect(() => {
      this.list().items();
      if (this.mayAsk()) void this.fill();
    });
  }

  private async fill(): Promise<void> {
    // Ionic's rows draw themselves in a later frame and have no height until then.
    await nextFrame();
    await nextFrame();

    const scroller = this.scroller;
    if (this.destroyed || scroller === null || !this.mayAsk()) return;
    if (scroller.clientHeight === 0 || scroller.scrollHeight > scroller.clientHeight) return;
    this.list().loadMore();
  }

  private mayAsk(): boolean {
    const list = this.list();
    return list.hasNextCursor() && list.canLoadMore() && !list.loading();
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
