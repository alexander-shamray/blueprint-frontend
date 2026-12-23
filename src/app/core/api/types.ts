/**
 * The wire shapes, hand-written, one interface per backend record (spec §3,
 * "Types"). `e2e/wire-drift.ts` reads the file and symbol each comment cites, so
 * a BFF type that loses its citation fails there (`client-architecture.md` §14).
 */

/** Common.Application/CursorPage.cs — `CursorPage<T>`. Null `nextCursor` is the last page. */
export interface CursorPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/**
 * Catalog.Application/Products/GetProducts/ProductSummaryDto.cs — `ProductSummaryDto`.
 * The listing's row, and the opening members of the read by id's `ProductPageDto`,
 * the schema `e2e/wire-drift.ts` holds it to (`client-architecture.md` §12).
 */
export interface ProductSummary {
  readonly productId: string;
  readonly name: string;
  readonly thumbnailUrl: string | null;
  readonly amount: number;
  readonly currency: string;
  /** DateTimeOffset on the wire; the client only ever displays it. */
  readonly publishedAt: string;
  /**
   * Inventory's level as Catalog last projected it: a hint, not a reservation.
   * Null is "never reported" and not "none", so a screen that showed it as out of
   * stock would refuse a product nobody has counted (`client-architecture.md` §12).
   */
  readonly quantityAvailable: number | null;
  /** The unit `amount` is the price of one of, and every quantity's: a code as `PIECE_UNIT` is. */
  readonly unit: string;
  /** A quantity is a positive multiple of it, or the quote and the order answer 422. */
  readonly quantityStep: number;
}

/**
 * Common.Domain/UnitsOfMeasure.cs — `Piece`, UN/CEFACT Recommendation 20's "one".
 * A product sold by the piece is the default, and every other code is a measure.
 */
export const PIECE_UNIT = 'C62';

/** Catalog.Application/Products/PublishProduct/PublishProductCommand.cs — `PublishProductCommand`. */
export interface PublishProductCommand {
  readonly commandId: string;
  readonly name: string;
  /**
   * The `key` of a stored `ProductImageUpload`, never a URL; omitted for no image.
   * The backend ignores a member it does not bind, so a `thumbnailUrl` here would
   * publish the product bare and report success (`client-architecture.md` §12).
   */
  readonly imageKey?: string;
  /**
   * `decimal?` on the backend, so that an omitted amount is a 400 and does not
   * bind as 0 and publish a free product. Zero is a legal price, so a blank field
   * must never be sent as one (`client-architecture.md` §12).
   */
  readonly amount: number;
  readonly currency: string;
}

/**
 * Catalog.Application/Products/GetOwnProducts/OwnProductDto.cs — `OwnProductDto`.
 * The listing's row with `withdrawnAt` and `status`: a seller's own list keeps a withdrawn
 * product and a priceless draft, which the listing leaves out (`client-architecture.md` §12).
 */
export interface OwnProduct {
  readonly productId: string;
  readonly name: string;
  readonly thumbnailUrl: string | null;
  /** Null, with `currency`, on a draft not yet priced (backend ADR-293). */
  readonly amount: number | null;
  readonly currency: string | null;
  readonly publishedAt: string;
  /** Null while the product is on sale. A withdrawal is final, so a stamped row never clears. */
  readonly withdrawnAt: string | null;
  /** A draft is on no public read until its seller publishes it. */
  readonly status: 'Draft' | 'Published';
  /** `ProductSummary.quantityAvailable`'s null: never reported, not none. */
  readonly quantityAvailable: number | null;
}

/**
 * Catalog.Api/Endpoints/ProductEndpoints.cs — `WithdrawProductRequest`. The
 * product is the route's, so the body is the key alone, under the same
 * idempotency a publish has (backend ADR-058).
 */
export interface WithdrawProductRequest {
  readonly commandId: string;
}

/**
 * Catalog.Api/Endpoints/ProductEndpoints.cs — `ChangePriceRequest`. The
 * currency is the product's own, sent back as the listing gave it: a price
 * cannot change currency (`product.currency_fixed`, 422).
 */
export interface ChangePriceRequest {
  readonly commandId: string;
  readonly amount: number;
  readonly currency: string;
}

/**
 * Web.Bff/ProductImages/ProductImageUploadRequest.cs — `ProductImageUploadRequest`.
 * The allowed types and the size bound are the BFF validator's and are not
 * repeated here: past them it answers a 400, which the form shows under the image.
 */
export interface ProductImageUploadRequest {
  readonly contentType: string;
  readonly sizeBytes: number;
}

/**
 * Web.Bff/ProductImages/ProductImageUploads.cs — `ProductImageUpload`. A
 * pre-signed `PUT` to the object store, a host that is not the gateway
 * (`client-architecture.md` §11).
 */
export interface ProductImageUpload {
  readonly uploadUrl: string;
  /**
   * What the signature covers: `Content-Type` and `Content-Length`. The browser
   * forbids a script to set the second, and sets it from the body, so the body
   * must be the file whose size was declared.
   */
  readonly headers: Readonly<Record<string, string>>;
  /** `uploads/{sellerId}/{guid}.{ext}`, which `PublishProductCommand.imageKey` carries. */
  readonly key: string;
  /** Five minutes after the issue; the client uploads at once and never waits on it. */
  readonly expiresAt: string;
}

/** Ordering.Application/Orders/PlaceOrder/PlaceOrderCommand.cs — `PlaceOrderItem`. */
export interface PlaceOrderItem {
  readonly productId: string;
  readonly quantity: number;
}

/** Ordering.Application/Orders/PlaceOrder/PlaceOrderCommand.cs — `AddressDto`. */
export interface Address {
  readonly line1: string;
  readonly line2: string | null;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
}

/**
 * Ordering.Application/Orders/SubstitutionPolicies.cs: what may be done about a product
 * that has run out. A union and not a list, so `e2e/wire-drift.ts` can read its values.
 */
export type SubstitutionPolicy = 'allow' | 'ask' | 'refuse';

/**
 * Ordering.Application/Orders/QuoteOrder/QuoteOrderQuery.cs — `QuoteOrderQuery`: what an
 * order would hold, under the order's own rules. None of its limits is copied here, because
 * a copy drifts (`client-architecture.md` §12).
 */
export interface QuoteOrderQuery {
  readonly items: readonly PlaceOrderItem[];
  readonly shippingAddress: Address;
  readonly currency: string;
  /** What the customer typed; one the platform refuses is a 422 that names it. */
  readonly codes: readonly string[];
}

/** Ordering.Application/Orders/QuoteOrder/OrderQuote.cs — `QuotedLine`. */
export interface QuotedLine {
  readonly productId: string;
  /** Null where no event naming the product has reached Ordering. */
  readonly productName: string | null;
  readonly unit: string;
  /** Summed where several items named the product. */
  readonly quantity: number;
  readonly unitPrice: number;
  /** Before `discount` and any tax added to it; computed there (`client-architecture.md` §9). */
  readonly lineTotal: number;
  readonly discount: number;
  readonly tax: number;
}

/** Ordering.Application/Orders/QuoteOrder/OrderQuote.cs — `QuotedCharge`; `ChargeFacts.kind`'s codes. */
export interface QuotedCharge {
  readonly kind: string;
  /** Before `discount` and any tax added to it. */
  readonly amount: number;
  readonly discount: number;
  readonly tax: number;
}

/**
 * Ordering.Application/Orders/QuoteOrder/OrderQuote.cs — `OrderQuote`: an order's whole
 * breakdown, every amount in `currency`, shown as sent and never recomputed
 * (`client-architecture.md` §25).
 */
export interface OrderQuote {
  readonly currency: string;
  readonly pricesIncludeTax: boolean;
  readonly lines: readonly QuotedLine[];
  readonly charges: readonly QuotedCharge[];
  readonly subtotal: number;
  /** Off the lines and the charges together, a positive amount. */
  readonly discount: number;
  readonly chargesTotal: number;
  /** Already in the amounts where `pricesIncludeTax`, and added to them otherwise. */
  readonly tax: number;
  readonly total: number;
  /**
   * The most the order may be charged without the customer's agreement: each line at the
   * top of its product's tolerance. Equal to `total` where nothing is weighed.
   */
  readonly upperBound: number;
}

/**
 * Ordering.Application/Orders/PlaceOrder/PlaceOrderCommand.cs — `PlaceOrderCommand`.
 * There is no customerId on purpose: the backend binds the subject of a write
 * from the principal and never from the request.
 */
export interface PlaceOrderCommand {
  readonly commandId: string;
  readonly items: readonly PlaceOrderItem[];
  readonly shippingAddress: Address;
  readonly currency: string;
  readonly substitution: SubstitutionPolicy;
  readonly codes: readonly string[];
  /** `OrderQuote.total` as shown: an order that costs more is refused, `order.total_changed`. */
  readonly quotedTotal: number;
  /** `OrderQuote.upperBound`, on the same terms. */
  readonly quotedUpperBound: number;
}

/** Ordering.Api/Endpoints/OrderEndpoints.cs — `CancelOrderRequest`. */
export interface CancelOrderRequest {
  readonly reason: CancelOrderReason;
}

/**
 * Common.Contracts/Ordering/V1/Commands.cs — `CancelReasons`, in the backend's
 * declaration order. The list is closed: a code the backend does not know is a
 * 400 keyed `Reason`.
 */
export const CANCEL_REASONS = [
  'out_of_stock',
  'stock_timeout',
  'payment_declined',
  'payment_timeout',
  'customer_request',
] as const;

export type CancelReason = (typeof CANCEL_REASONS)[number];

/**
 * What `POST /v1/orders/{id}/cancel` accepts. Every other `CancelReasons` code is
 * refused as an unknown one is (backend ADR-087), because only the platform can
 * state it (`client-architecture.md` §12).
 */
export type CancelOrderReason = Extract<CancelReason, 'customer_request'>;

/** Web.Bff/Orders/OrderResponses.cs — `Money`. The server's numbers; the client formats, never computes. */
export interface Money {
  readonly amount: number;
  readonly currency: string;
}

/**
 * Web.Bff/Orders/BuyerStatuses.cs — the closed vocabulary of backend §10.7, lowest
 * rank first. The BFF computes these, they are not saga states, and the client
 * derives none of its own (`client-architecture.md` §7).
 */
export const BUYER_STATUSES = [
  'placed',
  'confirmed',
  'dispatched',
  'cancelled',
  'out_of_stock',
  'declined',
  'delivered',
] as const;

export type BuyerStatus = (typeof BUYER_STATUSES)[number];

/**
 * The three members one `OrderCancelled` decides between, sharing one rank
 * (`BuyerStatus.Of`). A screen that draws an order's ending reads them here
 * rather than restating them.
 */
export const CANCELLATION_STATUSES: readonly BuyerStatus[] = [
  'cancelled',
  'out_of_stock',
  'declined',
];

/**
 * Where an order's stream is closed, since no later event moves it. A cancellation
 * is not here: `delivered` outranks it and events are absorbed in any order, so a
 * cancelled order can still read delivered (`client-architecture.md` §7).
 */
export const TERMINAL_STATUSES: readonly BuyerStatus[] = ['delivered'];

/** Web.Bff/Orders/OrderResponses.cs — `OrderTimeline`. Keyed by name, so a screen never draws by position. */
export interface OrderTimeline {
  /** DateTimeOffset on the wire, each one; the client displays them and does no arithmetic on them. */
  readonly placed: string | null;
  readonly confirmed: string | null;
  readonly dispatched: string | null;
  readonly delivered: string | null;
  readonly cancelled: string | null;
}

/**
 * Web.Bff/Orders/OrderResponses.cs — `OrderLineSummary`. `productName` is
 * null whenever the BFF never saw the product's Catalog event, which backend
 * §10.7 calls ordinary, so a screen needs words for it.
 */
export interface OrderLineSummary {
  readonly productId: string;
  readonly productName: string | null;
  readonly lineTotal: Money;
}

/**
 * Web.Bff/Orders/OrderResponses.cs — `OrderSummary`. `status` is a `string` and
 * not a `BuyerStatus` on purpose: a screen that meets a member outside the set
 * renders it as sent, and the narrower type would say that none can arrive.
 */
export interface OrderSummary {
  readonly orderId: string;
  readonly status: string;
  readonly timeline: OrderTimeline;
  /** Beside the status, not a member of it: a refund follows a cancellation and must not hide which one. */
  readonly refunded: boolean;
  readonly refundedAt: string | null;
  /**
   * A hint and not an authority (backend §10.7): it comes from a projection that
   * lags `Order.Cancel`, so it can read true while the command answers 422. It
   * chooses what to offer; the cancel's own answer is still handled.
   */
  readonly cancellable: boolean;
  /** Null, and `lines` empty, while no placed or confirmed event has priced the order. */
  readonly total: Money | null;
  readonly lines: readonly OrderLineSummary[];
  /** The BFF's clock at the row's last write: when it last learned, not that nothing followed. */
  readonly asOf: string;
}

/** Web.Bff/Orders/OrderResponses.cs — `OrderLineDetail`. */
export interface OrderLineDetail extends OrderLineSummary {
  /** What the line holds now: what was packed, once the order is. Zero on a line taken out. */
  readonly quantity: number;
  readonly unitPrice: Money;
  /** Null, as `orderedQuantity` is, on a row older than the member. */
  readonly unit: string | null;
  /** What was asked for at checkout; zero on a line added while packing. */
  readonly orderedQuantity: number | null;
  /** A positive amount off `lineTotal`. Null, as `tax` is, on a row older than the member. */
  readonly discount: Money | null;
  readonly tax: Money | null;
}

/**
 * Web.Bff/Orders/OrderResponses.cs — `ChargeFacts`: what the order costs beside its lines.
 * `kind` is an open code, so one the client has no words for is shown as sent.
 */
export interface ChargeFacts {
  readonly kind: string;
  /** Before `discount` and any tax added to it. */
  readonly amount: Money;
  readonly discount: Money;
  readonly tax: Money;
}

/** Web.Bff/Orders/OrderResponses.cs — `BreakdownFacts`: what the total is made of. */
export interface BreakdownFacts {
  readonly subtotal: Money;
  /** Off the lines and the charges together, a positive amount. */
  readonly discount: Money;
  readonly chargesTotal: Money;
  /** Already in the prices where `pricesIncludeTax`, and added to them otherwise. */
  readonly tax: Money;
  readonly pricesIncludeTax: boolean;
  readonly charges: readonly ChargeFacts[];
}

/** Web.Bff/Orders/OrderResponses.cs — `PaymentFacts`. A decline has none; the status says so. */
export interface PaymentFacts {
  readonly authorisedAt: string | null;
  readonly amount: Money | null;
  readonly refundedAmount: Money | null;
}

/** Web.Bff/Orders/OrderResponses.cs — `ShipmentFacts`. Two milestones and a number; there is no tracking feed. */
export interface ShipmentFacts {
  readonly trackingNumber: string | null;
  readonly dispatchedAt: string | null;
  readonly deliveredAt: string | null;
}

/** Web.Bff/Orders/OrderResponses.cs — `ProposalLine`: one line the proposal would change. */
export interface ProposalLine {
  readonly productId: string;
  readonly productName: string | null;
  readonly unit: string | null;
  /** Zero on a line the proposal would add. */
  readonly currentQuantity: number;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly lineTotal: Money;
  readonly replacesProductId: string | null;
}

/**
 * Web.Bff/Orders/OrderResponses.cs — `ProposalFacts`: a change to a confirmed order that
 * waits on the buyer. The projection lags its end, so Ordering's answer is what decides.
 */
export interface ProposalFacts {
  readonly proposalId: string;
  /** What the whole order would come to, the lines it leaves alone included. */
  readonly total: Money;
  readonly proposedAt: string;
  readonly expiresAt: string;
  readonly lines: readonly ProposalLine[];
}

/** Web.Bff/Orders/OrderResponses.cs — `OrderDetail`, the answer to `GET /bff/v1/orders/{id}`. */
export interface OrderDetail extends Omit<OrderSummary, 'lines'> {
  readonly lines: readonly OrderLineDetail[];
  readonly payment: PaymentFacts | null;
  readonly shipment: ShipmentFacts | null;
  /** `OrderQuote.upperBound` as the order fixed it; null on a row older than it. */
  readonly authorisationAmount: Money | null;
  /** When the content became final. Null until then, and on a row older than the member. */
  readonly packedAt: string | null;
  /** The one open proposal, if any. */
  readonly proposal: ProposalFacts | null;
  /** Null where the row cannot say what makes up the total it shows. */
  readonly breakdown: BreakdownFacts | null;
  /** When its newest receipt was issued; `OrderReceipts` is what the receipts say. */
  readonly receiptIssuedAt: string | null;
}

/**
 * Receipts.Application/Orders/GetReceipts/OrderReceiptsView.cs — `ReceiptView`. `kind` and
 * `state` are each a `string` for the reason `OrderSummary.status` is. Its refusal reason is
 * staff's and always null to a customer, so it is left out.
 */
export interface Receipt {
  readonly receiptId: string;
  /** `sale` or `refund`. */
  readonly kind: string;
  /** `pending`, `issued`, `refused` or `abandoned`. */
  readonly state: string;
  readonly amount: number;
  readonly currency: string;
  readonly issuedAt: string | null;
  readonly fiscalReference: string | null;
  /** Whoever holds this, or the code, can open the receipt, so neither is stored or logged. */
  readonly verificationUrl: string | null;
  readonly verificationCode: string | null;
}

/** Receipts.Application/Orders/GetReceipts/OrderReceiptsView.cs — `OrderReceiptsView`, the sale's first. */
export interface OrderReceipts {
  readonly orderId: string;
  readonly receipts: readonly Receipt[];
}

/**
 * Catalog.Api/CatalogPermissions.cs and Ordering.Api/OrderingPermissions.cs: claims,
 * not roles (`client-architecture.md` §3). There is no `catalog:read` or
 * `orders:read`: the listing is anonymous and the order read asks for a session (§7).
 */
export const PERMISSIONS = {
  catalogWrite: 'catalog:write',
  ordersWrite: 'orders:write',
  ordersCancel: 'orders:cancel',
  ordersFulfil: 'orders:fulfil',
} as const;

/** Whose an order being packed is, and never who (Ordering's `PackingClaimColumns`). */
export type PackingClaimant = 'caller' | 'another';

/**
 * Ordering.Application/Orders/Packing/GetPackingQueue/GetPackingQueueQuery.cs — `PackingQueueOrder`.
 * Nothing of the customer's is in it, nor in any packing read (`client-architecture.md` §24).
 */
export interface PackingQueueOrder {
  readonly orderId: string;
  readonly placedAt: string;
  /** Every line, one lowered to zero included. */
  readonly lineCount: number;
  readonly claimedBy: PackingClaimant | null;
  readonly claimLapsesAt: string | null;
  readonly proposalOpen: boolean;
}

/** Ordering.Application/Orders/Packing/GetPackingOrder/PackingOrder.cs — `PackingLine`. */
export interface PackingLine {
  readonly lineId: string;
  readonly productId: string;
  readonly productName: string | null;
  readonly unit: string;
  readonly quantityStep: number | null;
  readonly orderedQuantity: number;
  readonly quantity: number;
  /** The most it may be packed as without asking the customer. */
  readonly upperBound: number;
  readonly replacesLineId: string | null;
}

/** Ordering.Application/Orders/Packing/GetPackingOrder/PackingOrder.cs — `PackingProposalLine`. */
export interface PackingProposalLine {
  readonly lineId: string;
  readonly productId: string;
  readonly productName: string | null;
  readonly unit: string;
  /** What the line would hold: zero for one taken out. */
  readonly quantity: number;
  readonly replacesLineId: string | null;
}

/**
 * Ordering.Application/Orders/Packing/GetPackingOrder/PackingOrder.cs — `PackingProposal`.
 * The last change put to the customer, open or ended; `state` is a `string` for the
 * reason `OrderSummary.status` is.
 */
export interface PackingProposal {
  /** The id of the amendment that was proposed. */
  readonly proposalId: string;
  readonly state: string;
  readonly total: number;
  readonly proposedAt: string;
  readonly expiresAt: string;
  readonly closedAt: string | null;
  readonly lines: readonly PackingProposalLine[];
}

/** Ordering.Application/Orders/Packing/GetPackingOrder/PackingOrder.cs — `PackingOrder`. */
export interface PackingOrder {
  readonly orderId: string;
  readonly placedAt: string;
  readonly currency: string;
  /** What no amended total may pass, with the customer's agreement or without it. */
  readonly heldAmount: number;
  readonly total: number;
  /** Moved by every amendment applied. */
  readonly revision: number;
  readonly claimedBy: PackingClaimant | null;
  readonly claimLapsesAt: string | null;
  readonly substitution: SubstitutionPolicy;
  readonly lines: readonly PackingLine[];
  readonly proposal: PackingProposal | null;
}

/** Ordering.Application/Orders/Packing/FindPackingProducts/FindPackingProductsQuery.cs — `PackingPrice`. */
export interface PackingPrice {
  readonly amount: number;
  readonly currency: string;
}

/** Ordering.Application/Orders/Packing/FindPackingProducts/FindPackingProductsQuery.cs — `PackingProduct`. */
export interface PackingProduct {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly quantityStep: number;
  /** One for each currency the product can be ordered in, never empty. */
  readonly prices: readonly PackingPrice[];
}

/** Ordering.Application/Orders/AmendOrder/AmendOrderCommand.cs — `AmendedQuantity`. */
export interface AmendedQuantity {
  readonly lineId: string;
  readonly quantity: number;
}

/** Ordering.Application/Orders/AmendOrder/AmendOrderCommand.cs — `AddedProduct`. No price travels. */
export interface AddedProduct {
  readonly productId: string;
  readonly quantity: number;
  /** The line it goes in place of, which the amendment then does not name too. */
  readonly replacesLineId: string | null;
}

/** Ordering.Api/Endpoints/PackingEndpoints.cs — `AmendOrderRequest`. */
export interface AmendOrderRequest {
  /** A repeat of one the order holds is a success that changes nothing. */
  readonly amendmentId: string;
  readonly lines: readonly AmendedQuantity[];
  readonly added: readonly AddedProduct[];
}
