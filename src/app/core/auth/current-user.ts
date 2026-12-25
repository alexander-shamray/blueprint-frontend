import { CurrentUser } from './auth.service';

/**
 * Decodes the claims without verifying the signature: every host validates its
 * own tokens, and what is read here decides what is shown, never what is allowed
 * (client-architecture.md §3).
 */
export function decodeUser(accessToken: string): CurrentUser | null {
  const payload = claimsOf(accessToken);
  if (payload === null) return null;

  return {
    username: String(payload['preferred_username'] ?? ''),
    subject: String(payload['sub'] ?? ''),
    permissions: toPermissions(payload['permission']),
    expiresAt: Number(payload['exp'] ?? 0),
  };
}

/**
 * When a token received at `receivedAt` ends, in epoch milliseconds by this device's
 * clock, or null where it does not say. `exp` is the realm's clock, which the device's
 * may differ from by minutes, so the life is counted from receipt
 * (client-architecture.md §2). A token with no `iat` leaves only `exp` to go by.
 */
export function tokenEndsAt(accessToken: string, receivedAt: number): number | null {
  const { exp, iat } = claimsOf(accessToken) ?? {};
  if (typeof exp !== 'number') return null;
  return typeof iat === 'number' ? receivedAt + (exp - iat) * 1000 : exp * 1000;
}

function claimsOf(accessToken: string): Record<string, unknown> | null {
  const segments = accessToken.split('.');
  if (segments.length !== 3) return null;

  try {
    return JSON.parse(base64UrlDecode(segments[1])) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Keycloak's multivalued mapper emits a bare string, not an array, for one value.
 * Spread into characters it would match no permission, and the user with exactly
 * one grant would never see its button (client-architecture.md §3).
 */
function toPermissions(claim: unknown): readonly string[] {
  if (Array.isArray(claim)) return claim.map(String);
  if (typeof claim === 'string' && claim.length > 0) return [claim];
  return [];
}

function base64UrlDecode(segment: string): string {
  const padded = segment
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(segment.length + ((4 - (segment.length % 4)) % 4), '=');

  // `atob` returns one character per byte, which mangles a username outside
  // ASCII unless those bytes are then decoded as UTF-8.
  return decodeURIComponent(
    Array.from(atob(padded), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
  );
}
