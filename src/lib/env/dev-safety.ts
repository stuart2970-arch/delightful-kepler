/**
 * STYL-436: Refuse live Stripe keys and the production Supabase project in
 * local / development / test runs.
 *
 * Production App Hosting (styleflo-ai / delightful-kepler-1) reads only
 * apphosting.yaml, which binds live Stripe *_LIVE secrets and may still set
 * APP_ENV=staging. This guard must never run for NODE_ENV=production unless
 * APP_ENV is explicitly development or test.
 */

import fs from 'node:fs';
import path from 'node:path';

export const LIVE_SUPABASE_PROJECT_REF = 'tkoasyjvrgaglofpzduq';
export const STAGING_SUPABASE_PROJECT_REF = 'lriugykhrfnnouexqqhm';
export const STAGING_SUPABASE_URL = `https://${STAGING_SUPABASE_PROJECT_REF}.supabase.co`;
export const LIVE_SUPABASE_URL = `https://${LIVE_SUPABASE_PROJECT_REF}.supabase.co`;
export const PRODUCTION_APP_HOST = 'app.styleflo.ai';

export const DEV_SAFETY_OVERRIDE_NAME = 'STYLEFLO_ALLOW_LIVE_IN_DEV';
export const DEV_SAFETY_OVERRIDE_VALUE = 'I_UNDERSTAND_THIS_CHARGES_REAL_MONEY';

/** Public Secret Manager names — never live key material. */
export const KNOWN_LIVE_STRIPE_VALUE_NAMES = [
  'STRIPE_SECRET_KEY_LIVE',
  'STRIPE_WEBHOOK_SECRET_LIVE',
  'STRIPE_PORTAL_CONFIG_OWNER_LIVE',
  'STRIPE_PORTAL_CONFIG_ADMIN_LIVE',
] as const;

export type EnvMap = Record<string, string | undefined>;

export type DevSafetyIssue = {
  variable: string;
  rule: string;
  prefix?: string;
};

export type DevSafetyResult =
  | { ok: true; warning?: string; issues?: DevSafetyIssue[] }
  | { ok: false; issues: DevSafetyIssue[] };

const STRIPE_KEY_NAME = /^STRIPE_.*KEY/i;
const LIVE_STRIPE_PREFIXES = ['sk_live_', 'rk_live_'] as const;
const JWT_KEYS = [
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const;
const URL_KEYS = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_URL'] as const;
const KNOWN_LIVE_STRIPE_VARS = [
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PORTAL_CONFIG_OWNER',
  'STRIPE_PORTAL_CONFIG_ADMIN',
] as const;

export function parseEnvFileContents(contents: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const trimmed = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function readEnvFileIfExists(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  return parseEnvFileContents(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Merge env the way `next dev` does: process.env wins, then first file that
 * defines a key (`.env.${mode}.local`, `.env.local` unless test, `.env.${mode}`,
 * `.env`).
 */
export function mergeNextDevEnv(dir: string, processEnv: EnvMap = {}): EnvMap {
  const nodeEnv = (processEnv.NODE_ENV || '').trim().toLowerCase();
  const mode = nodeEnv === 'test' ? 'test' : nodeEnv === 'production' ? 'production' : 'development';
  const files = [
    `.env.${mode}.local`,
    mode !== 'test' ? '.env.local' : null,
    `.env.${mode}`,
    '.env',
  ].filter((name): name is string => Boolean(name));

  const fromFiles: Record<string, string> = {};
  for (const name of files) {
    const parsed = readEnvFileIfExists(path.join(dir, name));
    for (const [key, value] of Object.entries(parsed)) {
      if (fromFiles[key] === undefined && processEnv[key] === undefined) {
        fromFiles[key] = value;
      }
    }
  }
  return { ...fromFiles, ...processEnv };
}

export function isCiEnabled(env: EnvMap): boolean {
  const ci = (env.CI || '').trim().toLowerCase();
  return ci === 'true' || ci === '1' || ci === 'yes';
}

export function isDevSafetyEnforced(env: EnvMap): boolean {
  const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
  const appEnv = (env.APP_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'production' && appEnv !== 'development' && appEnv !== 'test') {
    return false;
  }
  return nodeEnv === 'development' || appEnv === 'development' || appEnv === 'test';
}

export function hasValidLiveOverride(env: EnvMap): boolean {
  if (isCiEnabled(env)) return false;
  return env[DEV_SAFETY_OVERRIDE_NAME] === DEV_SAFETY_OVERRIDE_VALUE;
}

export function isLiveSupabaseUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== 'string') return false;
  return new RegExp(LIVE_SUPABASE_PROJECT_REF, 'i').test(url.trim());
}

export function isStagingSupabaseUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== 'string') return false;
  return new RegExp(STAGING_SUPABASE_PROJECT_REF, 'i').test(url.trim());
}

export function isLocalSupabaseUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

/** Staging ref or local CLI — never the production project. */
export function isAllowedLocalDevSupabaseUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== 'string' || !url.trim()) return false;
  if (isLiveSupabaseUrl(url)) return false;
  return isLocalSupabaseUrl(url) || isStagingSupabaseUrl(url);
}

export function liveStripeKeyPrefix(value: string | undefined | null): string | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  for (const prefix of LIVE_STRIPE_PREFIXES) {
    if (trimmed.startsWith(prefix)) return prefix;
  }
  return null;
}

export function decodeSupabaseJwtRef(token: string | undefined | null): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { ref?: unknown };
    return typeof payload.ref === 'string' && payload.ref ? payload.ref : null;
  } catch {
    return null;
  }
}

export function isProductionAppUrl(value: string | undefined | null): boolean {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.hostname.toLowerCase() === PRODUCTION_APP_HOST;
  } catch {
    return new RegExp(`(^|[/.])${PRODUCTION_APP_HOST}([/:?]|$)`, 'i').test(trimmed);
  }
}

function isKnownLiveStripeValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (KNOWN_LIVE_STRIPE_VALUE_NAMES as readonly string[]).includes(trimmed);
}

export function collectDevSafetyIssues(env: EnvMap): DevSafetyIssue[] {
  const issues: DevSafetyIssue[] = [];

  for (const [key, raw] of Object.entries(env)) {
    if (!raw || typeof raw !== 'string') continue;
    if (!STRIPE_KEY_NAME.test(key)) continue;
    const prefix = liveStripeKeyPrefix(raw);
    if (!prefix) continue;
    issues.push({
      variable: key,
      prefix,
      rule: `live Stripe keys (${prefix}) are not allowed in development`,
    });
  }

  for (const name of KNOWN_LIVE_STRIPE_VARS) {
    const value = (env[name] || '').trim();
    if (!isKnownLiveStripeValue(value)) continue;
    issues.push({
      variable: name,
      rule: 'a known live Stripe webhook secret or portal config id is not allowed in development',
    });
  }

  for (const name of URL_KEYS) {
    const value = env[name];
    if (!isLiveSupabaseUrl(value)) continue;
    issues.push({
      variable: name,
      rule: `must not contain the production Supabase ref ${LIVE_SUPABASE_PROJECT_REF}`,
    });
  }

  for (const name of JWT_KEYS) {
    const ref = decodeSupabaseJwtRef(env[name]);
    if (!ref || ref.toLowerCase() !== LIVE_SUPABASE_PROJECT_REF) continue;
    issues.push({
      variable: name,
      rule: `JWT ref claim must not be the production Supabase project ${LIVE_SUPABASE_PROJECT_REF}`,
    });
  }

  if (isProductionAppUrl(env.NEXT_PUBLIC_APP_URL)) {
    issues.push({
      variable: 'NEXT_PUBLIC_APP_URL',
      rule: `must not be https://${PRODUCTION_APP_HOST} in development`,
    });
  }

  return issues;
}

export function formatDevSafetyIssue(issue: DevSafetyIssue): string {
  const prefixNote = issue.prefix ? ` (starts with ${issue.prefix}…)` : '';
  return `[STYL-436] ${issue.variable}${prefixNote}: ${issue.rule}`;
}

export function formatDevSafetyFailure(issues: DevSafetyIssue[]): string {
  const lines = [
    '[STYL-436] Refusing to start: live Stripe keys or the production Supabase project are configured for a development/test run.',
    ...issues.map(formatDevSafetyIssue),
    'Use staging (lriugykhrfnnouexqqhm) or the local CLI stack, and Stripe test-mode keys (sk_test_ / rk_test_) only.',
    `Override (not allowed when CI=true): ${DEV_SAFETY_OVERRIDE_NAME}=${DEV_SAFETY_OVERRIDE_VALUE}`,
  ];
  return lines.join('\n');
}

export function formatDevSafetyOverrideWarning(issues: DevSafetyIssue[]): string {
  return [
    '[STYL-436] WARNING: STYLEFLO_ALLOW_LIVE_IN_DEV is set. This process may charge real money or mutate production data.',
    ...issues.map(formatDevSafetyIssue),
  ].join('\n');
}

export function evaluateDevSafety(env: EnvMap): DevSafetyResult {
  if (!isDevSafetyEnforced(env)) return { ok: true };
  const issues = collectDevSafetyIssues(env);
  if (issues.length === 0) return { ok: true };
  if (hasValidLiveOverride(env)) {
    return { ok: true, warning: formatDevSafetyOverrideWarning(issues), issues };
  }
  return { ok: false, issues };
}

export function assertDevSafety(
  env: EnvMap,
  logger: Pick<Console, 'error' | 'warn'> = console,
): DevSafetyResult {
  const result = evaluateDevSafety(env);
  if (result.ok) {
    if (result.warning) logger.warn(result.warning);
    return result;
  }
  const message = formatDevSafetyFailure(result.issues);
  logger.error(message);
  const error = new Error(message);
  error.name = 'DevSafetyError';
  throw error;
}

export function collectUnsafeValuesToWrite(env: EnvMap): DevSafetyIssue[] {
  const issues: DevSafetyIssue[] = [];
  for (const [key, raw] of Object.entries(env)) {
    if (!raw || typeof raw !== 'string') continue;
    if (STRIPE_KEY_NAME.test(key)) {
      const prefix = liveStripeKeyPrefix(raw);
      if (prefix) {
        issues.push({
          variable: key,
          prefix,
          rule: `refusing to write live Stripe keys (${prefix})`,
        });
      }
    }
    if (URL_KEYS.includes(key as (typeof URL_KEYS)[number]) && isLiveSupabaseUrl(raw)) {
      issues.push({
        variable: key,
        rule: `refusing to write the production Supabase ref ${LIVE_SUPABASE_PROJECT_REF}`,
      });
    }
    if (JWT_KEYS.includes(key as (typeof JWT_KEYS)[number])) {
      const ref = decodeSupabaseJwtRef(raw);
      if (ref && ref.toLowerCase() === LIVE_SUPABASE_PROJECT_REF) {
        issues.push({
          variable: key,
          rule: `refusing to write a JWT whose ref is ${LIVE_SUPABASE_PROJECT_REF}`,
        });
      }
    }
  }
  return issues;
}
