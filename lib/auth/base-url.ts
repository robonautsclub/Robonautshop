/** Extra production hosts that serve this Worker — keep in sync with `routes` in wrangler.jsonc. */
const ADDITIONAL_HOSTS = ["shop.robonautsltd.com"];

/**
 * Better Auth `baseURL` for a store served from more than one domain.
 * Auth links and OAuth callbacks use the host the request came in on;
 * unknown hosts fall back to BETTER_AUTH_URL. The protocol is pinned to
 * BETTER_AUTH_URL's so session cookie names (`__Secure-` prefix) don't change.
 */
export function getAuthBaseUrl(primaryUrl: string | undefined) {
  if (!primaryUrl) return undefined;

  const { host, origin, protocol } = new URL(primaryUrl);
  if (protocol !== "https:") return primaryUrl;

  return {
    allowedHosts: [host, ...ADDITIONAL_HOSTS],
    fallback: origin,
    protocol: "https" as const,
  };
}
