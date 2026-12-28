import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Observable, map } from 'rxjs';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonItem,
  IonLabel,
  IonNote,
  IonTitle,
  IonToolbar,
  NavController,
} from '@ionic/angular';
import { PackingApi } from '@core/api/packing.api';
import { PackingLine, PackingOrder } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { DisplayError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { ReplayOnce } from '@core/flows/replay-once';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
import { SkeletonListComponent } from '@shared/skeleton-list.component';
import { currentPacker, readWhile } from './packer';
import { PackedButtonComponent } from './packed-button.component';
import { PackingCommand, PackingCommands } from './packing-commands';
import { PackingDraft, PickedProduct } from './packing-draft';
import { PackingLinesComponent } from './packing-lines.component';
import { PackingOrderRead } from './packing-order-read';
import { PackingProposalComponent } from './packing-proposal.component';
import { orderReference, policySentence } from './packing-words';
import { ProductPickerComponent } from './product-picker.component';

/**
 * One order to pack (the packing spec's §5). Who may do what is the platform's answer to
 * each command: what this page leaves out or disables only saves a refusal
 * (`client-architecture.md` §24).
 */
@Component({
  selector: 'app-packing-order',
  standalone: true,
  imports: [
    DatePipe,
    IonBackButton,
    IonButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonItem,
    IonLabel,
    IonNote,
    IonTitle,
    IonToolbar,
    RouterLink,
    EmptyStateComponent,
    ErrorBannerComponent,
    MoneyPipe,
    PackedButtonComponent,
    PackingLinesComponent,
    PackingProposalComponent,
    ProductPickerComponent,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/tabs/packing"></ion-back-button></ion-buttons>
        <ion-title i18n="@@packing.orderTitle">Order to pack</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <app-error-banner
        [error]="commandError() ?? current.error() ?? rateLimit.refusal()"
        [retryInSeconds]="rateLimit.remaining()"
      />
      @if (current.error()) {
        <ion-button
          expand="block"
          fill="outline"
          [disabled]="rateLimit.blocked()"
          (click)="current.read()"
          i18n="@@action.tryAgain"
          >Try again</ion-button
        >
      }

      @if (current.order(); as o) {
        <ion-item>
          <ion-label>
            <h2>{{ reference(o.orderId) }}</h2>
            <p>{{ policy(o.substitution) }}</p>
            <p data-testid="amounts" i18n="@@packing.amounts">
              Held {{ o.heldAmount | money: o.currency }}, now {{ o.total | money: o.currency }}
            </p>
          </ion-label>
        </ion-item>

        @if (o.claimedBy === 'caller') {
          <ion-item>
            <ion-label>
              <p data-testid="claim">
                @if (o.claimLapsesAt; as at) {
                  <ng-container i18n="@@packing.yoursUntil"
                    >Yours until {{ at | date: 'shortTime' }}, or longer once you change it</ng-container
                  >
                } @else {
                  <ng-container i18n="@@packing.yours">You are packing this order</ng-container>
                }
              </p>
            </ion-label>
            <ion-button slot="end" fill="clear" [disabled]="busy()" (click)="claim()" i18n="@@packing.keep"
              >Keep it longer</ion-button
            >
            <ion-button slot="end" fill="clear" [disabled]="busy()" (click)="release()" i18n="@@packing.release"
              >Put back</ion-button
            >
          </ion-item>
        } @else if (o.claimedBy === null) {
          <ion-button expand="block" [disabled]="busy()" (click)="claim()" i18n="@@packing.start"
            >Start packing</ion-button
          >
        } @else {
          <ion-item>
            <ion-note data-testid="claim" i18n="@@packing.another">Someone else is packing this order.</ion-note>
          </ion-item>
        }

        @if (cleared()) {
          <ion-item>
            <ion-note data-testid="cleared" role="status" i18n="@@packing.cleared"
              >The order changed, so the changes on this page were cleared. Check the lines below.</ion-note
            >
          </ion-item>
        }

        @if (o.proposal; as proposal) {
          <app-packing-proposal
            [order]="o"
            [proposal]="proposal"
            [editable]="o.claimedBy === 'caller'"
            [disabled]="busy()"
            (withdraw)="withdraw(proposal.proposalId)"
          />
        }

        @if (editable() && picking(); as pick) {
          <app-product-picker
            [order]="o"
            [draft]="draft"
            [replacing]="pick.replacing"
            (picked)="put($event)"
            (cancelled)="picking.set(null)"
          />
        } @else {
          <app-packing-lines
            [order]="o"
            [draft]="draft"
            [ticked]="ticked()"
            [editable]="editable()"
            [disabled]="commands.sending()"
            (tick)="tick($event)"
            (replace)="picking.set({ replacing: $event })"
          />

          @if (editable()) {
            @if (o.substitution !== 'refuse') {
              <ion-button
                expand="block"
                fill="clear"
                [disabled]="commands.sending()"
                (click)="picking.set({ replacing: null })"
                i18n="@@packing.add"
                >Add a product</ion-button
              >
            }
            @if (!draft.isEmpty()) {
              <ion-button
                expand="block"
                data-testid="send"
                [disabled]="busy() || !draft.isSendable()"
                (click)="amend()"
              >
                @if (draft.asks()) {
                  <ng-container i18n="@@packing.ask">Ask the customer</ng-container>
                } @else {
                  <ng-container i18n="@@packing.save">Save changes</ng-container>
                }
              </ion-button>
            }
            <app-packed-button
              [unticked]="unticked()"
              [disabled]="busy() || !draft.isEmpty()"
              [(confirming)]="confirming"
              (packed)="packed()"
            />
          }
        }
      } @else if (current.gone()) {
        <app-empty-state
          heading="This order is not waiting to be packed"
          i18n-heading="@@packing.goneHeading"
          icon="cube-outline"
          message="It may be packed or cancelled already."
          i18n-message="@@packing.goneMessage"
        >
          <ion-button routerLink="/tabs/packing" fill="outline" i18n="@@packing.toQueue">Back to the queue</ion-button>
        </app-empty-state>
      } @else if (current.loading() && current.error() === null) {
        <app-skeleton-list [rows]="4" />
      }
    </ion-content>
  `,
})
export class PackingOrderPage {
  private readonly api = inject(PackingApi);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly nav = inject(NavController);
  private readonly packer = currentPacker();

  /** Reactive for the reason `OrderPlacedPage.orderId` gives. */
  private readonly orderId = toSignal(this.route.paramMap.pipe(map((params) => params.get('id') ?? '')), {
    initialValue: this.route.snapshot.paramMap.get('id') ?? '',
  });

  protected readonly rateLimit = inject(RateLimitWindows).authenticated;

  protected readonly current = new PackingOrderRead({
    fetch: () => this.api.order(this.orderId()),
    landed: (order, previous) => this.landed(order, previous),
  });
  protected readonly draft = new PackingDraft(this.current.order);

  protected readonly commandError = signal<DisplayError | null>(null);
  private readonly replay = new ReplayOnce(this.auth, this.rateLimit);
  protected readonly commands = new PackingCommands({
    replay: this.replay,
    error: this.commandError,
    reread: (done) => this.current.read(done),
  });

  /** The lines in the bag, the packer's own memory aid, sent nowhere. */
  protected readonly ticked = signal<ReadonlySet<string>>(new Set());
  /** The picker is open, for this line or beside them all. */
  protected readonly picking = signal<{ readonly replacing: PackingLine | null } | null>(null);
  protected readonly confirming = signal(false);
  /** Unsent changes went because the order moved under them. */
  protected readonly cleared = signal(false);

  protected readonly busy = computed(() => this.commands.sending() || this.rateLimit.blocked());
  /** Nothing about an order moves while its customer is being asked. */
  protected readonly editable = computed(() => {
    const order = this.current.order();
    return order?.claimedBy === 'caller' && order.proposal?.state !== 'open';
  });
  protected readonly unticked = computed(() => {
    const lines = this.current.order()?.lines ?? [];
    return lines.filter((line) => line.quantity > 0 && !this.ticked().has(line.lineId)).length;
  });

  protected readonly reference = orderReference;
  protected readonly policy = policySentence;

  private readonly entered = signal(true);
  /** Ionic reports the first entry too, and the effect below has read for it already. */
  private enteredBefore = false;

  constructor() {
    // Another order, or another person: nothing held for the last one stays. Ionic keeps
    // this page across a sign-out, and its next reader may be no packer at all.
    effect(() => {
      this.orderId();
      const packer = this.packer();
      untracked(() => {
        this.forget();
        if (packer !== null && !this.rateLimit.blocked()) this.current.read();
      });
    });

    readWhile(
      computed(() => this.entered() && this.packer() !== null && !this.current.gone()),
      () => this.readAgain(),
    );
  }

  ionViewWillEnter(): void {
    this.entered.set(true);
    if (this.enteredBefore) this.readAgain();
    this.enteredBefore = true;
  }

  ionViewWillLeave(): void {
    this.entered.set(false);
  }

  protected claim(): void {
    this.send('claim', (id) => this.api.claim(id));
  }

  protected release(): void {
    this.send('release', (id) => this.api.release(id), { taken: () => this.clearWork() });
  }

  protected amend(): void {
    const amendment = this.draft.amendment();
    this.send('amend', (id) => this.api.amend(id, amendment), {
      taken: () => {
        this.draft.reset();
        // A timed read out since before the press may have found the order moved by it.
        this.cleared.set(false);
      },
      still: () => this.draft.amendmentId() === amendment.amendmentId,
    });
  }

  protected withdraw(proposalId: string): void {
    this.send('withdraw', (id) => this.api.withdraw(id, proposalId));
  }

  protected packed(): void {
    this.send('packed', (id) => this.api.packed(id), {
      // The packer may have left before the reply, and stays where they went.
      taken: () => {
        if (this.entered()) void this.nav.navigateBack('/tabs/packing');
      },
      leaves: true,
      // Unsent changes typed since would be packed over.
      still: () => this.draft.isEmpty(),
    });
  }

  protected put(product: PickedProduct): void {
    this.picking.set(null);
    this.draft.pick(product);
  }

  protected tick(line: PackingLine): void {
    this.ticked.update((ticked) => {
      const next = new Set(ticked);
      if (!next.delete(line.lineId)) next.add(line.lineId);
      return next;
    });
  }

  private send(
    key: string,
    call: (orderId: string) => Observable<void>,
    { still, ...rest }: Partial<Pick<PackingCommand, 'taken' | 'leaves' | 'still'>> = {},
  ): void {
    const orderId = this.orderId();
    this.cleared.set(false);
    this.commands.run({
      key,
      send: () => call(orderId),
      still: () => this.orderId() === orderId && (still?.() ?? true),
      ...rest,
    });
  }

  /** Nobody asked for this read, so it waits for one that is out and for a command's reply. */
  private readAgain(): void {
    if (this.packer() === null || this.rateLimit.blocked()) return;
    if (this.current.loading() || this.commands.sending()) return;
    this.current.read();
  }

  /**
   * Unsent changes are a statement about the lines they were typed over. A claim that
   * only lapsed leaves those lines as they were, so it keeps them.
   */
  private landed(order: PackingOrder, previous: PackingOrder | null): void {
    // What was typed before the order left the page was over lines nobody can vouch for.
    if (previous === null) return this.clearWork();
    const moved = order.revision !== previous.revision;
    const proposed = order.proposal?.proposalId === this.draft.amendmentId();
    if (moved) this.confirming.set(false);
    const taken = order.claimedBy === 'another';
    if (!moved && !proposed && !taken) return;

    this.picking.set(null);
    if (taken) {
      // The ticks counted this packer's bag, and the order is in somebody else's now.
      this.ticked.set(new Set());
      this.confirming.set(false);
    }
    if (this.draft.isEmpty()) return;
    this.draft.reset();
    this.cleared.set(!proposed);
  }

  private clearWork(): void {
    this.draft.reset();
    this.ticked.set(new Set());
    this.picking.set(null);
    this.confirming.set(false);
    this.cleared.set(false);
  }

  private forget(): void {
    this.current.forget();
    this.commands.forget();
    this.replay.rearmAll();
    this.commandError.set(null);
    this.clearWork();
  }
}
