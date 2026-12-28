import { HttpErrorResponse } from '@angular/common/http';
import { Signal, WritableSignal, computed, signal } from '@angular/core';
import { OrderingApi, ProposalAnswer } from '@core/api/ordering.api';
import { OrderDetail, PERMISSIONS } from '@core/api/types';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { ReplayOnce } from '@core/flows/replay-once';
import { notSentError } from '@shared/not-sent-error';

/** What the order page lends its answers. */
export interface ReplyPage {
  readonly ordering: OrderingApi;
  readonly replay: ReplayOnce;
  /** The order the page is on, which is known while the order itself is not loaded. */
  readonly orderId: Signal<string>;
  readonly order: Signal<OrderDetail | null>;
  /** Where a refusal stands, outliving the proposal it was about. */
  readonly error: WritableSignal<DisplayError | null>;
  /** Reads the order again: the answer landed, or something else had ended the proposal. */
  readonly reread: () => void;
}

/**
 * The buyer's answer to the proposal on the order page (`client-architecture.md` §23).
 * One is out at a time, and one taken is remembered until the read stops showing the
 * proposal, which lags it.
 */
export class ProposalReply {
  /** Apart from the cancel's one replay, which is the page's default key. */
  private static readonly REPLAY = 'proposal';

  private readonly sendingState = signal(false);
  private readonly takenState = signal<{
    readonly proposalId: string;
    readonly answer: ProposalAnswer;
  } | null>(null);
  /** Moved by `forget()`: a reply from before it is another order's or another buyer's. */
  private epoch = 0;
  private unsentState: DisplayError | null = null;

  readonly sending = this.sendingState.asReadonly();
  /** By the proposal's id, so that the next one starts unanswered. */
  readonly answered = computed<ProposalAnswer | null>(() => {
    const taken = this.takenState();
    return taken !== null && taken.proposalId === this.openId() ? taken.answer : null;
  });

  constructor(private readonly page: ReplyPage) {}

  /** What a sign-in left to say of an answer it could not send, until `forget()`. */
  get unsent(): DisplayError | null {
    return this.unsentState;
  }

  forget(): void {
    this.epoch++;
    this.sendingState.set(false);
    this.takenState.set(null);
    this.unsentState = null;
  }

  /** Whether an answer was sent; a sign-in's one replay is spent only on true. */
  send(answer: ProposalAnswer): boolean {
    const proposalId = this.openId();
    return proposalId !== null && this.sendTo(proposalId, answer);
  }

  private sendTo(proposalId: string, answer: ProposalAnswer): boolean {
    const order = this.page.order();
    if (order === null || this.openId() !== proposalId) return false;
    if (this.sendingState() || this.answered() !== null) return false;

    this.sendingState.set(true);
    const epoch = this.epoch;

    this.page.ordering.answerProposal(order.orderId, proposalId, answer).subscribe({
      next: () => {
        if (epoch !== this.epoch) return;
        this.sendingState.set(false);
        this.page.replay.rearm(ProposalReply.REPLAY);
        this.page.error.set(null);
        this.takenState.set({ proposalId, answer });
        this.page.reread();
      },
      error: (failure: HttpErrorResponse) => {
        if (epoch !== this.epoch) return;
        this.sendingState.set(false);
        const displayed = mapError(failure, { permission: PERMISSIONS.ordersWrite });
        this.page.error.set(displayed);

        if (displayed.kind === 'signIn') this.signInAndReplay(order.orderId, proposalId, answer);
        // A read inside the window it opened would only be refused as well.
        else if (displayed.kind !== 'rateLimited') this.page.reread();
      },
    });
    return true;
  }

  /**
   * Only to the proposal the buyer was looking at: what they agreed to is that one's
   * lines. `sendTo` refuses any other, so that the page then says nothing was sent. A
   * sign-in that passed through a signed-out page finds the refusal gone with the order,
   * so there it is said here.
   */
  private signInAndReplay(orderId: string, proposalId: string, answer: ProposalAnswer): void {
    this.page.replay.signInAndReplay({
      key: ProposalReply.REPLAY,
      error: this.page.error,
      still: () => this.page.orderId() === orderId,
      send: () => {
        if (this.page.order() !== null) return this.sendTo(proposalId, answer);
        this.unsentState = notSentError();
        this.page.error.set(this.unsentState);
        return false;
      },
      unsent: () => (this.sendingState() ? null : notSentError()),
    });
  }

  private openId(): string | null {
    return this.page.order()?.proposal?.proposalId ?? null;
  }
}
