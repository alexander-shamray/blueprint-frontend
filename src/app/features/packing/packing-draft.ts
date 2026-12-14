import { Signal, computed, signal } from '@angular/core';
import { AmendOrderRequest, PackingLine, PackingOrder } from '@core/api/types';

/** A product the packer chose to put on the order, beside its lines or in place of one. */
export interface PickedProduct {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly replacesLineId: string | null;
}

/** A quantity as typed, or null for anything that is not one. */
export function parseQuantity(text: string): number | null {
  const quantity = text.trim() === '' ? Number.NaN : Number(text);
  return Number.isFinite(quantity) && quantity >= 0 ? quantity : null;
}

/**
 * What the packer has changed and not sent yet, in memory and nowhere else
 * (`client-architecture.md` §24). It goes as one amendment. Nothing here refuses: the
 * bounds, the policy and the amount held are the platform's to judge.
 */
export class PackingDraft {
  /**
   * By line id, as typed. Kept as text and kept even where it equals the line's
   * quantity, or the field would be rewritten between `2.0` and `2.05`.
   */
  private readonly typed = signal<ReadonlyMap<string, string>>(new Map());
  private readonly pickedState = signal<readonly PickedProduct[]>([]);
  private readonly id = signal(crypto.randomUUID() as string);

  readonly picked = this.pickedState.asReadonly();
  readonly beside = computed(() => this.pickedState().filter((p) => p.replacesLineId === null));

  /**
   * One per content: kept for a retry and replaced by every edit. The platform answers
   * an id it holds with success and changes nothing, so an edited draft under the old
   * one would read as saved.
   */
  readonly amendmentId = this.id.asReadonly();

  /** The lines whose typed quantity is another than they hold, an unreadable one included. */
  private readonly moved = computed(() =>
    (this.order()?.lines ?? [])
      .filter((line) => this.typed().has(line.lineId))
      .map((line) => ({ line, quantity: parseQuantity(this.textOf(line)) }))
      .filter(({ line, quantity }) => quantity !== line.quantity),
  );

  readonly isEmpty = computed(() => this.moved().length === 0 && this.pickedState().length === 0);
  readonly isSendable = computed(
    () => !this.isEmpty() && this.moved().every(({ quantity }) => quantity !== null),
  );

  /** Whether the platform is expected to ask the customer. Words a button, and no more. */
  readonly asks = computed(
    () =>
      (this.pickedState().length > 0 && this.order()?.substitution === 'ask') ||
      this.moved().some(
        ({ line, quantity }) =>
          quantity !== null && quantity > line.upperBound && quantity > line.quantity,
      ),
  );

  constructor(private readonly order: Signal<PackingOrder | null>) {}

  textOf(line: PackingLine): string {
    return this.typed().get(line.lineId) ?? String(line.quantity);
  }

  isMoved(line: PackingLine): boolean {
    return this.moved().some((change) => change.line.lineId === line.lineId);
  }

  isUnreadable(line: PackingLine): boolean {
    return parseQuantity(this.textOf(line)) === null;
  }

  replacementOf(line: PackingLine): PickedProduct | null {
    return this.pickedState().find((p) => p.replacesLineId === line.lineId) ?? null;
  }

  type(line: PackingLine, text: string): void {
    if (text === this.textOf(line)) return;
    this.typed.update((typed) => new Map(typed).set(line.lineId, text));
    this.mint();
  }

  /** Puts the line back to what the order holds. */
  undo(line: PackingLine): void {
    this.forgetTyped(line.lineId);
    this.mint();
  }

  /** A replaced line is zeroed by its replacement, so the amendment may not name it as well. */
  pick(product: PickedProduct): void {
    if (product.replacesLineId !== null) this.forgetTyped(product.replacesLineId);
    this.pickedState.update((picked) => [...picked, product]);
    this.mint();
  }

  unpick(product: PickedProduct): void {
    this.pickedState.update((picked) => picked.filter((p) => p !== product));
    this.mint();
  }

  reset(): void {
    this.typed.set(new Map());
    this.pickedState.set([]);
    this.mint();
  }

  amendment(): AmendOrderRequest {
    return {
      amendmentId: this.id(),
      lines: this.moved().flatMap(({ line, quantity }) =>
        quantity === null ? [] : [{ lineId: line.lineId, quantity }],
      ),
      added: this.pickedState().map(({ productId, quantity, replacesLineId }) => ({
        productId,
        quantity,
        replacesLineId,
      })),
    };
  }

  private forgetTyped(lineId: string): void {
    this.typed.update((typed) => new Map([...typed].filter(([id]) => id !== lineId)));
  }

  private mint(): void {
    this.id.set(crypto.randomUUID());
  }
}
