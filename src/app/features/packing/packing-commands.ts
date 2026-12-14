import { WritableSignal, signal } from '@angular/core';
import { Observable } from 'rxjs';
import { PERMISSIONS } from '@core/api/types';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { ReplayOnce } from '@core/flows/replay-once';
import { notSentError } from '@shared/not-sent-error';

/** One press on the order page. */
export interface PackingCommand {
  /** Names the press, so that each kind has its own one replay after a sign-in. */
  readonly key: string;
  readonly send: () => Observable<void>;
  /** Whether it is still what the packer would send. */
  readonly still: () => boolean;
  /** The platform took it. */
  readonly taken?: () => void;
  /** `taken` leaves the page, so nothing is read again. */
  readonly leaves?: boolean;
}

/** What the order page lends its commands. */
export interface CommandPage {
  readonly replay: ReplayOnce;
  readonly error: WritableSignal<DisplayError | null>;
  /** Reads the order again and calls back once that read has ended, however it ended. */
  readonly reread: (done: () => void) => void;
}

/**
 * The packer's commands, one at a time. Each is out until the order has been read again,
 * so that nothing is pressed over lines the last one has changed. The platform takes a
 * repeat of any of them as the same one (`client-architecture.md` §24).
 */
export class PackingCommands {
  private readonly sendingState = signal(false);
  /** Moved by `forget()`: a reply from before it is another order's or another packer's. */
  private epoch = 0;

  readonly sending = this.sendingState.asReadonly();

  constructor(private readonly page: CommandPage) {}

  forget(): void {
    this.epoch++;
    this.sendingState.set(false);
  }

  /** Whether it was sent; a sign-in's one replay is spent only on true. */
  run(command: PackingCommand): boolean {
    if (this.sendingState()) return false;
    this.sendingState.set(true);

    const epoch = this.epoch;
    const ended = (): void => {
      if (epoch === this.epoch) this.sendingState.set(false);
    };

    command.send().subscribe({
      next: () => {
        if (epoch !== this.epoch) return;
        this.page.replay.rearm(command.key);
        this.page.error.set(null);
        command.taken?.();
        if (command.leaves) ended();
        else this.page.reread(ended);
      },
      error: (failure: unknown) => {
        if (epoch !== this.epoch) return;
        const displayed = mapError(failure, { permission: PERMISSIONS.ordersFulfil });
        this.page.error.set(displayed);

        if (displayed.kind === 'signIn') {
          ended();
          this.signInAndReplay(command);
        } else if (displayed.kind === 'rateLimited') {
          // A read inside the window it opened would only be refused as well.
          ended();
        } else {
          this.page.reread(ended);
        }
      },
    });
    return true;
  }

  private signInAndReplay(command: PackingCommand): void {
    this.page.replay.signInAndReplay({
      key: command.key,
      error: this.page.error,
      still: command.still,
      send: () => this.run(command),
      unsent: () => (this.sendingState() ? null : notSentError()),
    });
  }
}
