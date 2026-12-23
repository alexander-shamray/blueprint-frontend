import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { IonButton, IonItem, IonLabel, IonList, IonListHeader, IonNote } from '@ionic/angular';
import { ReceiptsApi } from '@core/api/receipts.api';
import { Receipt } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { ReplayOnce } from '@core/flows/replay-once';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
import { notSentError } from '@shared/not-sent-error';

/**
 * An order's receipts, read when the buyer asks: what verifies one also opens it, so it is
 * not fetched for a page that was only looked at (`client-architecture.md` §25). The order
 * page destroys this when it leaves the order or the buyer, and what was read goes with it.
 */
@Component({
  selector: 'app-order-receipts',
  standalone: true,
  imports: [
    DatePipe,
    IonButton,
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    ErrorBannerComponent,
    MoneyPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-list data-testid="receipts">
      <ion-list-header><ion-label i18n="@@receipts.title">Receipts</ion-label></ion-list-header>
      @for (receipt of receipts(); track receipt.receiptId) {
        <ion-item data-testid="receipt">
          <ion-label>
            <h3>
              @switch (receipt.kind) {
                @case ('sale') {
                  <ng-container i18n="@@receipts.sale">Receipt</ng-container>
                }
                @case ('refund') {
                  <ng-container i18n="@@receipts.refund">Refund receipt</ng-container>
                }
                @default {
                  {{ receipt.kind }}
                }
              }
            </h3>
            @switch (receipt.state) {
              @case ('issued') {
                @if (receipt.issuedAt; as at) {
                  <p i18n="@@receipts.issued">Issued {{ at | date: 'medium' }}</p>
                }
              }
              @case ('pending') {
                <p i18n="@@receipts.pending">Not issued yet</p>
              }
              @case ('refused') {
                <p i18n="@@receipts.failed">It could not be issued. The shop has to look at it.</p>
              }
              @case ('abandoned') {
                <p i18n="@@receipts.failed">It could not be issued. The shop has to look at it.</p>
              }
              @default {
                <p>{{ receipt.state }}</p>
              }
            }
            @if (receipt.fiscalReference; as reference) {
              <p i18n="@@receipts.reference">
                Reference <code>{{ reference }}</code>
              </p>
            }
            @if (receipt.verificationCode; as code) {
              <p i18n="@@receipts.code">
                Verification code <code>{{ code }}</code>
              </p>
            }
            @if (receipt.verificationUrl; as url) {
              <p>
                <a [href]="url" target="_blank" [attr.rel]="'noreferrer'" i18n="@@receipts.verify"
                  >Open and verify this receipt</a
                >
              </p>
            }
          </ion-label>
          <ion-note slot="end">{{ receipt.amount | money: receipt.currency }}</ion-note>
        </ion-item>
      } @empty {
        @if (receipts()) {
          <ion-item><ion-note i18n="@@receipts.none">There is no receipt yet.</ion-note></ion-item>
        }
      }
    </ion-list>
    <app-error-banner [error]="error()" />
    @if (stale()) {
      <ion-button
        expand="block"
        fill="outline"
        [disabled]="reading() || rateLimit.blocked()"
        (click)="read()"
        i18n="@@receipts.show"
        >Show receipts</ion-button
      >
    }
  `,
})
export class OrderReceiptsComponent {
  private readonly api = inject(ReceiptsApi);

  readonly orderId = input.required<string>();
  /** The order's `receiptIssuedAt`: a later one means there is a receipt not shown yet. */
  readonly issuedAt = input.required<string>();

  private readonly shown = signal<{
    readonly issuedAt: string;
    readonly receipts: readonly Receipt[];
  } | null>(null);
  private readonly readingState = signal(false);
  private readonly errorState = signal<DisplayError | null>(null);
  private destroyed = false;

  protected readonly rateLimit = inject(RateLimitWindows).authenticated;
  private readonly replay = new ReplayOnce(inject(AuthService), this.rateLimit);

  readonly reading = this.readingState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly receipts = computed(() => this.shown()?.receipts ?? null);
  /** Whether there is anything to read: at first, and again once another is issued. */
  readonly stale = computed(() => this.shown()?.issuedAt !== this.issuedAt());

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  /** Whether a read was sent; a sign-in's one replay is spent only on true. */
  read(): boolean {
    if (this.destroyed || this.readingState()) return false;
    this.readingState.set(true);
    // As the read goes out: a receipt issued while it is out may not be in the answer.
    const issuedAt = this.issuedAt();

    this.api.forOrder(this.orderId()).subscribe({
      next: ({ receipts }) => {
        this.readingState.set(false);
        this.replay.rearm();
        this.errorState.set(null);
        this.shown.set({ issuedAt, receipts });
      },
      error: (failure: HttpErrorResponse) => {
        this.readingState.set(false);
        const displayed = mapError(failure);
        // The page's own banner counts a 429's window down.
        this.errorState.set(displayed.kind === 'rateLimited' ? null : displayed);
        if (displayed.kind === 'signIn' && !this.destroyed) this.signInAndReplay();
      },
    });
    return true;
  }

  private signInAndReplay(): void {
    this.replay.signInAndReplay({
      error: this.errorState,
      still: () => !this.destroyed,
      send: () => this.read(),
      unsent: () => (this.reading() ? null : notSentError()),
    });
  }
}
