import { isStagingAppEnv } from '@/lib/env/public-app-url';

const PRODUCTION_PARENT_ORIGIN = 'https://styleflo.ai';
const STAGING_PARENT_ORIGIN = 'https://staging.styleflo.ai';

export function analyticsParentAllowlist(env: NodeJS.ProcessEnv = process.env): string[] {
  const origins = [PRODUCTION_PARENT_ORIGIN];
  if (isStagingAppEnv(env)) {
    origins.push(STAGING_PARENT_ORIGIN);
  }
  return origins;
}

function originFromReferrer(referrer: string | null | undefined): string | null {
  const trimmed = (referrer || '').trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

/**
 * Explicit postMessage target for styleflo.ai /app parent frames (STYL-151).
 */
export function resolveAnalyticsParentPostMessageTarget(
  referrer?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const allow = new Set(analyticsParentAllowlist(env));
  const fromReferrer = originFromReferrer(
    typeof document !== 'undefined' ? referrer ?? document.referrer : referrer,
  );
  if (fromReferrer && allow.has(fromReferrer)) {
    return fromReferrer;
  }
  return isStagingAppEnv(env) ? STAGING_PARENT_ORIGIN : PRODUCTION_PARENT_ORIGIN;
}