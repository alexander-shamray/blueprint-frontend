import { TERMINAL_STATUSES } from '@core/api/types';

/**
 * The wait before the order stream is opened again, which grows while attempts
 * deliver nothing and starts over after an event. The server's `retry:` hint is not
 * read: its one second suits a dropped stream, not a request the gateway refused.
 */
export const ORDER_STREAM = {
  initialMs: 3_000,
  maxMs: 15_000,
  factor: 2,
} as const;

/** The wait after one that lasted `currentMs`: the second step at least, the cap at most. */
export function nextReconnectDelay(currentMs: number): number {
  return Math.min(Math.max(currentMs, ORDER_STREAM.initialMs) * ORDER_STREAM.factor, ORDER_STREAM.maxMs);
}

/** Whether nothing the platform can still say would move this order — the moment a stream is closed. */
export function isTerminal(status: string): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}
