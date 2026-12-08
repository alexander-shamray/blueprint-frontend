import { AuthService } from '@core/auth/auth.service';
import { CommandIdentity } from '@core/commands/command-id';

/**
 * The sends of one form that are out and unanswered, and which of their replies
 * the page still reads (`docs/client-architecture.md` §22). There can be several,
 * since a submit button stays live while one is out (§4).
 */
export class FormSends {
  /** Each send's own test of whether its reply would still be read. */
  private readonly unanswered = new Set<() => boolean>();
  private entries = 0;

  constructor(
    private readonly auth: AuthService,
    private readonly identity: CommandIdentity,
  ) {}

  /** A different owner has the form: no reply to what was sent before it is theirs. */
  startAgain(): void {
    this.entries++;
  }

  /** Asks, whenever it is called, whether the form has been started again since now. */
  entry(): () => boolean {
    const entry = this.entries;
    return () => this.entries === entry;
  }

  /**
   * Records a send under `commandId`. What it returns is called once, when the
   * reply lands, and says whether to read it: only while whoever sent it is
   * signed in, on the same entry, with the id not replaced. A dropped reply
   * holds the id, since it may have said the command committed.
   */
  sent(commandId: string): () => boolean {
    const sender = this.subject();
    const sameEntry = this.entry();
    const still = (): boolean =>
      sameEntry() && this.identity.current() === commandId && this.subject() === sender;

    this.unanswered.add(still);
    return () => {
      this.unanswered.delete(still);
      if (still()) return true;
      this.identity.onDropped(commandId);
      return false;
    };
  }

  /** A send is out whose reply the page will read, so that reply says what became of it. */
  awaited(): boolean {
    return [...this.unanswered].some((still) => still());
  }

  private subject(): string | null {
    return this.auth.user()()?.subject ?? null;
  }
}
