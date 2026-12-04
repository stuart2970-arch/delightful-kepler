/**
 * STYL-226: single origin for login, magic-link, checkout, and OAuth redirects.
 * Never fall back to the production app host when APP_ENV / NEXT_PUBLIC_ENV is staging.
 * STYL-423: allow-list embed parent /app/ return URLs (styleflo.ai/app/).
 */

const PRODUCTION_APP_ORIGIN = 'https://app.styleflo.ai';
const STAGING_APP_ORIGIN = 'https://staging.styleflo.ai';
const PRODUCTION_EMBED_PARENT = 'https://styleflo.ai';
const STAGING_EMBED_PARENT = 'https://staging.styleflo.ai';
const STAGING_WORDPRESS_PARENT = 'https://styleflo-final.staging.tempurl.host';

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function originFromUrl(raw: string | undefined | null): string | null {
  const value = (raw || '').trim();
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function hostnameOf(origin: string): string | null {
  try {
    return new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

function isProductionLikeEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env.PLAYWRIGHT_TEST || '').toString().toLowerCase() === 'true') return false;
  const appEnv = (env.APP_ENV || env.NEXT_PUBLIC_ENV || '').trim().toLowerCase();
  if (appEnv === 'staging' || appEnv === 'development' || appEnv === 'test') return false;
  return (env.NODE_ENV || '').toLowerCase() === 'production' || appEnv === 'production';
}

/** Bind addresses and loopbacks must never be emailed or used as a production redirect origin. */
export function isUsablePublicAppOrigin(
  origin: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!origin) return false;
  const hostname = hostnameOf(origin);
  if (!hostname) return false;
  if (hostname === '0.0.0.0' || hostname === '::' || hostname === '') return false;
  if (
    isProductionLikeEnv(env) &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1')
  ) {
    return false;
  }
  return true;
}

export function isStagingAppEnv(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const appEnv = (env.APP_ENV || env.NEXT_PUBLIC_ENV || '').trim().toLowerCase();
  return appEnv === 'staging';
}

/**
 * Server-side origin resolution. Used by API routes and by tests.
 * Unset APP_ENV on Cloud Run (NODE_ENV=production) still lands on production.
 */
export function resolveServerPublicAppOrigin(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidates = [
    originFromUrl(env.NEXT_PUBLIC_APP_URL),
    originFromUrl(env.NEXT_PUBLIC_SITE_URL),
    originFromUrl(env.APP_URL),
  ];
  for (const candidate of candidates) {
    if (candidate && isUsablePublicAppOrigin(candidate, env)) return candidate;
  }
  if (isStagingAppEnv(env)) return STAGING_APP_ORIGIN;
  return PRODUCTION_APP_ORIGIN;
}

/**
 * Browser: the page origin unless it is the container bind address (0.0.0.0).
 * Localhost in the browser is kept so Playwright / next dev stay on the test host.
 * Server: NEXT_PUBLIC_APP_URL / NEXT_PUBLIC_SITE_URL / APP_URL.
 * Never 0.0.0.0. Never localhost in production server redirects or emailed links.
 */
export function getPublicAppOrigin(
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    const fromWindow = stripTrailingSlash(window.location.origin);
    const hostname = hostnameOf(fromWindow);
    if (hostname && hostname !== '0.0.0.0' && hostname !== '::') return fromWindow;
  }
  return resolveServerPublicAppOrigin(env);
}

export function publicAppPath(
  pathname: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const origin = getPublicAppOrigin(env);
  if (!pathname) return origin;
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${origin}${path}`;
}

function originOf(raw: string): string | null {
  if (raw.includes('\\')) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function resolveEmbedParentOriginsForReturnUrl(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const fromEnv = originFromUrl(env.NEXT_PUBLIC_EMBED_PARENT_URL);
  if (fromEnv) return [fromEnv];
  const wp = originFromUrl(env.WORDPRESS_SITE_URL);
  if (wp) return [wp];
  if (isStagingAppEnv(env)) {
    return [STAGING_EMBED_PARENT, STAGING_WORDPRESS_PARENT];
  }
  return [PRODUCTION_EMBED_PARENT];
}

/** True when `candidate` is the WP /app/ iframe entry on the configured parent origin. */
export function isAllowedEmbedParentReturnUrl(
  candidate: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  if (!trimmed || trimmed.includes('\\')) return false;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    const allowedParents = resolveEmbedParentOriginsForReturnUrl(env);
    if (!allowedParents.includes(url.origin)) return false;
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    return pathname === '/app';
  } catch {
    return false;
  }
}

/** True when `candidate` is an absolute http(s) URL on this app's public origin. */
export function isSameOriginPublicUrl(
  candidate: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const candidateOrigin = originOf(candidate.trim());
  if (!candidateOrigin) return false;
  return candidateOrigin === getPublicAppOrigin(env);
}

/**
 * Use a client-supplied return URL only when it is same-origin.
 * Off-origin values (open redirects) fall back to `fallback`.
 */
export function safePublicReturnUrl(
  candidate: string | undefined | null,
  fallback: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = typeof candidate === 'string' ? candidate.trim() : '';
  if (isSameOriginPublicUrl(value, env)) return new URL(value).href;
  if (isAllowedEmbedParentReturnUrl(value, env)) return new URL(value).href;
  return fallback;
}
