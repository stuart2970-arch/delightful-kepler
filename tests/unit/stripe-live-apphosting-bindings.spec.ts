import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Stripe go-live: production (base apphosting.yaml, no environment name) binds
// the four Stripe variables to *_LIVE Secret Manager names in styleflo-ai.
// apphosting.staging.yaml must keep replacing every one of them with the
// styleflo-staging test-mode secret, so staging never resolves a live name.
const root = process.cwd();
const STRIPE_VARS = [
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PORTAL_CONFIG_OWNER',
  'STRIPE_PORTAL_CONFIG_ADMIN',
] as const;

const nonComment = (text: string) =>
  text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');

const blockFor = (text: string, variable: string) => {
  const body = nonComment(text);
  const marker = `- variable: ${variable}\n`;
  const start = body.indexOf(marker);
  if (start < 0) return undefined;
  const next = body.indexOf('\n  - variable:', start + marker.length);
  return body.slice(start, next === -1 ? undefined : next).trim();
};

const runtimeSecret = (variable: string, secret: string) =>
  [`- variable: ${variable}`, `    secret: ${secret}`, '    availability:', '      - RUNTIME'].join('\n');

test.describe('Stripe go-live App Hosting bindings', () => {
  const base = readFileSync(join(root, 'apphosting.yaml'), 'utf8');
  const staging = readFileSync(join(root, 'apphosting.staging.yaml'), 'utf8');

  test('base file binds each Stripe variable once, RUNTIME only, to its *_LIVE secret', () => {
    for (const name of STRIPE_VARS) {
      const count = nonComment(base).split(`- variable: ${name}\n`).length - 1;
      expect(count, name).toBe(1);
      expect(blockFor(base, name), name).toBe(runtimeSecret(name, `${name}_LIVE`));
    }
  });

  test('staging file overrides every Stripe variable with a non-live secret name', () => {
    for (const name of STRIPE_VARS) {
      expect(blockFor(staging, name), name).toBe(runtimeSecret(name, name));
    }
    expect(nonComment(staging)).not.toMatch(/_LIVE\b/);
  });

  test('no Stripe key material or full secret paths in either file', () => {
    for (const text of [base, staging]) {
      expect(text).not.toMatch(/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]/);
      expect(text).not.toMatch(/whsec_[A-Za-z0-9]/);
      expect(text).not.toMatch(/bpc_1[A-Za-z0-9]/);
      expect(text).not.toContain('projects/styleflo-ai/secrets');
    }
  });
});
