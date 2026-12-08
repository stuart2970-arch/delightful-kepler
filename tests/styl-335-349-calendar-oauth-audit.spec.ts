import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import {
  createTestSuperadminUser,
  createTestUser,
  type TestUserSession,
} from './test-auth-helper';
import { signOAuthState } from '../src/lib/auth/oauth-state';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { peekSuperadminTargetTenantId } from '../src/lib/auth/require-tenant-role';
import { resolveMicrosoftOAuthClientId, isMockMicrosoftOAuthClientId } from '../src/lib/integrations/microsoft-oauth-config';
import {
  disconnectGoogleCalendarIntegration,
  disconnectMicrosoftCalendarIntegration,
} from '../src/lib/calendar/push-sync/register-lifecycle';
import { revokeGoogleOAuthToken } from '../src/lib/integrations/oauth-revoke';

const ACME = '10000000-0000-0000-0000-000000000001';
const GLOBEX = '10000000-0000-0000-0000-000000000002';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';

function admin() {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function localDbContainer(): string | null {
  try {
    const names = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' });
    return names.split('\n').map((name) => name.trim()).find((name) => name.startsWith('supabase_db_')) || null;
  } catch {
    return null;
  }
}

function runLocalSql(sql: string) {
  const container = localDbContainer();
  if (!container) throw new Error('Local Supabase database container is not running');
  return execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-t', '-A'],
    { input: sql, encoding: 'utf8' },
  );
}

test.describe('STYL-335–349 calendar OAuth and superadmin audit', () => {
  let acmeOwner: TestUserSession;
  let superadmin: TestUserSession;

  test.beforeAll(async () => {
    acmeOwner = await createTestUser({ tenantId: ACME, role: 'owner' });
    superadmin = await createTestSuperadminUser();
  });

  test.afterAll(async () => {
    await admin().from('tenant_integrations').delete().eq('tenant_id', ACME).eq('provider', 'google_calendar');
    await acmeOwner?.cleanup();
    await superadmin?.cleanup();
  });

  test('STYL-335: superadmin query tenant id is audited against the named tenant', async ({ request }) => {
    const db = admin();
    const res = await request.get(`/api/integrations/google/status?tenantId=${ACME}`, {
      headers: { Authorization: `Bearer ${superadmin.token}` },
    });
    expect(res.status()).toBe(200);

    await expect.poll(async () => {
      const { data: rows } = await db
        .from('admin_audit_log')
        .select('action, tenant_id')
        .eq('actor_user_id', superadmin.user.id)
        .eq('action', 'require_tenant_role')
        .eq('tenant_id', ACME)
        .order('created_at', { ascending: false })
        .limit(1);
      return rows?.length ?? 0;
    }, { timeout: 10_000 }).toBeGreaterThan(0);

    const req = new Request(`https://app.test/api/integrations/google/status?tenantId=${ACME}`, {
      method: 'GET',
    });
    expect(peekSuperadminTargetTenantId(req)).toBe(ACME);
  });

  test('STYL-337: replayed OAuth state is rejected on callback', async ({ request }) => {
    const state = signOAuthState({ userId: acmeOwner.user.id, tenantId: ACME });
    expect(state).toBeTruthy();
    const headers = { Authorization: `Bearer ${acmeOwner.token}` };
  const url = `/api/integrations/google/callback?code=real-oauth-code&state=${encodeURIComponent(state!)}`;

    const first = await request.get(url, { headers });
    expect([302, 400, 500]).toContain(first.status());

    const second = await request.get(url, { headers });
    expect(second.status()).toBe(400);
    const body = await second.json();
    expect(body.error).toMatch(/already used/i);
  });

  test('STYL-338: Microsoft authorize enforces the calendar add-on entitlement', async ({ request }) => {
    const authorizeSrc = readFileSync(
      join(process.cwd(), 'src/app/api/integrations/microsoft/authorize/route.ts'),
      'utf8',
    );
    expect(authorizeSrc).toContain('microsoft_calendar_addon_required');
    expect(authorizeSrc).toContain("getTenantEffectiveLimit(profile.tenant_id, 'microsoft_calendar')");

    const owner = await createTestUser({ tenantId: GLOBEX, role: 'owner' });
    const db = admin();
    const { data: flagsBefore } = await db.from('tenants').select('has_microsoft_calendar, is_active').eq('id', GLOBEX).single();
    try {
      await db.from('tenant_active_addons').delete().eq('tenant_id', GLOBEX).eq('addon_catalog_id', 'microsoft_calendar_addon');
      await db.from('tenants').update({ has_microsoft_calendar: false, is_active: false }).eq('id', GLOBEX);

      const res = await request.get('/api/integrations/microsoft/authorize', {
        headers: { Authorization: `Bearer ${owner.token}` },
        maxRedirects: 0,
      });
      expect(res.status()).toBeGreaterThanOrEqual(300);
      expect(res.status()).toBeLessThan(400);
      const location = res.headers().location || '';
      expect(location).toContain('microsoft_calendar_addon_required');
    } finally {
      await db.from('tenants').update({
        has_microsoft_calendar: flagsBefore?.has_microsoft_calendar ?? false,
        is_active: flagsBefore?.is_active ?? true,
      }).eq('id', GLOBEX);
      await owner.cleanup();
    }
  });

  test('STYL-338: production-like env refuses mock Microsoft client id', () => {
    const prodId = resolveMicrosoftOAuthClientId({
      APP_ENV: 'production',
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    });
    expect(prodId).toBeNull();
    expect(isMockMicrosoftOAuthClientId(prodId)).toBe(false);
    expect(isMockMicrosoftOAuthClientId('mock_microsoft_client_id')).toBe(true);

    const testId = resolveMicrosoftOAuthClientId({
      NODE_ENV: 'test',
      PLAYWRIGHT_TEST: 'true',
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    });
    expect(testId).toBeTruthy();
  });

  test('STYL-336: disconnect flow invokes Google revoke before delete', async () => {
    const root = join(process.cwd(), 'src/lib/calendar/push-sync/register-lifecycle.ts');
    const src = readFileSync(root, 'utf8');
    expect(src).toContain('revokeGoogleOAuthToken');
    expect(src).toMatch(/revokeGoogleOAuthToken[\s\S]*tenant_integrations[\s\S]*\.delete\(/);
  });

  test('STYL-336: Google disconnect deletes the integration row without calling revoke for mock tokens', async () => {
    const db = admin();
    await db.from('tenant_integrations').upsert({
      tenant_id: ACME,
      provider: 'google_calendar',
      refresh_token: 'mock_refresh_token',
      access_token: 'mock_access_token',
    });
    await disconnectGoogleCalendarIntegration(db, ACME);
    const { data } = await db
      .from('tenant_integrations')
      .select('id')
      .eq('tenant_id', ACME)
      .eq('provider', 'google_calendar');
    expect(data).toEqual([]);
  });

  test('STYL-336: revokeGoogleOAuthToken surfaces provider errors', async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => new Response('invalid', { status: 400 });
    try {
      await expect(revokeGoogleOAuthToken('real-token-value')).rejects.toThrow(/Google token revoke failed/);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('STYL-336: Microsoft disconnect surfaces integration delete failures', async () => {
    const failingAdmin = {
      from(table: string) {
        if (table === 'tenant_integrations') {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            maybeSingle: async () => ({ data: { refresh_token: 'mock_ms_refresh_token' }, error: null }),
            delete() {
              return {
                eq() {
                  return {
                    eq: async () => ({ error: { message: 'simulated delete failure' } }),
                  };
                },
              };
            },
          };
        }
        if (table === 'tenants') {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            maybeSingle: async () => ({ data: { microsoft_refresh_token: null }, error: null }),
            update() {
              return { eq: async () => ({ error: null }) };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    } as unknown as ReturnType<typeof admin>;

    await expect(disconnectMicrosoftCalendarIntegration(failingAdmin, ACME)).rejects.toThrow(/delete failed/i);
  });

  test('STYL-349: admin_audit_log is append-only for salon members', async () => {
    test.skip(!anonKey || !serviceKey, 'Requires local Supabase keys');

    const member = await createTestUser({ tenantId: ACME, role: 'member' });

    const grants = runLocalSql(`
      SELECT grantee || '|' || privilege_type
      FROM information_schema.role_table_grants
      WHERE table_schema = 'public' AND table_name = 'admin_audit_log'
      ORDER BY grantee, privilege_type;
    `).trim();
    expect(grants).toContain('authenticated|SELECT');
    expect(grants).not.toMatch(/^authenticated\|INSERT$/m);
    expect(grants).not.toMatch(/^authenticated\|UPDATE$/m);
    expect(grants).not.toMatch(/^authenticated\|DELETE$/m);

    const actorId = acmeOwner.user.id;
    const db = admin();
    const { error: insertErr } = await db.from('admin_audit_log').insert({
      actor_user_id: actorId,
      tenant_id: ACME,
      action: 'styl_349_fixture',
      detail: { fixture: true },
    });
    expect(insertErr).toBeNull();

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${member.token}` } },
    });

    const { error: updateErr } = await userClient
      .from('admin_audit_log')
      .update({ action: 'tampered' })
      .eq('action', 'styl_349_fixture');
    expect(updateErr).toBeTruthy();

    await db.from('admin_audit_log').delete().eq('action', 'styl_349_fixture');
    await member.cleanup();
  });
});