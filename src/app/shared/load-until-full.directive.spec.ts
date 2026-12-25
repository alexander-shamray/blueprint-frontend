import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonContent, IonInfiniteScroll } from '@ionic/angular';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CursorPage } from '@core/api/types';
import { DisplayError } from '@core/errors/error-mapper';
import { PagedList } from '@core/flows/paged-list';
import { LoadUntilFullDirective } from './load-until-full.directive';
import { hydrated } from './testing/hydrated';

const ROW = 100;
const blocked = signal(false);
let reads: { readonly cursor: string | null; readonly reply: Subject<CursorPage<string>> }[] = [];

@Component({
  imports: [IonContent, IonInfiniteScroll, LoadUntilFullDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ion-content><ion-infinite-scroll [appLoadUntilFull]="list" /></ion-content>`,
})
class HostComponent {
  readonly list = new PagedList<string>({
    fetch: (cursor) => {
      const reply = new Subject<CursorPage<string>>();
      reads.push({ cursor, reply });
      return reply;
    },
    rateLimit: { blocked, remaining: signal(0), refusal: signal<DisplayError | null>(null) },
  });

  constructor() {
    this.list.restart();
  }
}

describe('LoadUntilFullDirective', () => {
  let fixture: ComponentFixture<HostComponent>;
  let viewport: number;
  let resize: () => void;

  beforeEach(async () => {
    reads = [];
    blocked.set(false);
    viewport = 5 * ROW;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(report: () => void) {
          resize = report;
        }
        observe(): void {
          resize();
        }
        readonly disconnect = vi.fn();
      },
    );
    // jsdom lays nothing out: each row counts for ROW, and content shorter than its box fills it.
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => viewport);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() =>
      Math.max(viewport, fixture.componentInstance.list.items().length * ROW),
    );
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    await hydrated(fixture.nativeElement as Element);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function settle(): Promise<void> {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  async function land(n: number, rows: number, nextCursor: string | null): Promise<void> {
    reads[n].reply.next({ items: Array.from({ length: rows }, (_, i) => `${n}-${i}`), nextCursor });
    await settle();
  }

  it('asks for page after page until the rows overflow, and then leaves it to the scroll', async () => {
    await land(0, 3, 'c1');
    expect(reads.map((read) => read.cursor)).toEqual([null, 'c1']);

    await land(1, 3, 'c2');
    expect(reads).toHaveLength(2);
  });

  it('stops at the last page of a catalogue shorter than the screen', async () => {
    await land(0, 1, 'c1');
    await land(1, 1, null);

    expect(reads).toHaveLength(2);
  });

  it('asks nothing for a hidden tab, and asks once it is shown', async () => {
    viewport = 0;
    await land(0, 0, 'c1');
    expect(reads).toHaveLength(1);

    viewport = 5 * ROW;
    resize();
    await settle();
    expect(reads).toHaveLength(2);
  });

  it('asks nothing for a list its page has cleared, whose first read is not its to start', async () => {
    await land(0, 6, 'c1');

    fixture.componentInstance.list.clear();
    await settle();
    resize();
    await settle();

    expect(reads).toHaveLength(1);
  });

  it('asks nothing after a failure or inside a rate-limit window, and goes on once the window closes', async () => {
    blocked.set(true);
    await land(0, 1, 'c1');
    expect(reads).toHaveLength(1);

    blocked.set(false);
    await settle();
    expect(reads).toHaveLength(2);

    reads[1].reply.error(new Error('offline'));
    await settle();
    expect(reads).toHaveLength(2);
  });
});
