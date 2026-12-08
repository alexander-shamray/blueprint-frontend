/** The configured gateway base, with any trailing slashes removed. */
function base(gatewayBaseUrl: string): string {
  return gatewayBaseUrl.replace(/\/+$/, '');
}

/**
 * Whether a URL is the gateway's, and not Keycloak's or the object store's
 * (client-architecture.md §11). A bare prefix of `http://localhost:5000` would
 * admit `http://localhost:50001`, and the bearer would go to that host.
 */
export function isGatewayUrl(url: string, gatewayBaseUrl: string): boolean {
  const gateway = base(gatewayBaseUrl);
  return url === gateway || url.startsWith(`${gateway}/`) || url.startsWith(`${gateway}?`);
}

/**
 * Whether a request takes `catalog-public`, the one route the gateway limits by
 * its `anonymous` policy. The route and the method select the policy, so this
 * holds for a signed-in caller's listing too (client-architecture.md §10).
 */
export function isPublicCatalogueRead(
  method: string,
  url: string,
  gatewayBaseUrl: string,
): boolean {
  // Publish POSTs to the URL the listing GETs, and draws on the other bucket.
  if (method.toUpperCase() !== 'GET') return false;
  // A seller's own list has a literal route, `authenticated`, which YARP prefers
  // to the catch-all (backend ADR-074) and matches without the query string.
  const path = url.split(/[?#]/, 1)[0];
  const catalogue = `${base(gatewayBaseUrl)}/api/v1/catalog/`;
  return path.startsWith(catalogue) && path !== `${catalogue}products/mine`;
}
