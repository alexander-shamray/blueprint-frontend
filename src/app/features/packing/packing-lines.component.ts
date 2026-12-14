import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  inject,
  input,
  output,
} from '@angular/core';
import {
  IonButton,
  IonCheckbox,
  IonInput,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonNote,
} from '@ionic/angular';
import { PackingLine, PackingOrder } from '@core/api/types';
import { QuantityPipe } from '@shared/quantity.pipe';
import { PackingDraft } from './packing-draft';
import { packedLabel, productNameOf } from './packing-words';

/**
 * The order's lines, and what the packer makes of each (the packing spec's §5.1). While
 * the order is not the reader's to change, the same rows hold no control.
 */
@Component({
  selector: 'app-packing-lines',
  standalone: true,
  imports: [
    IonButton,
    IonCheckbox,
    IonInput,
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-list>
      <ion-list-header><ion-label i18n="@@packing.lines">Lines</ion-label></ion-list-header>

      @for (line of order().lines; track line.lineId) {
        <ion-item data-testid="packing-line">
          <div class="line" role="group" [attr.aria-label]="nameOf(line)">
            @if (editable() && line.quantity > 0) {
              <ion-checkbox
                [labelPlacement]="'end'"
                [justify]="'start'"
                [checked]="ticked().has(line.lineId)"
                (ionChange)="tick.emit(line)"
                >{{ nameOf(line) }}</ion-checkbox
              >
            } @else {
              <strong>{{ nameOf(line) }}</strong>
            }

            @if (line.quantity === 0) {
              <p i18n="@@packing.lineOut">
                Ordered {{ line.orderedQuantity | quantity: line.unit }}, taken out
              </p>
            } @else if (line.orderedQuantity === 0) {
              <p i18n="@@packing.lineAdded">
                {{ line.quantity | quantity: line.unit }}, added while packing
              </p>
            } @else if (line.orderedQuantity !== line.quantity) {
              <p i18n="@@packing.lineChanged">
                Ordered {{ line.orderedQuantity | quantity: line.unit }}, now
                {{ line.quantity | quantity: line.unit }}
              </p>
            } @else {
              <p>{{ line.quantity | quantity: line.unit }}</p>
            }
            @if (line.upperBound > line.quantity) {
              <p i18n="@@packing.lineBound">
                Up to {{ line.upperBound | quantity: line.unit }} without asking the customer
              </p>
            }
            @if (replacedBy(line); as replaced) {
              <p i18n="@@packing.inPlaceOf">In place of {{ replaced }}</p>
            }

            @if (editable()) {
              @if (draft().replacementOf(line); as swap) {
                <div class="controls" data-testid="replacement">
                  <span i18n="@@packing.replacedBy"
                    >To be replaced by {{ swap.name }},
                    {{ swap.quantity | quantity: swap.unit }}</span
                  >
                  <ion-button
                    fill="clear"
                    [disabled]="disabled()"
                    (click)="draft().unpick(swap)"
                    i18n="@@packing.undo"
                    >Undo</ion-button
                  >
                </div>
              } @else {
                <div class="controls">
                  <ion-input
                    type="number"
                    inputmode="decimal"
                    [label]="amountLabel(line)"
                    [disabled]="disabled()"
                    [value]="draft().textOf(line)"
                    (ionInput)="draft().type(line, $event.detail.value ?? '')"
                  ></ion-input>
                  @if (draft().isMoved(line)) {
                    <ion-button
                      fill="clear"
                      [disabled]="disabled()"
                      (click)="draft().undo(line)"
                      i18n="@@packing.undo"
                      >Undo</ion-button
                    >
                  } @else if (line.quantity > 0) {
                    <ion-button
                      fill="clear"
                      color="danger"
                      [disabled]="disabled()"
                      (click)="draft().type(line, '0')"
                      i18n="@@packing.takeOut"
                      >Take out</ion-button
                    >
                    @if (order().substitution !== 'refuse') {
                      <ion-button
                        fill="clear"
                        [disabled]="disabled()"
                        (click)="replace.emit(line)"
                        i18n="@@packing.replace"
                        >Replace</ion-button
                      >
                    }
                  }
                </div>
                @if (draft().isUnreadable(line)) {
                  <ion-note color="danger" role="alert" i18n="@@packing.notAQuantity"
                    >Enter a quantity, or 0 to take it out.</ion-note
                  >
                }
              }
            }
          </div>
        </ion-item>
      }

      @for (product of draft().beside(); track product.productId) {
        <ion-item data-testid="addition">
          <ion-label>
            <strong>{{ product.name }}</strong>
            <p i18n="@@packing.toBeAdded">
              {{ product.quantity | quantity: product.unit }}, to be added
            </p>
          </ion-label>
          <ion-button
            slot="end"
            fill="clear"
            [disabled]="disabled()"
            (click)="draft().unpick(product)"
            i18n="@@packing.undo"
            >Undo</ion-button
          >
        </ion-item>
      }
    </ion-list>
  `,
  styles: `
    .line {
      width: 100%;
      padding: 0.5rem 0;
    }
    .line p {
      margin: 0.25rem 0 0;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem;
    }
    .controls ion-input {
      flex: 1 1 8rem;
    }
  `,
})
export class PackingLinesComponent {
  private readonly locale = inject(LOCALE_ID);

  readonly order = input.required<PackingOrder>();
  readonly draft = input.required<PackingDraft>();
  /** The ids of the lines already in the bag. */
  readonly ticked = input.required<ReadonlySet<string>>();
  readonly editable = input.required<boolean>();
  readonly disabled = input.required<boolean>();

  readonly tick = output<PackingLine>();
  readonly replace = output<PackingLine>();

  protected readonly nameOf = productNameOf;

  protected amountLabel(line: PackingLine): string {
    return packedLabel(line.unit, this.locale);
  }

  /** The name of the line this one was packed in place of, or null. */
  protected replacedBy(line: PackingLine): string | null {
    const replaced = this.order().lines.find((other) => other.lineId === line.replacesLineId);
    return replaced === undefined ? null : productNameOf(replaced);
  }
}
