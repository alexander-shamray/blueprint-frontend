import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IonIcon, IonNote, IonText } from '@ionic/angular';
import { DisplayError, ErrorKind } from '@core/errors/error-mapper';

/**
 * The six generic banners spec §6 permits, plus one each for the three extra
 * 409s the backend distinguishes. Where the backend sends `title` and
 * `detail`, they are shown as sent and these are not used.
 */
const GENERIC: Readonly<Record<ErrorKind, string | null>> = {
  validation: null,
  banner: null,
  rule: null,
  signIn: $localize`:@@error.signIn:Sign in to continue.`,
  forbidden: $localize`:@@error.forbidden:Your account does not hold the permission this action needs.`,
  alreadyCommitted: $localize`:@@error.alreadyCommitted:This request was already applied. It has not been sent again.`,
  inProgress: $localize`:@@error.inProgress:An identical request is still in flight. Try again in a moment.`,
  concurrencyConflict: $localize`:@@error.concurrencyConflict:Someone else changed this while you were working. Reload and try again.`,
  // The backend stores only a successful command's result (backend ADR-057), so
  // the earlier submission is known to have been applied, and this one, which
  // differs from it, is known not to have been.
  idReused: $localize`:@@error.idReused:An earlier submission from this form already went through, so this changed one was not applied.`,
  rateLimited: $localize`:@@error.rateLimited:Too many requests.`,
  unavailable: $localize`:@@error.unavailable:The service is temporarily unavailable.`,
  retry: $localize`:@@error.retry:Something went wrong.`,
};

@Component({
  selector: 'app-error-banner',
  standalone: true,
  imports: [IonIcon, IonNote, IonText],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as e) {
      <div class="banner" role="alert" [attr.data-kind]="e.kind">
        <ion-icon name="alert-circle-outline" aria-hidden="true"></ion-icon>

        <div>
          <ion-text
            ><strong>{{ heading() }}</strong></ion-text
          >

          @if (e.detail) {
            <p>{{ e.detail }}</p>
          }

          @if (e.permission) {
            <p i18n="@@error.permissionNeeded">
              Needed: <code>{{ e.permission }}</code>
            </p>
          }

          @if (e.fields) {
            <ul>
              @for (field of fieldEntries(); track field[0]) {
                <li>
                  <strong>{{ field[0] }}</strong
                  >: {{ field[1].join(' ') }}
                </li>
              }
            </ul>
          }

          @if (e.kind === 'rateLimited') {
            <p>
              {{ retryLabel() }}
              <!-- The note names no cause, because the response does not say why
                   its Retry-After could not be read: client-architecture.md §10
                   lists what can keep it from this client. -->
              @if (e.retryAfterIsFallback) {
                <ion-note i18n="@@error.retryEstimate">
                  The platform sent no readable Retry-After, so that is this app's own estimate.
                </ion-note>
              }
            </p>
          }

          @if (e.correlationId) {
            <ion-note i18n="@@error.correlationId"
              >Correlation id: <code>{{ e.correlationId }}</code></ion-note
            >
          }
        </div>
      </div>
    }
  `,
  styles: `
    .banner {
      display: flex;
      gap: 0.75rem;
      padding: 0.75rem 1rem;
      border-radius: 0.5rem;
      background: var(--ion-color-danger-tint);
      color: var(--ion-color-danger-contrast);
    }
    ul {
      margin: 0.25rem 0 0;
      padding-left: 1.25rem;
    }
    p {
      margin: 0.25rem 0 0;
    }
  `,
})
export class ErrorBannerComponent {
  readonly error = input.required<DisplayError | null>();

  /**
   * Seconds left in the `RateLimitWindow` that also disables the page's button.
   * A timer of the banner's own could drift from it and say "You can try again
   * now." beside a dead button. Null shows the response's number, uncounted.
   */
  readonly retryInSeconds = input<number | null>(null);

  /** Zero has its own words, since "Retry in 0s." reads as a wait still running. */
  protected readonly retryLabel = computed(() => {
    const seconds = this.retryInSeconds() ?? this.error()?.retryAfterSeconds ?? 0;
    return seconds > 0
      ? $localize`:@@error.retryIn:Retry in ${seconds}:seconds:s.`
      : $localize`:@@error.retryNow:You can try again now.`;
  });

  /**
   * For an error with no title whose kind has no generic sentence, and for a
   * null `error`, which the input allows whatever the template guards.
   */
  private readonly fallback = $localize`:@@error.fallback:Something went wrong.`;
  protected readonly heading = computed(() => {
    const e = this.error();
    return e ? e.title || GENERIC[e.kind] || this.fallback : this.fallback;
  });

  protected readonly fieldEntries = computed(() => Object.entries(this.error()?.fields ?? {}));
}
