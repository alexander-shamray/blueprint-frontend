import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { IonIcon } from '@ionic/angular';
import { OnlineStatus } from '@core/network/online-status';

/**
 * About the network and not any one screen: whatever is shown was loaded earlier,
 * and a price on it may have moved since (`client-architecture.md` §16). It blocks
 * nothing, because whether a request can be sent is the request's own answer.
 */
@Component({
  selector: 'app-offline-banner',
  standalone: true,
  imports: [IonIcon],
  // `src/theme/variables.css` reads the class: the page below pads no inset that this has.
  host: { '[class.showing]': '!status.online()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!status.online()) {
      <div class="offline" role="status" data-testid="offline-banner">
        <ion-icon name="cloud-offline-outline" aria-hidden="true"></ion-icon>
        <span i18n="@@offline.banner"
          >You are offline. What you see was loaded earlier, and prices or stock may have changed.</span
        >
      </div>
    }
  `,
  styles: `
    .offline {
      display: flex;
      gap: 0.5rem;
      align-items: center;
      /* The app draws under the status bar, whose icons are legible on a toolbar's colour and not on this one. */
      border-top: var(--ion-safe-area-top, 0px) solid var(--ion-toolbar-background, var(--ion-background-color));
      /* And beside a notch. */
      padding: 0.5rem calc(1rem + var(--ion-safe-area-right, 0px)) 0.5rem calc(1rem + var(--ion-safe-area-left, 0px));
      font-size: 0.875rem;
      background: var(--ion-color-warning);
      color: var(--ion-color-warning-contrast);
    }
  `,
})
export class OfflineBannerComponent {
  protected readonly status = inject(OnlineStatus);
}
