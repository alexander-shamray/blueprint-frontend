import { Injectable } from '@angular/core';
import { ErrorKind } from '../errors/error-mapper';

/**
 * What the client records about itself. No member may carry a credential or a
 * value somebody typed (client-architecture.md §10). The correlation id finds a
 * failure in the backend's logs after the banner that showed it has gone.
 */
export type ClientLogEvent =
  | { readonly kind: 'navigation'; readonly path: string }
  | {
      readonly kind: 'command';
      readonly method: string;
      readonly path: string;
      readonly commandId: string;
      /** `accepted` for a 2xx, otherwise the error mapper's kind for the refusal. */
      readonly outcome: 'accepted' | ErrorKind;
      readonly status: number;
      readonly correlationId?: string;
    }
  | {
      readonly kind: 'failure';
      readonly method: string;
      readonly path: string;
      readonly status: number;
      readonly errorKind: ErrorKind;
      readonly correlationId?: string;
    };

/**
 * The seam a vendor or OpenTelemetry-web adapter goes into
 * (client-architecture.md §10). An abstract class and not an `InjectionToken`,
 * so the default adapter can be its own `useFactory`.
 */
@Injectable({ providedIn: 'root', useFactory: () => new ConsoleClientLog() })
export abstract class ClientLog {
  abstract record(event: ClientLogEvent): void;
}

/** The default adapter, which sends nothing anywhere; its prefix is there to filter on. */
export class ConsoleClientLog extends ClientLog {
  record(event: ClientLogEvent): void {
    console.info('[client-log]', event);
  }
}

/**
 * The path of an absolute or relative URL. The OAuth return carries its `code`
 * in the query, and a fragment can carry a token, so neither is kept.
 */
export function pathOf(url: string): string {
  const cut = url.search(/[?#]/);
  const bare = cut === -1 ? url : url.slice(0, cut);
  const scheme = bare.indexOf('://');
  if (scheme === -1) return bare === '' ? '/' : bare;
  const slash = bare.indexOf('/', scheme + 3);
  return slash === -1 ? '/' : bare.slice(slash);
}
