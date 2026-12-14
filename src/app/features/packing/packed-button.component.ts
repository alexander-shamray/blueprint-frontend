import { ChangeDetectionStrategy, Component, input, model, output } from '@angular/core';
import { IonButton, IonItem, IonNote } from '@ionic/angular';

/** The Packed button, which asks for a second press, since nothing undoes it. */
@Component({
  selector: 'app-packed-button',
  standalone: true,
  imports: [IonButton, IonItem, IonNote],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (confirming()) {
      <div role="group" aria-label="Packed" i18n-aria-label="@@packing.packed">
        <ion-item>
          <ion-note role="status" data-testid="unticked">
            @if (unticked() > 0) {
              <ng-container i18n="@@packing.confirmUnticked"
                >Lines not ticked: {{ unticked() }}. Nothing undoes this.</ng-container
              >
            } @else {
              <ng-container i18n="@@packing.confirm">Nothing undoes this.</ng-container>
            }
          </ion-note>
        </ion-item>
        <ion-button
          expand="block"
          data-testid="confirm-packed"
          [disabled]="disabled()"
          (click)="packed.emit()"
          i18n="@@packing.confirmPacked"
          >Yes, it is packed</ion-button
        >
        <ion-button
          expand="block"
          fill="clear"
          (click)="confirming.set(false)"
          i18n="@@packing.notYet"
          >Not yet</ion-button
        >
      </div>
    } @else {
      <ion-button
        expand="block"
        data-testid="packed"
        [disabled]="disabled()"
        (click)="confirming.set(true)"
        i18n="@@packing.packed"
        >Packed</ion-button
      >
    }
  `,
})
export class PackedButtonComponent {
  /** How many lines in the order the packer has not ticked. */
  readonly unticked = input.required<number>();
  readonly disabled = input.required<boolean>();
  /** The first press was made. The page takes it back when the order moves. */
  readonly confirming = model.required<boolean>();

  readonly packed = output<void>();
}
