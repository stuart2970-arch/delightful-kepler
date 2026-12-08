import { createClient } from '@supabase/supabase-js';

export type SuperadminAuditEntry = {
  action: string;
  userId: string;
  tenantId: string;
  claimedTenantId?: string | null;
  detail?: Record<string, unknown>;
};

const entries: SuperadminAuditEntry[] = [];

function auditAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function persistAdminAudit(entry: SuperadminAuditEntry): Promise<void> {
  const supabase = auditAdminClient();
  if (!supabase) return;
  const { error } = await supabase.from('admin_audit_log').insert({
    actor_user_id: entry.userId,
    tenant_id: entry.tenantId || null,
    claimed_tenant_id: entry.claimedTenantId ?? null,
    action: entry.action,
    detail: entry.detail ?? {},
  });
  if (error) {
    if (error.code === '42P01') {
      console.warn('[superadmin-audit] admin_audit_log table missing; persistence disabled until migration runs');
      return;
    }
    console.error('[superadmin-audit] failed to persist audit row:', error.message);
  }
}

/** In-process sink for tests, plus append-only persistence when admin_audit_log exists. */
export function recordSuperadminAudit(entry: SuperadminAuditEntry): void {
  entries.push(entry);
  console.info('[superadmin-audit]', JSON.stringify(entry));
  void persistAdminAudit(entry);
}

export function getSuperadminAuditEntries(): SuperadminAuditEntry[] {
  return [...entries];
}

export function resetSuperadminAuditForTests(): void {
  entries.length = 0;
}