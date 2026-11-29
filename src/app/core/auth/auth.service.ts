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
  /** `exp`, in epoch seconds. Read from the token so a realm change moves the schedule. */
  readonly expiresAt: number;
}

/**
 * A sign-out that ended this device's session but could not reach the realm to
 * end its own (#691): the realm's session, in the system browser's cookies,
 * may stay live until its idle timeout. Thrown only once the device holds
 * nothing, so it reports a residue rather than a sign-out that failed.
 */
export class RealmSessionNotEnded extends Error {
  constructor() {
    super('realm-session-not-ended');
    this.name = 'RealmSessionNotEnded';
  }
}

/**
 * One interface, two implementations, one factory (spec §4). Nothing in the
 * application outside a factory asks which platform it is on; this one's is in
 * auth.providers.ts.
 * Abstract class rather than an InjectionToken plus interface, because Angular
 * can then use the class itself as the token and a component's constructor
 * reads as the dependency it is.
 */
export abstract class AuthService {
  /**
   * Called once by the application initialiser. On the web it completes a
   * pending code flow; on native it restores a refresh token from secure
   * storage. It is on the interface rather than on each strategy because the
   * initialiser must call it without knowing which one it got — a cast there
   * would defeat the one-interface property §4 rests on.
   *
   * Must never reject. `provideAuth()` (auth.providers.ts) hands this promise
   * to `provideAppInitializer`, which Angular awaits before finishing
   * bootstrap — a rejection there aborts the whole app, not just the
   * signed-in parts of it, and `main.ts`'s `bootstrapApplication(...).catch`
   * only logs the failure rather than recovering from it. The identity
   * provider being unreachable (WebAuthStrategy: Keycloak down) or a stored
   * credential being invalid (the native strategy's equivalent, against
   * secure storage) is exactly the kind of failure an implementation must
   * catch, record for itself, and resolve past — the caller finds out by
   * staying signed out, not by this rejecting.
   */
  abstract initialize(): Promise<void>;
  abstract signIn(): Promise<void>;
  abstract signOut(): Promise<void>;
  /** Null when signed out. Callers attach it; nobody stores it. */
  abstract accessToken(): string | null;
  abstract user(): Signal<CurrentUser | null>;
  /**
   * Whether this device holds a credential it would restore without a sign-in.
   * Native only, where a renewal that cannot reach the realm keeps one while
   * nobody is signed in, and the account page offers to forget it (#694).
   */
  abstract storedSession(): Signal<boolean>;
  abstract hasPermission(name: string): boolean;
  /**
   * True on the web, where a reload signs the user out because the realm
   * issues no refresh token and nothing is written to storage. The account
   * page states the consequence rather than hiding it (spec §5.6).
   */
  abstract readonly sessionEndsOnReload: boolean;
}
