import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { withSuperAdmin } from '@/lib/auth/require-superadmin';
import { recordSuperadminAudit } from '@/lib/auth/superadmin-audit';

export const dynamic = 'force-dynamic';

export const GET = withSuperAdmin(async (request: NextRequest, _ctx, admin) => {
  try {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');

    if (!query) {
      return NextResponse.json({ results: [] });
    }

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);

    const queryWords = query.trim().split(/\s+/);
    let tenantQuery = supabaseAdmin.from('tenants').select('id, company_name');
    let botQuery = supabaseAdmin.from('chatbots').select('id, name, tenant_id');

    // Build ILIKE chain for each word to make it an AND search
    queryWords.forEach(word => {
      tenantQuery = tenantQuery.ilike('company_name', `%${word}%`);
      botQuery = botQuery.ilike('name', `%${word}%`);
    });

    const { data: tenants } = await tenantQuery.limit(20);
    const { data: chatbots } = await botQuery.limit(20);

    const tenantIdsToFetch = new Set<string>();
    
    // Add tenants found by chatbot name that weren't in the tenant search
    if (chatbots) {
      chatbots.forEach(bot => tenantIdsToFetch.add(bot.tenant_id));
    }

    let extraTenants: { id: string; company_name: string | null }[] = [];
    if (tenantIdsToFetch.size > 0) {
      const existingIds = new Set(tenants?.map(t => t.id) || []);
      const missingIds = Array.from(tenantIdsToFetch).filter(id => !existingIds.has(id));
      
      if (missingIds.length > 0) {
        const { data: moreTenants } = await supabaseAdmin
          .from('tenants')
          .select('id, company_name')
          .in('id', missingIds);
        if (moreTenants) extraTenants = moreTenants;
      }
    }

    const allTenants = [...(tenants || []), ...extraTenants];

    // Build response array
    const results = allTenants.map(tenant => {
      const tenantBots = chatbots?.filter(b => b.tenant_id === tenant.id) || [];
      return {
        tenant_id: tenant.id,
        company_name: tenant.company_name,
        matched_chatbots: tenantBots.map(b => b.name)
      };
    });

    const { data: actorProfile } = await supabaseAdmin
      .from('profiles')
      .select('tenant_id')
      .eq('id', admin.userId)
      .maybeSingle();
    const actorTenantId = String(actorProfile?.tenant_id || admin.userId);

    recordSuperadminAudit({
      action: 'impersonate_search',
      userId: admin.userId,
      tenantId: actorTenantId,
      detail: {
        query: query.slice(0, 200),
        resultCount: results.length,
        matchedTenantIds: results.map((row) => row.tenant_id).slice(0, 20),
      },
    });

    return NextResponse.json({ results });
  } catch (err: unknown) {
    console.error('[Impersonate Search API] Error:', err);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
});
