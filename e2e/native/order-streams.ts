/**
 * What the app's WebView does with an order's status stream: each request for it and its preflight, and
 * each status the placed page draws. All of it is at the device's clock, so the two can be ordered.
 */
import type { Page } from '@playwright/test';

const STREAM_URL = /\/bff\/v1\/orders\/[^/]+\/events$/;

export interface Preflight {
  readonly origin: string | null;
  readonly asked: readonly string[];
  status: number | null;
}

export interface StreamRequest {
  readonly openedAt: number;
  readonly lastEventId: string | null;
  preflight: Preflight | null;
  status: number | null;
  /** `finished` is the server's end of the response; the app's own close is `cancelled`. */
  ended: 'finished' | 'cancelled' | 'failed' | null;
  endedAt: number | null;
}

export interface DrawnStatus {
  readonly at: number;
  readonly status: string;
}

export interface OrderStreams {
  readonly requests: readonly StreamRequest[];
  /** The requests answered with a stream, without the 404s of an order not recorded yet. */
  opened(): readonly StreamRequest[];
  drawn(): Promise<readonly DrawnStatus[]>;
  stop(): Promise<void>;
}

type Recorded = typeof globalThis & { drawnStatuses?: { at: number; status: string }[] };

/** Runs in the WebView, so it closes over nothing. */
function recordStatuses(): void {
  const drawn: { at: number; status: string }[] = [];
  (globalThis as Recorded).drawnStatuses = drawn;
  let last = '';
  new MutationObserver(() => {
    const chip = document.querySelector('app-order-placed [data-testid="order-status"]');
    const status = chip?.textContent?.trim() ?? '';
    if (status !== last && status !== '') drawn.push({ at: Date.now(), status });
    last = status;
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
}

function header(headers: Record<string, string>, name: string): string | null {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1] ?? null;
}

/** Watches from now on, so it is called before the order is placed. */
export async function watchOrderStreams(page: Page): Promise<OrderStreams> {
  const requests: StreamRequest[] = [];
  const byId = new Map<string, StreamRequest>();
  const preflights = new Map<string, Preflight>();
  /** What turns DevTools' monotonic seconds into the clock `Date.now()` reads. */
  let offset = 0;

  const session = await page.context().newCDPSession(page);
  session.on('Network.requestWillBeSent', ({ requestId, request, initiator, timestamp, wallTime }) => {
    if (!STREAM_URL.test(request.url)) return;
    if (request.method === 'OPTIONS') {
      const asked = header(request.headers, 'access-control-request-headers') ?? '';
      const preflight = { origin: header(request.headers, 'origin'), asked: asked.split(','), status: null };
      preflights.set(requestId, preflight);
      const asker = byId.get(initiator.requestId ?? '');
      if (asker !== undefined) asker.preflight = preflight;
      return;
    }
    offset = wallTime - timestamp;
    const opened: StreamRequest = {
      openedAt: wallTime * 1000,
      lastEventId: header(request.headers, 'last-event-id'),
      preflight: null,
      status: null,
      ended: null,
      endedAt: null,
    };
    byId.set(requestId, opened);
    requests.push(opened);
  });
  session.on('Network.responseReceived', ({ requestId, response }) => {
    const answered = byId.get(requestId) ?? preflights.get(requestId);
    if (answered !== undefined) answered.status = response.status;
  });
  const end = (requestId: string, ended: StreamRequest['ended'], timestamp: number): void => {
    const request = byId.get(requestId);
    if (request === undefined) return;
    request.ended = ended;
    request.endedAt = (timestamp + offset) * 1000;
  };
  session.on('Network.loadingFinished', ({ requestId, timestamp }) => end(requestId, 'finished', timestamp));
  session.on('Network.loadingFailed', ({ requestId, canceled, timestamp }) =>
    end(requestId, canceled === true ? 'cancelled' : 'failed', timestamp),
  );
  await session.send('Network.enable');
  await page.evaluate(recordStatuses);

  return {
    requests,
    opened: () => requests.filter(({ status }) => status === 200),
    drawn: () => page.evaluate(() => (globalThis as Recorded).drawnStatuses ?? []),
    stop: () => session.detach(),
  };
}
