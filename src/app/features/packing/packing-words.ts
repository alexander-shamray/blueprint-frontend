import { PackingLine, SubstitutionPolicy } from '@core/api/types';
import { unitSymbol } from '@shared/quantity.pipe';

/**
 * An order as two packers name it to each other. The id's end and not its start, which
 * is a timestamp that orders placed together share.
 */
export function orderReference(orderId: string): string {
  return orderId.replaceAll('-', '').slice(-6).toUpperCase();
}

/** A null name is ordinary: none has reached Ordering for that product. */
export function productNameOf(line: Pick<PackingLine, 'productName'>): string {
  return line.productName ?? $localize`:@@orders.unnamed:Unnamed product`;
}

/** What the customer said at checkout about a product that has run out. */
export function policySentence(policy: SubstitutionPolicy): string {
  switch (policy) {
    case 'allow':
      return $localize`:@@packing.policyAllow:The customer takes a substitute without being asked.`;
    case 'refuse':
      return $localize`:@@packing.policyRefuse:The customer takes no substitutes, so nothing can be replaced or added.`;
    default:
      return $localize`:@@packing.policyAsk:The customer is asked before a product is replaced or added.`;
  }
}

/** How the last proposal ended; one this client has no words for is shown as sent. */
export function outcomeSentence(state: string): string {
  switch (state) {
    case 'accepted':
      return $localize`:@@packing.outcomeAccepted:The customer accepted the last change. The lines below hold it.`;
    case 'declined':
      return $localize`:@@packing.outcomeDeclined:The customer declined the last change. The order stayed as it was.`;
    case 'expired':
      return $localize`:@@packing.outcomeExpired:The customer did not answer the last change in time. The order stayed as it was.`;
    case 'withdrawn':
      return $localize`:@@packing.outcomeWithdrawn:The last change was withdrawn. The order stayed as it was.`;
    default:
      return $localize`:@@packing.outcomeOther:The last change ended: ${state}:state:.`;
  }
}

/** The label of a field that takes a packed quantity, with the unit it is in. */
export function packedLabel(unit: string, locale: string): string {
  const symbol = unitSymbol(unit, locale);
  return symbol === null
    ? $localize`:@@packing.packedAmount:Packed`
    : $localize`:@@packing.packedAmountIn:Packed, ${symbol}:unit:`;
}
