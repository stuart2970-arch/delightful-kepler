import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEV_SAFETY_OVERRIDE_NAME,
  DEV_SAFETY_OVERRIDE_VALUE,
  LIVE_SUPABASE_PROJECT_REF,
  STAGING_SUPABASE_PROJECT_REF,
} from '../src/lib/env/dev-safety';

const root = process.cwd();
const SECRET = 'UNIQUE_STYL436_DO_NOT_PRINT';
const STAGING_URL = `https://${STAGING_SUPABASE_PROJECT_REF}.supabase.co`;
const LIVE_URL = `https://${LIVE_SUPABASE_PROJECT_REF}.supabase.co`;

function unsignedJwt(ref: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ iss: 'supabase', ref, role: 'anon' }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function spawnDevCheck(dir: string, extraEnv: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  if (!(DEV_SAFETY_OVERRIDE_NAME in extraEnv)) delete env[DEV_SAFETY_OVERRIDE_NAME];
  if (!('CI' in extraEnv)) delete env.CI;
  const result = spawnSync(
    process.execPath,
    [join(root, 'scripts/dev.mjs'), '--check-only', '--env-dir', dir],
    { encoding: 'utf8', cwd: root, env },
  );
  return {
    status: result.status,
    out: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function writeSafeEnvLocal(dir: string, extra = '') {
  writeFileSync(
    join(dir, '.env.local'),
    [
      'APP_ENV=development',
      `NEXT_PUBLIC_SUPABASE_URL=${STAGING_URL}`,
      `SUPABASE_URL=${STAGING_URL}`,
      `NEXT_PUBLIC_SUPABASE_ANON_KEY=${unsignedJwt(STAGING_SUPABASE_PROJECT_REF)}`,
      `SUPABASE_SERVICE_ROLE_KEY=${unsignedJwt(STAGING_SUPABASE_PROJECT_REF)}`,
      'STRIPE_SECRET_KEY=sk_test_ok',
      'NEXT_PUBLIC_APP_URL=http://localhost:3000',
      extra,
    ]
      .filter(Boolean)
      .join('\n'),
    'utf8',
  );
}

test.describe('STYL-436: dev.mjs --check-only and env:local writes', () => {
  test('refuses shell sk_live_ / rk_live_ / prod URL / prod JWT without printing the value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'styl436-dev-'));
    try {
      writeSafeEnvLocal(dir);

      const liveKey = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
      });
      expect(liveKey.status, liveKey.out).not.toBe(0);
      expect(liveKey.out).toContain('[STYL-436]');
      expect(liveKey.out).toContain('STRIPE_SECRET_KEY');
      expect(liveKey.out).toContain('sk_live_…');
      expect(liveKey.out).not.toContain(SECRET);

      const rk = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: `rk_live_${SECRET}`,
      });
      expect(rk.status, rk.out).not.toBe(0);
      expect(rk.out).toContain('rk_live_…');
      expect(rk.out).not.toContain(SECRET);

      const prodUrl = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        NEXT_PUBLIC_SUPABASE_URL: LIVE_URL,
      });
      expect(prodUrl.status, prodUrl.out).not.toBe(0);
      expect(prodUrl.out).toContain(LIVE_SUPABASE_PROJECT_REF);
      expect(prodUrl.out).toContain('NEXT_PUBLIC_SUPABASE_URL');

      const jwt = unsignedJwt(LIVE_SUPABASE_PROJECT_REF);
      const prodJwt = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        SUPABASE_SERVICE_ROLE_KEY: jwt,
      });
      expect(prodJwt.status, prodJwt.out).not.toBe(0);
      expect(prodJwt.out).toContain('SUPABASE_SERVICE_ROLE_KEY');
      expect(prodJwt.out).not.toContain(jwt);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exact override warns and starts; wrong value or CI=true still refuses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'styl436-override-'));
    try {
      writeSafeEnvLocal(dir);
      const ok = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        [DEV_SAFETY_OVERRIDE_NAME]: DEV_SAFETY_OVERRIDE_VALUE,
        CI: '',
      });
      expect(ok.status, ok.out).toBe(0);
      expect(ok.out).toContain('WARNING');
      expect(ok.out).not.toContain(SECRET);

      const wrong = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        [DEV_SAFETY_OVERRIDE_NAME]: 'I_UNDERSTAND',
        CI: '',
      });
      expect(wrong.status, wrong.out).not.toBe(0);

      const ci = spawnDevCheck(dir, {
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        [DEV_SAFETY_OVERRIDE_NAME]: DEV_SAFETY_OVERRIDE_VALUE,
        CI: 'true',
      });
      expect(ci.status, ci.out).not.toBe(0);
      expect(ci.out).not.toContain(SECRET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('safe staging env passes --check-only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'styl436-ok-'));
    try {
      writeSafeEnvLocal(dir);
      const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development' };
      delete env.STRIPE_SECRET_KEY;
      delete env.NEXT_PUBLIC_SUPABASE_URL;
      delete env.SUPABASE_URL;
      delete env.SUPABASE_SERVICE_ROLE_KEY;
      delete env.CI;
      delete env[DEV_SAFETY_OVERRIDE_NAME];
      const result = spawnSync(
        process.execPath,
        [join(root, 'scripts/dev.mjs'), '--check-only', '--env-dir', dir],
        { encoding: 'utf8', cwd: root, env },
      );
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('env:local default writes staging and refuses prod / live keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'styl436-write-'));
    try {
      writeFileSync(
        join(dir, '.env.staging.local'),
        [
          `NEXT_PUBLIC_SUPABASE_URL=${STAGING_URL}`,
          `NEXT_PUBLIC_SUPABASE_ANON_KEY=${unsignedJwt(STAGING_SUPABASE_PROJECT_REF)}`,
          `SUPABASE_SERVICE_ROLE_KEY=${unsignedJwt(STAGING_SUPABASE_PROJECT_REF)}`,
          'STRIPE_SECRET_KEY=sk_test_sandbox',
        ].join('\n'),
        'utf8',
      );
      const ok = spawnSync(
        process.execPath,
        [
          join(root, 'scripts/write-local-env.mjs'),
          '--dir',
          dir,
          '--skip-test',
          '--staging-file',
          join(dir, '.env.staging.local'),
        ],
        { encoding: 'utf8', cwd: root },
      );
      expect(ok.status, `${ok.stdout}${ok.stderr}`).toBe(0);
      const written = readFileSync(join(dir, '.env.local'), 'utf8');
      expect(written).toContain(STAGING_SUPABASE_PROJECT_REF);
      expect(written).toContain('sk_test_sandbox');
      expect(written).not.toContain('sk_live_');
      expect(ok.stdout + ok.stderr).not.toContain('sk_test_sandbox');

      writeFileSync(
        join(dir, '.env.staging.live'),
        [
          `NEXT_PUBLIC_SUPABASE_URL=${LIVE_URL}`,
          `NEXT_PUBLIC_SUPABASE_ANON_KEY=${unsignedJwt(LIVE_SUPABASE_PROJECT_REF)}`,
          `SUPABASE_SERVICE_ROLE_KEY=${unsignedJwt(LIVE_SUPABASE_PROJECT_REF)}`,
          `STRIPE_SECRET_KEY=sk_live_${SECRET}`,
        ].join('\n'),
        'utf8',
      );
      const live = spawnSync(
        process.execPath,
        [
          join(root, 'scripts/write-local-env.mjs'),
          '--dir',
          dir,
          '--skip-test',
          '--staging-file',
          join(dir, '.env.staging.live'),
        ],
        { encoding: 'utf8', cwd: root },
      );
      expect(live.status, `${live.stdout}${live.stderr}`).not.toBe(0);
      expect(`${live.stdout}${live.stderr}`).not.toContain(SECRET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CI and agent boot keep Playwright on the local CLI profile', () => {
    const workflow = readFileSync(join(root, '.github/workflows/playwright.yml'), 'utf8');
    expect(workflow).toContain('npm run env:local -- --local');
    const agent = readFileSync(join(root, 'scripts/agent-supabase-up.sh'), 'utf8');
    expect(agent).toContain('npm run env:local -- --local');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['env:local:cli']).toContain('--local');
    expect(pkg.scripts['env:local:cli']).toContain('write-local-env.mjs');
  });
});
