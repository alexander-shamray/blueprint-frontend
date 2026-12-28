import { Signal } from '@angular/core';

/** The claims the client reads, and nothing else the token carries. */
export interface CurrentUser {
  readonly username: string;
  readonly subject: string;
  /**
   * The `permission` claim: multivalued String, mapped from `commerce-api`
   * client roles by the realm's protocol mapper. Claims, not roles — the
   * client reads exactly what RequireClaim reads (spec §2.1, §4.3).
   */
  readonly permissions: readonly string[];
  /** `exp`, in epoch seconds by the realm's clock, so never compared with this device's. */
  readonly expiresAt: number;
}

/**
 * The device is signed out, but the realm could not be reached, and its session in
 * the system browser may stay live until its idle timeout. Thrown only once the
 * device holds nothing, so there is nothing to retry (client-architecture.md §12).
 */
export class RealmSessionNotEnded extends Error {
  constructor() {
    super('realm-session-not-ended');
    this.name = 'RealmSessionNotEnded';
  }
}

/**
 * One interface, two implementations, and one factory, in `auth.providers.ts`
 * (spec §4). An abstract class rather than an interface, so that Angular can use
 * it as its own injection token.
 */
export abstract class AuthService {
  /**
   * Completes a pending code flow on the web; restores a stored session on native.
   * Must never reject, whatever the realm or the storage does: the app initialiser
   * awaits it, and a rejection aborts bootstrap (client-architecture.md §12).
   */
  abstract initialize(): Promise<void>;
  abstract signIn(): Promise<void>;
  abstract signOut(): Promise<void>;
  /** Null when signed out. Callers attach it; nobody stores it. */
  abstract accessToken(): string | null;
  /**
   * What a gateway request waits for before it reads `accessToken()`: the renewal of a
   * token already expired, or null to go at once. Never rejects. Web only; native answers
   * the 401 from its stored credential instead (client-architecture.md §2, §12).
   */
  renewal?(): Promise<void> | null;
  abstract user(): Signal<CurrentUser | null>;
  /**
   * Whether this device holds a credential it would restore without a sign-in.
   * Native only, where a renewal that cannot reach the realm keeps one while
   * nobody is signed in, and the account page offers to forget it.
   */
  abstract storedSession(): Signal<boolean>;
  abstract hasPermission(name: string): boolean;
  /**
   * True on the web, where a reload signs the user out because the realm
   * issues no refresh token and no token is written to storage. The account
   * page states the consequence rather than hiding it (spec §5.6).
   */
  abstract readonly sessionEndsOnReload: boolean;
}
