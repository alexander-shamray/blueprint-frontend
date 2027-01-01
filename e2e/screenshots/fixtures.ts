import type {
  Address,
  CursorPage,
  Money,
  OrderDetail,
  OrderLineDetail,
  OrderQuote,
  OrderReceipts,
  OrderSummary,
  OwnProduct,
  PackingOrder,
  PackingQueueOrder,
  ProductSummary,
} from '../../src/app/core/api/types';

/** The instant every page is drawn at, which the dates below are written against. */
export const NOW = '2026-12-14T08:20:00Z';

const PLACED_AT = '2026-12-14T08:00:00Z';
const CLAIM_LAPSES_AT = '2026-12-14T08:40:00Z';
export const PRODUCT_ID = '0199b0c4-0000-7000-8000-000000000001';
export const PLACED_ID = '0199b0c4-0000-7000-8000-0000000000a1';
export const DELIVERED_ID = '0199b0c4-0000-7000-8000-0000000000a2';
export const PACKING_ID = '0199b0c4-0000-7000-8000-0000000000a3';

/** In the page itself, so that no image host is asked for it. */
const PICTURE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3" width="400" height="300">' +
    '<path fill="#f2b134" d="M0 0h4v3H0z"/><path fill="#1c4587" d="M1 1h2v2H1z"/></svg>',
)}`;

const euros = (amount: number): Money => ({ amount, currency: 'EUR' });
const wholeOf = <T>(items: readonly T[]): CursorPage<T> => ({ items, nextCursor: null });

const LAMP: ProductSummary = {
  productId: PRODUCT_ID,
  name: 'Desk lamp',
  thumbnailUrl: PICTURE,
  amount: 39.9,
  currency: 'EUR',
  publishedAt: '2026-12-01T09:00:00Z',
  quantityAvailable: 12,
  unit: 'C62',
  quantityStep: 1,
};

const APPLES: ProductSummary = {
  ...LAMP,
  productId: '0199b0c4-0000-7000-8000-000000000002',
  name: 'Apples',
  thumbnailUrl: null,
  amount: 3.2,
  quantityAvailable: null,
  unit: 'KGM',
  quantityStep: 0.5,
};

const VASE: ProductSummary = {
  ...LAMP,
  productId: '0199b0c4-0000-7000-8000-000000000003',
  name: 'Hand-thrown stoneware vase with a name long enough to wrap on a phone',
  thumbnailUrl: null,
  amount: 1250,
  quantityAvailable: 0,
};

export const product = LAMP;
export const catalogue = wholeOf([LAMP, APPLES, VASE]);

const OWN_LAMP: OwnProduct = {
  productId: LAMP.productId,
  name: LAMP.name,
  thumbnailUrl: PICTURE,
  amount: 39.9,
  currency: 'EUR',
  publishedAt: LAMP.publishedAt,
  withdrawnAt: null,
  status: 'Published',
  quantityAvailable: 12,
};

export const ownProducts = wholeOf<OwnProduct>([
  OWN_LAMP,
  {
    ...OWN_LAMP,
    productId: 'own-2',
    name: 'Draft stool',
    thumbnailUrl: null,
    amount: null,
    currency: null,
    status: 'Draft',
  },
  { ...OWN_LAMP, productId: 'own-3', name: 'Old clock', thumbnailUrl: null, withdrawnAt: '2026-12-10T10:30:00Z' },
]);

export const address: Address = {
  line1: '1 Example Street',
  line2: null,
  city: 'Doha',
  postalCode: '00000',
  country: 'QA',
};

export const quote: OrderQuote = {
  currency: 'EUR',
  pricesIncludeTax: true,
  lines: [
    {
      productId: LAMP.productId,
      productName: LAMP.name,
      unit: 'C62',
      quantity: 1,
      unitPrice: 39.9,
      lineTotal: 39.9,
      discount: 4,
      tax: 5.98,
    },
    {
      productId: APPLES.productId,
      productName: APPLES.name,
      unit: 'KGM',
      quantity: 0.5,
      unitPrice: 3.2,
      lineTotal: 1.6,
      discount: 0,
      tax: 0.27,
    },
  ],
  charges: [{ kind: 'delivery', amount: 4.9, discount: 0, tax: 0.82 }],
  subtotal: 41.5,
  discount: 4,
  chargesTotal: 4.9,
  tax: 7.07,
  total: 42.4,
  upperBound: 42.56,
};

const LINES: readonly OrderLineDetail[] = quote.lines.map((line) => ({
  productId: line.productId,
  productName: line.productName,
  lineTotal: euros(line.lineTotal),
  quantity: line.quantity,
  unitPrice: euros(line.unitPrice),
  unit: line.unit,
  orderedQuantity: line.quantity,
  discount: euros(line.discount),
  tax: euros(line.tax),
}));

const DELIVERED: OrderDetail = {
  orderId: DELIVERED_ID,
  status: 'delivered',
  timeline: {
    placed: '2026-12-08T09:00:00Z',
    confirmed: '2026-12-08T09:01:00Z',
    dispatched: '2026-12-09T15:30:00Z',
    delivered: '2026-12-11T11:45:00Z',
    cancelled: null,
  },
  refunded: false,
  refundedAt: null,
  cancellable: false,
  total: euros(quote.total),
  lines: LINES,
  asOf: '2026-12-11T11:45:05Z',
  payment: { authorisedAt: '2026-12-08T09:00:30Z', amount: euros(42.56), refundedAmount: null },
  shipment: {
    trackingNumber: 'TRACK-0001',
    dispatchedAt: '2026-12-09T15:30:00Z',
    deliveredAt: '2026-12-11T11:45:00Z',
  },
  authorisationAmount: euros(quote.upperBound),
  packedAt: '2026-12-09T14:00:00Z',
  proposal: null,
  breakdown: {
    subtotal: euros(quote.subtotal),
    discount: euros(quote.discount),
    chargesTotal: euros(quote.chargesTotal),
    tax: euros(quote.tax),
    pricesIncludeTax: true,
    charges: [{ kind: 'delivery', amount: euros(4.9), discount: euros(0), tax: euros(0.82) }],
  },
  receiptIssuedAt: '2026-12-09T14:00:10Z',
};

export const deliveredOrder = DELIVERED;

export const placedOrder: OrderDetail = {
  ...DELIVERED,
  orderId: PLACED_ID,
  status: 'confirmed',
  timeline: {
    placed: PLACED_AT,
    confirmed: '2026-12-14T08:01:00Z',
    dispatched: null,
    delivered: null,
    cancelled: null,
  },
  cancellable: true,
  asOf: '2026-12-14T08:01:05Z',
  shipment: null,
  packedAt: null,
  receiptIssuedAt: null,
};

const OUT_OF_STOCK: OrderSummary = {
  ...DELIVERED,
  orderId: 'order-3',
  status: 'out_of_stock',
  timeline: { ...DELIVERED.timeline, dispatched: null, delivered: null, cancelled: '2026-12-08T09:02:00Z' },
};

export const orders = wholeOf<OrderSummary>([placedOrder, DELIVERED, OUT_OF_STOCK]);

export const receipts: OrderReceipts = {
  orderId: DELIVERED_ID,
  receipts: [
    {
      receiptId: 'receipt-1',
      kind: 'sale',
      state: 'issued',
      amount: quote.total,
      currency: 'EUR',
      issuedAt: '2026-12-09T14:00:10Z',
      fiscalReference: 'FR-0001',
      verificationUrl: 'https://receipts.example.invalid/1',
      verificationCode: 'ABCD-1234',
    },
  ],
};

export const packingQueue = wholeOf<PackingQueueOrder>([
  {
    orderId: PACKING_ID,
    placedAt: PLACED_AT,
    lineCount: 2,
    claimedBy: 'caller',
    claimLapsesAt: CLAIM_LAPSES_AT,
    proposalOpen: false,
  },
  {
    orderId: '0199b0c4-0000-7000-8000-0000000000b4',
    placedAt: PLACED_AT,
    lineCount: 5,
    claimedBy: null,
    claimLapsesAt: null,
    proposalOpen: true,
  },
]);

export const packingOrder: PackingOrder = {
  orderId: PACKING_ID,
  placedAt: PLACED_AT,
  currency: 'EUR',
  heldAmount: quote.upperBound,
  total: quote.total,
  revision: 1,
  claimedBy: 'caller',
  claimLapsesAt: CLAIM_LAPSES_AT,
  substitution: 'ask',
  lines: [
    {
      lineId: 'line-1',
      productId: LAMP.productId,
      productName: LAMP.name,
      unit: 'C62',
      quantityStep: 1,
      orderedQuantity: 1,
      quantity: 1,
      upperBound: 1,
      replacesLineId: null,
    },
    {
      lineId: 'line-2',
      productId: APPLES.productId,
      productName: APPLES.name,
      unit: 'KGM',
      quantityStep: 0.5,
      orderedQuantity: 0.5,
      quantity: 0.5,
      upperBound: 0.55,
      replacesLineId: null,
    },
  ],
  proposal: null,
};
