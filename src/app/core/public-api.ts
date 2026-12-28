/**
 * The core package: the gateway's clients and what every request to it passes
 * through (`docs/client-architecture.md` §21). The values in `config/` are the
 * application's own, so only their shape and their token are here.
 */
export * from './api/catalog.api';
export * from './api/order-events';
export * from './api/order-path';
export * from './api/ordering.api';
export * from './api/orders.api';
export * from './api/packing.api';
export * from './api/product-images.api';
export * from './api/receipts.api';
export * from './api/saved-address.api';
export * from './api/sse';
export * from './api/types';
export * from './commands/command-id';
export * from './config/environment.model';
export * from './config/environment.token';
export * from './config/gateway-url';
export * from './errors/error-mapper';
export * from './errors/problem-details';
export * from './errors/rate-limit';
export * from './errors/rate-limit.interceptor';
export * from './errors/request-timeout.interceptor';
export * from './log/client-log';
export * from './log/client-log.interceptor';
export * from './log/client-log.providers';
export * from './network/online-status';
export * from './network/send-after';
