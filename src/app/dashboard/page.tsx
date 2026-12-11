import { checkIsSuperAdmin } from '@/lib/auth/require-superadmin';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import DashboardClient from '@/components/DashboardClient';
import { redirect } from 'next/navigation';
import {
  customerFeatureLabel,
  getTenantChannelFlags,
  isVoiceConsumptionFeature,
  loadTenantVoiceGateAllowance,
  sumVoiceConsumption,
  VOICE_CONSUMPTION_FEATURE_IDS,
} from '@/lib/entitlements';
import { usageAlertLevel } from '@/lib/usage-alerts';
import { applyPublicAddonFilter } from '@/lib/addons/public-catalogue';
import { buildAccountOwnership } from '@/lib/billing/account-ownership';
import { computeKnowledgeItemsLimit } from '@/lib/billing/bolt-on';
import { isPurchasedPackSectorTag } from '@/lib/billing/credit-allocation-policy';
import { loadTenantSmsAllowance } from '@/lib/sms/sms-allowance';
import { notifySmsTextsRunOut, smsCapacityAlert, smsRemindersPaused } from '@/lib/sms/sms-runout';
import type { CatalogAddon, InclusionRecord, PurchaseRecord } from '@/lib/billing/account-ownership';
import { fetchTenantProfile, salonNameFromTenant } from '@/lib/tenant-profile';
import { isRwgUiEnabled } from '@/lib/rwg-ui';
import { STAFF_PUBLIC_COLUMNS } from '@/lib/staff/public-columns';
import {
  isPostgresMissingColumnError,
  missingPostgresColumnName,
  MINIMAL_TENANT_ACTIVE_ADDON_COLUMNS,
} from '@/lib/postgres/missing-column-error';
import {
  countMessagesExcludingPreviewSessions,
  NON_PREVIEW_CONVERSATION_OR,
} from '@/lib/metrics/preview-session';

export const dynamic = 'force-dynamic';

// Helper to create server-side Supabase client (Always uses Anon Key + User Token)
async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  const supabaseUrl = process.env.SUPABASE_URL || process.env['NEXT_PUBLIC_' + 'SUPABASE_URL'];
  const key = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !key) {
    throw new Error('Missing Supabase environment variables');
  }

  return createServerClient(supabaseUrl, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        } catch {
          // Safe to ignore in Server Components
        }
      },
    },
  });
}

function isMobileNumber(num?: string | null): boolean {
  if (!num) return false;
  const clean = num.replace(/[^\d+]/g, '');
  return /^(?:\+447|07|447|00447)/.test(clean);
}

export default async function DashboardPage(props: { searchParams?: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const resolvedSearchParams = props.searchParams ? await props.searchParams : {};
  const initialTab = typeof resolvedSearchParams.tab === 'string' ? resolvedSearchParams.tab : undefined;
  const supabase = await createSupabaseServerClient();
  
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  // 1. Enforce Authentication Redirect
  if (authError || !user) {
    redirect('/login');
  }

  const userEmail = user.email || '';
  const userName = user.user_metadata?.full_name || user.user_metadata?.name || 'User';

  let tenantId = '';
  let tenantName = 'My Workspace';
  let isSuperAdmin = false;
  let domain = '';
  let businessAddress = '';
  let postcode = '';
  let bookingMode = 'single_calendar';
  let bookingUrl = '';
  let generalOperatingHours = {};
  let operatingHoursOverrides = [];
  let holidaySettings = {};
  let globalVoiceDisclaimer = '';
  
  let initialGoogleConnected = false;
  let initialGoogleConnectedEmail = null;
  let initialTwilioShadowNumber = null;
  let initialTwilioMobileNumber = null;
  
  let chatbots: any[] = [];
  let conversations: any[] = [];
  let services: any[] = [];
  let staff: any[] = [];
  let appointments: any[] = [];
  let metrics = {
    chatbotsCount: 0,
    chunksCount: 0,
    sessionsCount: 0,
    messagesCount: 0,
  };
  let rwgConfig: any = {
    is_rwg_enabled: false,
    rwg_business_name: '',
    rwg_street_address: '',
    rwg_city: '',
    rwg_postcode: '',
    rwg_phone: '',
    is_registered_business_address: false
  };
  let tradingAddressStreet = '';
  let tradingAddressCity = '';
  let tradingAddressPostcode = '';
  let tradingAddressPhone = '';
  let companyRegistrationNumber = '';
  let registeredAddressStreet = '';
  let registeredAddressCity = '';
  let registeredAddressPostcode = '';
  let isRegisteredCompany = false;
  let registeredAddressSameAsTrading = true;
  let rwgAddressSameAsTrading = true;
  let businessCategoryId = '';
  let businessCategoryName = '';
  let userRole: 'owner' | 'admin' | 'member' = 'owner';
  let billingData: any = {
    planTier: 'base_tier',
    entitlements: [],
    usage: { chunks: 0, messages: 0 },
    addons: [],
    channelFlags: { has_landline: false, has_mobile: false, has_whatsapp: false, has_google_calendar: false, has_microsoft_calendar: false },
    rolloverUsage: { voice_minutes_allocated: 0, voice_minutes_consumed: 0, voice_minutes_remaining: 0, sms_allocated: 0, sms_consumed: 0, sms_remaining: 0 },
    thresholds: [],
  };
  let initialHasGoogleCalendarAddon = false;
  let initialHasMicrosoftCalendarAddon = false;
  let superadminData: any = null;

  try {
    // 2. Fetch User Profile & Tenant Mapping (using maybeSingle to prevent PGRST116 errors)
    const { data: profile } = await supabase
      .from('profiles')
      .select('tenant_id, is_super_admin, role')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || !profile.tenant_id) {
      console.warn(`[Dashboard] No tenant provisioned for user ${user.id}.`);
    } else {
      tenantId = profile.tenant_id;
      isSuperAdmin = await checkIsSuperAdmin(user.id);
      userRole = (profile.role as 'owner' | 'admin' | 'member') || 'owner';
      
      const tenantQuery = await fetchTenantProfile(supabase, tenantId);
      // A non-literal select string is typed as GenericStringError by supabase-js.
      const tenant = tenantQuery.data as Record<string, any> | null;
      const tenantError = tenantQuery.error;

      if (tenantError) {
        console.error('[Dashboard] Tenant profile query failed:', tenantError.message);
      }
      
      if (tenant) {
        if (tenant.has_google_calendar) {
          initialHasGoogleCalendarAddon = true;
        }
        if (tenant.has_microsoft_calendar) {
          initialHasMicrosoftCalendarAddon = true;
        }
        tenantName = salonNameFromTenant(tenant.company_name) || 'My Workspace';
        domain = tenant.domain || '';
        businessAddress = tenant.trading_address_street || '';
        postcode = tenant.trading_address_postcode || '';
        bookingMode = tenant.booking_mode || 'single_calendar';
        bookingUrl = tenant.booking_url || '';
        tradingAddressStreet = tenant.trading_address_street || '';
        tradingAddressCity = tenant.trading_address_city || '';
        tradingAddressPostcode = tenant.trading_address_postcode || '';
        tradingAddressPhone = tenant.trading_address_phone || tenant.twilio_shadow_number || '';
        rwgConfig = {
          is_rwg_enabled: tenant.is_rwg_enabled || false,
          rwg_business_name: tenant.rwg_business_name || tenant.company_name || '',
          rwg_street_address: tenant.rwg_street_address || tradingAddressStreet,
          rwg_city: tenant.rwg_city || tradingAddressCity,
          rwg_postcode: tenant.rwg_postcode || tradingAddressPostcode,
          rwg_phone: tenant.rwg_phone || tradingAddressPhone,
          is_registered_business_address: tenant.is_registered_business_address || false,
        };
        companyRegistrationNumber = tenant.company_registration_number || '';
        registeredAddressStreet = tenant.registered_address_street || '';
        registeredAddressCity = tenant.registered_address_city || '';
        registeredAddressPostcode = tenant.registered_address_postcode || '';
        isRegisteredCompany = tenant.is_registered_company || false;
        registeredAddressSameAsTrading = tenant.registered_address_same_as_trading !== false;
        rwgAddressSameAsTrading = tenant.rwg_address_same_as_trading !== false;
        businessCategoryId = typeof tenant.business_category_id === 'string' ? tenant.business_category_id : '';
        businessCategoryName = typeof tenant.business_category_name === 'string' ? tenant.business_category_name : '';
        generalOperatingHours = tenant.general_operating_hours || {};
        operatingHoursOverrides = tenant.operating_hours_overrides || [];
        holidaySettings = tenant.holiday_settings || {};
        
        const isMobileNumber = (num?: string | null): boolean => {
          if (!num) return false;
          const clean = num.replace(/[^\d+]/g, '');
          return /^(?:\+447|07|447|00447)/.test(clean);
        };

        const rawShadow = tenant.twilio_shadow_number || null;
        const rawMobile = tenant.twilio_mobile_number || null;

        let shadow: string | null = null;
        let mobile: string | null = null;

        if (rawShadow && isMobileNumber(rawShadow)) {
          mobile = rawShadow;
          shadow = null;
          supabase.from('tenants').update({ twilio_shadow_number: null, twilio_mobile_number: rawShadow }).eq('id', tenantId).then();
        } else {
          shadow = rawShadow;
        }

        if (rawMobile) {
          mobile = rawMobile;
        }

        initialTwilioShadowNumber = shadow;
        initialTwilioMobileNumber = mobile;
      }

      // Check Google Connection Status
      const { data: googleIntegration } = await supabase
        .from('tenant_integrations')
        .select('account_email')
        .eq('tenant_id', tenantId)
        .eq('provider', 'google_calendar')
        .maybeSingle();
      
      if (googleIntegration) {
        initialGoogleConnected = true;
        initialGoogleConnectedEmail = googleIntegration.account_email || null;
      }
    }

    // 3. Securely Fetch Dashboard Data using RLS
    let isImpersonating = false;
    let queryClient = supabase;
    const resolvedParams = props.searchParams ? await props.searchParams : {};
    const initialTab = typeof resolvedParams.tab === 'string' ? resolvedParams.tab : undefined;
    
    if (isSuperAdmin && resolvedParams.tenant_id && typeof resolvedParams.tenant_id === 'string') {
      tenantId = resolvedParams.tenant_id;
      isImpersonating = true;
      
      const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!;
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
      queryClient = createClient(supabaseUrl, serviceRoleKey);
      
      // Override tenant mapping to fetch impersonated tenant data
      const impTenantQuery = await fetchTenantProfile(queryClient, tenantId);
      const impTenant = impTenantQuery.data as Record<string, any> | null;
      const impTenantError = impTenantQuery.error;

      if (impTenantError) {
        console.error('[Dashboard] Impersonated tenant profile query failed:', impTenantError.message);
      }
        
      if (impTenant) {
        tenantName = salonNameFromTenant(impTenant.company_name) || 'My Workspace';
        domain = impTenant.domain || '';
        businessAddress = impTenant.trading_address_street || '';
        postcode = impTenant.trading_address_postcode || '';
        bookingMode = impTenant.booking_mode || 'single_calendar';
        bookingUrl = impTenant.booking_url || '';
        tradingAddressStreet = impTenant.trading_address_street || '';
        tradingAddressCity = impTenant.trading_address_city || '';
        tradingAddressPostcode = impTenant.trading_address_postcode || '';
        tradingAddressPhone = impTenant.trading_address_phone || impTenant.twilio_shadow_number || '';
        rwgConfig = {
          is_rwg_enabled: impTenant.is_rwg_enabled || false,
          rwg_business_name: impTenant.rwg_business_name || impTenant.company_name || '',
          rwg_street_address: impTenant.rwg_street_address || tradingAddressStreet,
          rwg_city: impTenant.rwg_city || tradingAddressCity,
          rwg_postcode: impTenant.rwg_postcode || tradingAddressPostcode,
          rwg_phone: impTenant.rwg_phone || tradingAddressPhone,
          is_registered_business_address: impTenant.is_registered_business_address || false,
        };
        companyRegistrationNumber = impTenant.company_registration_number || '';
        registeredAddressStreet = impTenant.registered_address_street || '';
        registeredAddressCity = impTenant.registered_address_city || '';
        registeredAddressPostcode = impTenant.registered_address_postcode || '';
        isRegisteredCompany = impTenant.is_registered_company || false;
        registeredAddressSameAsTrading = impTenant.registered_address_same_as_trading !== false;
        rwgAddressSameAsTrading = impTenant.rwg_address_same_as_trading !== false;
        businessCategoryId = typeof impTenant.business_category_id === 'string' ? impTenant.business_category_id : '';
        businessCategoryName = typeof impTenant.business_category_name === 'string' ? impTenant.business_category_name : '';
        generalOperatingHours = impTenant.general_operating_hours || {};
        operatingHoursOverrides = impTenant.operating_hours_overrides || [];
        holidaySettings = impTenant.holiday_settings || {};

        const rawImpShadow = impTenant.twilio_shadow_number || null;
        const rawImpMobile = impTenant.twilio_mobile_number || null;

        let impShadow: string | null = null;
        let impMobile: string | null = null;

        if (rawImpShadow && isMobileNumber(rawImpShadow)) {
          impMobile = rawImpShadow;
          impShadow = null;
          queryClient.from('tenants').update({ twilio_shadow_number: null, twilio_mobile_number: rawImpShadow }).eq('id', tenantId).then();
        } else {
          impShadow = rawImpShadow;
        }

        if (rawImpMobile) {
          impMobile = rawImpMobile;
        }

        initialTwilioShadowNumber = impShadow;
        initialTwilioMobileNumber = impMobile;
      }

      // Check Google Connection Status for Impersonated Tenant
      const { data: googleIntegration } = await queryClient
        .from('tenant_integrations')
        .select('account_email')
        .eq('tenant_id', tenantId)
        .eq('provider', 'google_calendar')
        .maybeSingle();
      
      if (googleIntegration) {
        initialGoogleConnected = true;
        initialGoogleConnectedEmail = googleIntegration.account_email || null;
      } else {
        initialGoogleConnected = false;
        initialGoogleConnectedEmail = null;
      }
    }

    let queryFilter = tenantId ? { key: 'tenant_id', value: tenantId } : null;

    // Chatbots
    if (queryFilter && queryFilter.value) {
      const { data: bots } = await queryClient.from('chatbots').select('*').eq(queryFilter.key, queryFilter.value).order('created_at', { ascending: false });
      if (bots) chatbots = bots;

      const { data: convs } = await queryClient.from('conversations').select('*').eq(queryFilter.key, queryFilter.value).order('created_at', { ascending: false });
      if (convs) {
        conversations = convs.filter((conversation) => {
          const sessionId = conversation?.user_session_id;
          return typeof sessionId !== 'string' || !sessionId.startsWith('preview-');
        });
      }

      const { data: srvs } = await queryClient.from('services').select('*, staff_services(*)').eq(queryFilter.key, queryFilter.value).order('created_at', { ascending: false });
      services = srvs || [];

      const { data: stff } = await queryClient.from('staff').select(STAFF_PUBLIC_COLUMNS).eq(queryFilter.key, queryFilter.value).order('created_at', { ascending: false });
      staff = stff || [];

      const { data: appts } = await queryClient.from('appointments').select('*').eq(queryFilter.key, queryFilter.value).order('created_at', { ascending: false });
      appointments = appts || [];
    }

    // Metrics (Chunks)
    let chunksCount = 0;
    const chatbotIds = (chatbots || []).map((b: any) => b.id);
    if (chatbotIds.length > 0) {
      const { count } = await queryClient
        .from('document_chunks')
        .select('*', { count: 'estimated', head: true })
        .in('chatbot_id', chatbotIds);
      chunksCount = count || 0;
    }

    // Metrics (Messages) — exclude dashboard preview sessions (STYL-286)
    let msgsCount = 0;
    const nonPreviewConversationIds = conversations.map((conversation: { id: string }) => conversation.id);
    if (nonPreviewConversationIds.length > 0) {
      const { count } = await queryClient
        .from('messages')
        .select('*', { count: 'estimated', head: true })
        .in('conversation_id', nonPreviewConversationIds);
      msgsCount = count || 0;
    }

    metrics = {
      chatbotsCount: chatbots.length,
      chunksCount: chunksCount || 0,
      sessionsCount: conversations.length,
      messagesCount: msgsCount || 0,
    };
    
    // 4. Fetch Billing Data
    billingData.usage.chunks = chunksCount || 0;

    if (tenantId) {
      try {
        const flags = await getTenantChannelFlags(tenantId);
        billingData.channelFlags = flags;
        if (flags.has_google_calendar) {
          initialHasGoogleCalendarAddon = true;
        }
        if (flags.has_microsoft_calendar) {
          initialHasMicrosoftCalendarAddon = true;
        }
      } catch (flagErr) {
        console.warn('[Dashboard] Could not fetch channel flags:', flagErr);
      }

      const { data: tenantData } = await queryClient.from('tenants').select('plan_tier, has_landline, has_mobile, has_whatsapp, has_google_calendar, has_microsoft_calendar').eq('id', tenantId).maybeSingle();
      const currentTierId = tenantData?.plan_tier || 'base_tier';
      billingData.planTier = currentTierId;

      if (tenantData?.has_google_calendar) {
        initialHasGoogleCalendarAddon = true;
      }
      if (tenantData?.has_microsoft_calendar) {
        initialHasMicrosoftCalendarAddon = true;
      }

      // Fetch dynamic tier info from subscription_tiers
      const { data: tierRow } = await queryClient
        .from('subscription_tiers')
        .select('*')
        .eq('id', currentTierId)
        .maybeSingle();

      if (tierRow) {
        billingData.tierDetails = {
          name: tierRow.name,
          monthly_price: tierRow.monthly_price,
        };
      } else {
        const { data: baseTierRow } = await queryClient
          .from('subscription_tiers')
          .select('*')
          .eq('id', 'base_tier')
          .maybeSingle();
        if (baseTierRow) {
          billingData.tierDetails = {
            name: baseTierRow.name,
            monthly_price: baseTierRow.monthly_price,
          };
        }
      }

      // Fetch dynamic entitlements, falling back to base_tier if missing or empty
      let { data: entitlements } = await queryClient
        .from('tier_entitlements')
        .select('feature_id, limit_value, features(name, is_metered)')
        .eq('tier_id', currentTierId);

      if (!entitlements || entitlements.length === 0 || !entitlements.some(e => e.feature_id === 'message_allowance')) {
        const { data: fallbackEnts } = await queryClient
          .from('tier_entitlements')
          .select('feature_id, limit_value, features(name, is_metered)')
          .eq('tier_id', 'base_tier');
        if (fallbackEnts && fallbackEnts.length > 0) {
          entitlements = fallbackEnts;
        }
      }
      if (entitlements) billingData.entitlements = entitlements;

      // Fetch catalog for dynamic rendering (sellable only)
      const catalogQuery = queryClient
        .from('addon_catalog')
        .select('*');
      const { data: catalogItems } = await applyPublicAddonFilter(catalogQuery)
        .order('display_order', { ascending: true });
      if (catalogItems) {
        billingData.catalog = catalogItems;
      }
      
      const firstDay = new Date();
      firstDay.setDate(1);
      firstDay.setHours(0, 0, 0, 0);

      // Current user usage (standard monthly)
      const { data: usageRows } = await queryClient
        .from('usage_ledger')
        .select('quantity, feature_id, usage_type')
        .eq('tenant_id', tenantId)
        .gte('recorded_at', firstDay.toISOString());
      
      if (usageRows) {
        billingData.usage.messages = usageRows
          .filter(r => r.feature_id === 'message_allowance')
          .reduce((sum, r) => sum + (r.quantity || 0), 0);
      }

      // Fetch bolt-on purchases. Optional columns drop out one at a time when migrations are pending.
      const addonCatalogEmbed = `
          addon_catalog (
            name,
            category,
            monthly_price_pence,
            included_voice_minutes,
            included_sms,
            included_messages,
            included_data_chunks,
            is_active
          )
        `;

      let addonTopLevelFields = [
        'price_paid_pence',
        'id',
        'addon_catalog_id',
        'quantity',
        'is_active',
        'activated_at',
        'cancel_at_period_end',
        'cancel_at',
      ];
      let purchaseRows: any[] = [];
      for (let attempt = 0; attempt < addonTopLevelFields.length + 1; attempt += 1) {
        const select = [...addonTopLevelFields, addonCatalogEmbed].join(',\n          ');
        const result = await queryClient
          .from('tenant_active_addons')
          .select(select)
          .eq('tenant_id', tenantId);
        if (!result.error) {
          purchaseRows = result.data || [];
          break;
        }
        if (!isPostgresMissingColumnError(result.error)) {
          console.warn('[Dashboard] tenant_active_addons read failed:', result.error.message);
          break;
        }
        const missing = missingPostgresColumnName(result.error);
        if (missing && addonTopLevelFields.includes(missing)) {
          console.warn(`[Dashboard] ${missing} column is not available yet:`, result.error.message);
          addonTopLevelFields = addonTopLevelFields.filter((field) => field !== missing);
          continue;
        }
        console.warn('[Dashboard] tenant_active_addons missing-column fallback using minimal columns:', result.error.message);
        addonTopLevelFields = [...MINIMAL_TENANT_ACTIVE_ADDON_COLUMNS];
      }
      const activeAddons = purchaseRows.filter((row: any) => row.is_active);
      billingData.addons = activeAddons.map((a: any) => ({
        id: a.id,
        addon_catalog_id: a.addon_catalog_id,
        name: a.addon_catalog?.name || '',
        category: a.addon_catalog?.category || '',
        monthly_price_pence: a.addon_catalog?.monthly_price_pence || 0,
        price_paid_pence: a.price_paid_pence ?? null,
        cancel_at_period_end: a.cancel_at_period_end === true,
        cancel_at: a.cancel_at ?? null,
        included_voice_minutes: a.addon_catalog?.included_voice_minutes || 0,
        included_sms: a.addon_catalog?.included_sms || 0,
        included_messages: a.addon_catalog?.included_messages || 0,
        included_data_chunks: a.addon_catalog?.included_data_chunks || 0,
        quantity: a.quantity ?? 1,
        is_active: a.is_active,
        catalog_is_active: a.addon_catalog?.is_active ?? true,
        activated_at: a.activated_at,
      }));
      if (billingData.addons.some((a: any) => a.category === 'google_calendar' || a.addon_catalog_id === 'google_calendar_addon')) {
        initialHasGoogleCalendarAddon = true;
      }
      if (billingData.addons.some((a: any) => a.category === 'microsoft_calendar' || a.addon_catalog_id === 'microsoft_calendar_addon')) {
        initialHasMicrosoftCalendarAddon = true;
      }

      const { data: knowledgeOverrideRow } = await queryClient
        .from('tenant_feature_overrides')
        .select('override_limit_value')
        .eq('tenant_id', tenantId)
        .eq('feature_id', 'knowledge_data_chunks')
        .maybeSingle();

      billingData.knowledgeItemsLimit =
        computeKnowledgeItemsLimit({
          entitlements: billingData.entitlements,
          overrideLimit: knowledgeOverrideRow?.override_limit_value,
          hasKnowledgeOverride: Boolean(knowledgeOverrideRow),
          addons: billingData.addons,
        }) ?? undefined;

      const { data: inclusionRows, error: inclusionError } = await queryClient
        .from('tenant_addon_inclusions')
        .select('addon_catalog_id, included, price_paid_pence')
        .eq('tenant_id', tenantId);
      if (inclusionError) {
        console.warn('[Dashboard] Include switch is not available yet:', inclusionError.message);
      }

      const planPrice = billingData.tierDetails?.monthly_price;
      billingData.ownership = buildAccountOwnership({
        plan: {
          name: billingData.tierDetails?.name || currentTierId,
          price_pence: planPrice == null ? null : Math.round(Number(planPrice) * 100),
        },
        catalog: (billingData.catalog || []) as CatalogAddon[],
        purchases: purchaseRows.map((row: any) => ({
          addon_catalog_id: row.addon_catalog_id,
          is_active: Boolean(row.is_active),
          price_paid_pence: row.price_paid_pence ?? null,
          cancel_at_period_end: row.cancel_at_period_end === true,
          cancel_at: row.cancel_at ?? null,
        })) as PurchaseRecord[],
        inclusions: inclusionError ? [] : ((inclusionRows || []) as InclusionRecord[]),
      });

      // Fetch 3-month rolling usage for voice/SMS
      const now = new Date();
      const threeMonthsAgo = new Date(now);
      threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

      const { data: allocationRows } = await queryClient
        .from('usage_ledger')
        .select('feature_id, quantity, sector_tag')
        .eq('tenant_id', tenantId)
        .eq('usage_type', 'allocation')
        .in('feature_id', ['voice_minutes', 'sms_messages'])
        .gte('expires_at', now.toISOString())
        .gte('billing_period_start', threeMonthsAgo.toISOString());
      const allocations = (allocationRows || []).filter((row: { sector_tag?: string | null }) =>
        isPurchasedPackSectorTag(row.sector_tag),
      );

      const { data: consumptions } = await queryClient
        .from('usage_ledger')
        .select('feature_id, quantity')
        .eq('tenant_id', tenantId)
        .eq('usage_type', 'consumption')
        .in('feature_id', [...VOICE_CONSUMPTION_FEATURE_IDS, 'sms_messages'])
        .gte('recorded_at', threeMonthsAgo.toISOString());

      const sumFeature = (rows: any[] | null, fid: string) =>
        (rows || []).filter(r => r.feature_id === fid).reduce((s, r) => s + (r.quantity || 0), 0);

      const voiceGate = await loadTenantVoiceGateAllowance(tenantId, queryClient);
      let voiceGateAllowance: number | null = null;
      let voiceAllocated = 0;
      let voiceConsumedForDisplay = sumVoiceConsumption(consumptions);
      if (voiceGate.ok) {
        voiceGateAllowance = voiceGate.snapshot.allowanceMinutes;
        voiceAllocated =
          voiceGate.snapshot.allowanceMinutes != null
            ? voiceGate.snapshot.allowanceMinutes
            : voiceGate.snapshot.balance.allocated;
        voiceConsumedForDisplay = voiceGate.snapshot.consumed;
      }
      const smsAllowance = await loadTenantSmsAllowance(tenantId, queryClient);
      const smsAllocated = smsAllowance.ok ? smsAllowance.balance.allocated : sumFeature(allocations, 'sms_messages');
      const smsConsumed = smsAllowance.ok
        ? smsAllowance.balance.consumed
        : sumFeature(consumptions, 'sms_messages');
      billingData.rolloverUsage = {
        voice_minutes_allocated: voiceAllocated,
        voice_minutes_consumed: voiceConsumedForDisplay,
        voice_minutes_remaining: Math.max(0, voiceAllocated - voiceConsumedForDisplay),
        sms_allocated: smsAllocated,
        sms_consumed: smsConsumed,
        sms_remaining: Math.max(0, smsAllocated - smsConsumed),
      };

      // In-app usage alerts: warning at 80%, limit at 100%.
      const thresholds: any[] = [];
      const featureUpgradeMap: Record<string, { category: string; addonId: string; defaultName: string }> = {
        knowledge_data_chunks: { category: 'data_pack', addonId: 'data_pack_500', defaultName: 'Extra Knowledge' },
        voice_minutes: { category: 'voice_pack', addonId: 'voice_pack_20', defaultName: 'Voice Minutes Pack' },
        sms_messages: { category: 'sms_pack', addonId: 'sms_pack_100', defaultName: 'SMS Text Pack' },
      };
      const catalogMap = new Map((billingData.catalog || []).map((c: any) => [c.id, c]));

      for (const ent of (billingData.entitlements || [])) {
        if (!ent.limit_value || ent.limit_value <= 0) continue;
        let currentUsage = 0;
        let limit = Number(ent.limit_value);

        if (ent.feature_id === 'knowledge_data_chunks') {
          currentUsage = chunksCount || 0;
          const knowledgeLimit = computeKnowledgeItemsLimit({
            entitlements: billingData.entitlements,
            overrideLimit: knowledgeOverrideRow?.override_limit_value,
            hasKnowledgeOverride: Boolean(knowledgeOverrideRow),
            addons: billingData.addons,
          });
          if (knowledgeLimit == null) continue;
          limit = knowledgeLimit;
        } else if (ent.feature_id === 'message_allowance') {
          currentUsage = billingData.usage.messages || 0;
        } else if (ent.feature_id === 'voice_minutes') {
          currentUsage = billingData.rolloverUsage.voice_minutes_consumed || 0;
          if (voiceGateAllowance != null) {
            limit = voiceGateAllowance;
          }
        } else if (ent.feature_id === 'sms_messages') {
          currentUsage = billingData.rolloverUsage.sms_consumed || 0;
          if (billingData.rolloverUsage.sms_allocated > 0) {
            limit = billingData.rolloverUsage.sms_allocated;
          }
        }

        if (!limit || limit <= 0) continue;
        const percentUsed = Math.round((currentUsage / limit) * 100);
        const alertLevel = usageAlertLevel(percentUsed);
        if (alertLevel !== 'none') {
          if (ent.feature_id === 'message_allowance') {
            thresholds.push({
              featureId: ent.feature_id,
              featureName: customerFeatureLabel(ent.feature_id, ent.features?.name) || 'Monthly Chat Conversations',
              percentUsed,
              currentUsage,
              limit,
              alertLevel,
              upgradeAction: 'plan',
              upgradeCategory: 'plan',
              upgradeAddonId: '',
              upgradeAddonName: '',
              upgradePricePence: 0,
            });
            continue;
          }
          const upgrade = featureUpgradeMap[ent.feature_id];
          if (upgrade) {
            const catalogItem: any = catalogMap.get(upgrade.addonId);
            const upgradePricePence = catalogItem?.monthly_price_pence ?? 0;
            const upgradeAddonName = catalogItem?.name || upgrade.defaultName;

            thresholds.push({
              featureId: ent.feature_id,
              featureName: customerFeatureLabel(ent.feature_id, ent.features?.name) || ent.feature_id,
              percentUsed,
              currentUsage,
              limit,
              alertLevel,
              upgradeAction: 'addon',
              upgradeCategory: upgrade.category,
              upgradeAddonId: upgrade.addonId,
              upgradeAddonName,
              upgradePricePence,
            });
          }
        }
      }
      const smsAllocatedNow = Number(billingData.rolloverUsage.sms_allocated || 0);
      const smsConsumedNow = Number(billingData.rolloverUsage.sms_consumed || 0);
      const smsRemainingNow = Math.max(0, smsAllocatedNow - smsConsumedNow);
      billingData.smsRemindersPaused = smsRemindersPaused({
        allocated: smsAllocatedNow,
        remaining: smsRemainingNow,
      });
      if (smsAllocatedNow > 0 && !thresholds.some((row) => row.featureId === 'sms_messages')) {
        const alert = smsCapacityAlert({ allocated: smsAllocatedNow, consumed: smsConsumedNow });
        if (alert) {
          const catalogItem: any = catalogMap.get('sms_pack_100');
          thresholds.push({
            featureId: 'sms_messages',
            featureName: 'texts',
            percentUsed: alert.percentUsed,
            currentUsage: smsConsumedNow,
            limit: smsAllocatedNow,
            alertLevel: alert.alertLevel,
            upgradeAction: 'addon',
            upgradeCategory: 'sms_pack',
            upgradeAddonId: 'sms_pack_100',
            upgradeAddonName: catalogItem?.name || 'SMS Text Pack',
            upgradePricePence: catalogItem?.monthly_price_pence ?? 0,
          });
        }
      }
      billingData.thresholds = thresholds;
      if (billingData.smsRemindersPaused && tenantId) {
        try {
          await notifySmsTextsRunOut(tenantId, queryClient);
        } catch (noticeError) {
          console.error('[Dashboard] SMS run-out email failed', noticeError);
        }
      }
    }

    if (isSuperAdmin && !isImpersonating) {
      const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!;
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
      const adminSupabase = createClient(supabaseUrl, serviceRoleKey);

      let allTenantsList: any[] = [];
      let allUsage: any[] = [];
      let globalChatMessages = 0;
      let monthlyChatMessages = 0;
      let globalChatConversations = 0;
      let monthlyChatConversations = 0;
      let globalVoiceCalls = 0;
      let monthlyVoiceCalls = 0;
      let totalVoiceMinutes = 0;
      let monthlyVoiceMinutes = 0;

      const firstDay = new Date();
      firstDay.setDate(1);
      firstDay.setHours(0, 0, 0, 0);

      try {
        const [
          tenantsRes,
          usageRes,
          globalMsgsCount,
          monthlyMsgsCount,
          globalConvsRes,
          monthlyConvsRes,
          globalVoiceRes,
          monthlyVoiceRes,
          allTimeVoiceUsageRes
        ] = await Promise.all([
          adminSupabase.from('tenants').select('id, company_name, plan_tier, slug').order('created_at', { ascending: false }),
          adminSupabase.from('usage_ledger').select('quantity, feature_id, tenant_id, actual_cost, usage_type').gte('recorded_at', firstDay.toISOString()).limit(2000),
          countMessagesExcludingPreviewSessions(adminSupabase),
          countMessagesExcludingPreviewSessions(adminSupabase, { gteCreatedAt: firstDay.toISOString() }),
          adminSupabase.from('conversations').select('*', { count: 'estimated', head: true }).eq('is_voice_call', false).or(NON_PREVIEW_CONVERSATION_OR),
          adminSupabase.from('conversations').select('*', { count: 'estimated', head: true }).eq('is_voice_call', false).or(NON_PREVIEW_CONVERSATION_OR).gte('created_at', firstDay.toISOString()),
          adminSupabase.from('conversations').select('*', { count: 'estimated', head: true }).eq('is_voice_call', true),
          adminSupabase.from('conversations').select('*', { count: 'estimated', head: true }).eq('is_voice_call', true).gte('created_at', firstDay.toISOString()),
          adminSupabase.from('usage_ledger').select('quantity').eq('usage_type', 'consumption').in('feature_id', [...VOICE_CONSUMPTION_FEATURE_IDS]).limit(1000)
        ]);

        allTenantsList = tenantsRes.data || [];
        allUsage = usageRes.data || [];
        globalChatMessages = globalMsgsCount || 0;
        monthlyChatMessages = monthlyMsgsCount || 0;
        globalChatConversations = globalConvsRes.count || 0;
        monthlyChatConversations = monthlyConvsRes.count || 0;
        globalVoiceCalls = globalVoiceRes.count || 0;
        monthlyVoiceCalls = monthlyVoiceRes.count || 0;
        totalVoiceMinutes = (allTimeVoiceUsageRes.data || []).reduce((sum: number, u: any) => sum + (u.quantity || 0), 0);
        monthlyVoiceMinutes = allUsage
          .filter((u: any) => isVoiceConsumptionFeature(u.feature_id) && u.usage_type !== 'allocation')
          .reduce((sum: number, u: any) => sum + (u.quantity || 0), 0);
      } catch (err) {
        console.error('[Dashboard] Superadmin metrics query error:', err);
      }

      superadminData = {
        tenants: allTenantsList || [],
        usage: allUsage || [],
        totalChatMessages: globalChatMessages,
        monthlyChatMessages,
        totalChatConversations: globalChatConversations,
        monthlyChatConversations,
        totalVoiceCalls: globalVoiceCalls,
        monthlyVoiceCalls,
        totalVoiceMinutes,
        monthlyVoiceMinutes,
      };
    }

  } catch (err) {
    console.error('[Dashboard] Error querying secure database:', err);
  }

  return (
    <main className="min-h-0 bg-[var(--awb-color3)] text-[var(--awb-color7)] p-4 md:p-8 font-sans max-w-[1200px] mx-auto w-full">
      <DashboardClient
        isDevMode={false}
        tenantId={tenantId}
        tenantName={tenantName}
        userEmail={userEmail}
        userName={userName}
        initialChatbots={chatbots}
        initialConversations={conversations}
        initialServices={services}
        initialStaff={staff}
        initialAppointments={appointments}
        initialMetrics={metrics}
        isSuperAdmin={isSuperAdmin}
        initialDomain={domain}
        initialBusinessAddress={businessAddress}
        initialPostcode={postcode}
        initialTradingAddressStreet={tradingAddressStreet}
        initialTradingAddressCity={tradingAddressCity}
        initialTradingAddressPostcode={tradingAddressPostcode}
        initialTradingAddressPhone={tradingAddressPhone}
        initialCompanyRegistrationNumber={companyRegistrationNumber}
        initialRegisteredAddressStreet={registeredAddressStreet}
        initialRegisteredAddressCity={registeredAddressCity}
        initialRegisteredAddressPostcode={registeredAddressPostcode}
        initialIsRegisteredCompany={isRegisteredCompany}
        initialRegisteredAddressSameAsTrading={registeredAddressSameAsTrading}
        initialRwgAddressSameAsTrading={rwgAddressSameAsTrading}
        initialBusinessCategoryId={businessCategoryId}
        initialBusinessCategoryName={businessCategoryName}
        initialTwilioShadowNumber={initialTwilioShadowNumber}
        initialTwilioMobileNumber={initialTwilioMobileNumber}
        initialRwgConfig={rwgConfig}
        rwgUiEnabled={isRwgUiEnabled()}
        initialBookingMode={bookingMode}
        initialBookingUrl={bookingUrl}
        initialGeneralOperatingHours={generalOperatingHours}
        initialOperatingHoursOverrides={operatingHoursOverrides}
        initialHolidaySettings={holidaySettings}
        initialGoogleConnected={initialGoogleConnected}
        initialGoogleConnectedEmail={initialGoogleConnectedEmail}
        initialHasGoogleCalendarAddon={initialHasGoogleCalendarAddon}
        initialHasMicrosoftCalendarAddon={initialHasMicrosoftCalendarAddon}
        initialGlobalVoiceDisclaimer={globalVoiceDisclaimer}
        billingData={billingData}
        superadminData={superadminData}
        role={userRole}
        initialTab={initialTab}
        isImpersonating={isSuperAdmin && typeof resolvedSearchParams.tenant_id === 'string'}
      />
    </main>
  );
}
