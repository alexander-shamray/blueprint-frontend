import { Money, OrderDetail, OrderLineDetail } from '@core/api/types';

/**
 * How often an order that may still change is read again while it is on screen. A
 * proposal ends on the platform's own limit, which is minutes, and nothing else tells
 * the buyer that one is open (`client-architecture.md` §23).
 */
export const AMENDABLE_READ_MS = 15_000;

/** Whether a packer may still change what the order holds: before it is packed, and before it ended. */
export function canBeAmended(order: OrderDetail): boolean {
  return (order.status === 'placed' || order.status === 'confirmed') && order.packedAt === null;
}

/**
 * The most the order may come to without the buyer's agreement, while it can still
 * change and only where that is above its total. Two of the server's numbers are
 * compared, and neither is computed (`client-architecture.md` §9).
 */
export function upperBound(order: OrderDetail): Money | null {
  const most = order.authorisationAmount;
  if (most === null || order.total === null || !canBeAmended(order)) return null;
  return most.amount > order.total.amount ? most : null;
}

/** How a line differs from what was asked for; null where it does not, or the row cannot say. */
export type LineChange = 'added' | 'removed' | 'changed';

export function changeOf(line: OrderLineDetail): LineChange | null {
  if (line.orderedQuantity === null || line.orderedQuantity === line.quantity) return null;
  if (line.orderedQuantity === 0) return 'added';
  return line.quantity === 0 ? 'removed' : 'changed';
}
