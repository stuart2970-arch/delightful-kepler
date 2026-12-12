import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireTenantRole } from '@/lib/auth/require-tenant-role';
import { smsAutoTopupPatchFromBody } from '@/lib/sms/sms-auto-topup';
import { voiceAutoTopupPatchFromBody } from '@/lib/voice/voice-auto-topup';
import { openingHoursForSave, mergeHolidaySettings } from '@/lib/opening-hours';
import { isRwgUiEnabled } from '@/lib/rwg-ui';
import { resolveBusinessCategoryId } from '@/lib/business-category';
import {
  parseSmsReminderTiming,
  smsReminderEligibilityForTenant,
} from '@/lib/sms-reminders/eligibility';

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireTenantRole(req, ['owner', 'admin']);
    if (!auth.ok) return auth.response;

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    
    if (!supabaseUrl || !supabaseKey) {
      console.error('[Tenant Settings] Missing Supabase environment variables');
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json();
    // Membership decides the row. requireTenantRole rejects a body tenantId
    // that is not this user's tenant (superadmins may name one). Never pick
    // the first tenant when the body omits an id.
    const tenantId = auth.tenantId;
    let { 
      domain,
      rwgConfig,
      bookingMode, 
      bookingUrl,
      general_operating_hours,
      operating_hours_overrides,
      holiday_settings,
      flexible_breaks, flexibleBreaks,
      is_24_7, is247,
      open_public_holidays, openPublicHolidays,
      max_advance_weeks, maxAdvanceWeeks,

      // New Address Profile Fields
      trading_address_street, tradingAddressStreet,
      trading_address_city, tradingAddressCity,
      trading_address_postcode, tradingAddressPostcode,
      trading_address_phone, tradingAddressPhone,
      company_registration_number, companyRegistrationNumber,
      registered_address_street, registeredAddressStreet,
      registered_address_city, registeredAddressCity,
      registered_address_postcode, registeredAddressPostcode,
      is_registered_company, isRegisteredCompany,
      registered_address_same_as_trading, registeredAddressSameAsTrading,
      rwg_address_same_as_trading, rwgAddressSameAsTrading
    } = body;

    if (!tenantId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const hasSmsReminderFields =
      Object.prototype.hasOwnProperty.call(body, 'sms_reminders_enabled')
      || Object.prototype.hasOwnProperty.call(body, 'smsRemindersEnabled')
      || Object.prototype.hasOwnProperty.call(body, 'sms_reminder_timing')
      || Object.prototype.hasOwnProperty.call(body, 'smsReminderTiming');

    let smsReminderUpdate: Record<string, boolean | string> | null = null;
    if (hasSmsReminderFields) {
      const { data: tenantForSms } = await supabase
        .from('tenants')
        .select('twilio_mobile_number, sms_reminders_enabled, sms_reminder_timing')
        .eq('id', tenantId)
        .maybeSingle();

      const enabling =
        body.sms_reminders_enabled === true || body.smsRemindersEnabled === true;
      if (enabling) {
        const eligibility = smsReminderEligibilityForTenant(tenantForSms || {});
        if (!eligibility.eligible) {
          return NextResponse.json({ error: eligibility.reason }, { status: 403 });
        }
      }

      const rawTiming = body.sms_reminder_timing ?? body.smsReminderTiming;
      if (rawTiming !== undefined && rawTiming !== null && parseSmsReminderTiming(rawTiming) === null) {
        return NextResponse.json(
          { error: 'sms_reminder_timing must be 24h or morning_of.' },
          { status: 400 },
        );
      }

      smsReminderUpdate = {};
      if (body.sms_reminders_enabled !== undefined) {
        smsReminderUpdate.sms_reminders_enabled = Boolean(body.sms_reminders_enabled);
      }
      if (body.smsRemindersEnabled !== undefined) {
        smsReminderUpdate.sms_reminders_enabled = Boolean(body.smsRemindersEnabled);
      }
      if (rawTiming !== undefined && rawTiming !== null) {
        smsReminderUpdate.sms_reminder_timing = parseSmsReminderTiming(rawTiming)!;
      }
    }

    const hasBusinessCategory = Object.prototype.hasOwnProperty.call(body, 'businessCategoryId')
      || Object.prototype.hasOwnProperty.call(body, 'business_category_id');
    let categoryUpdate: { business_category_id: string | null; business_category_name: string | null } | null = null;
    if (hasBusinessCategory) {
      const rawCategory = body.business_category_id ?? body.businessCategoryId;
      if (rawCategory === null || rawCategory === undefined || String(rawCategory).trim() === '') {
        categoryUpdate = { business_category_id: null, business_category_name: null };
      } else {
        const resolved = resolveBusinessCategoryId(rawCategory);
        if (!resolved.ok) {
          return NextResponse.json({ error: resolved.message }, { status: 400 });
        }
        categoryUpdate = {
          business_category_id: resolved.category.id,
          business_category_name: resolved.category.name,
        };
      }
    }

    const persistBusinessCategory = async () => {
      if (!categoryUpdate) return null;
      const { error: categoryError } = await supabase
        .from('tenants')
        .update(categoryUpdate)
        .eq('id', tenantId);
      if (categoryError) {
        console.error('[Tenant Settings] Could not save business category:', categoryError.message);
        return NextResponse.json({ error: 'Could not save the business category.' }, { status: 500 });
      }
      return null;
    };

    if (general_operating_hours !== undefined) {
      general_operating_hours = openingHoursForSave(general_operating_hours);
    }

    const phoneKeys = [
      'twilio_shadow_number',
      'twilioShadowNumber',
      'twilio_mobile_number',
      'twilioMobileNumber',
    ];
    if (!auth.isSuperAdmin && phoneKeys.some((key) => body[key] !== undefined && body[key] !== null)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Merge onto the stored holiday JSON. Stamp accepted-by and accepted-at
    // only when acceptance changes from false or missing to true.
    let stampedHolidaySettings: Record<string, unknown> | undefined;
    if (holiday_settings !== undefined) {
      const { data: storedTenant } = await supabase
        .from('tenants')
        .select('holiday_settings')
        .eq('id', tenantId)
        .maybeSingle();
      stampedHolidaySettings = mergeHolidaySettings(
        storedTenant?.holiday_settings,
        holiday_settings,
        auth.email,
        new Date().toISOString(),
      );
    }

    // STYL-416: while Reserve with Google is hidden, ignore RwG writes.
    // Existing columns stay as stored. Other settings in the same request still save.
    const persistRwgFields = isRwgUiEnabled();

    // Tier 1: Core Base Fields (Guaranteed in all Supabase schemas)
    const baselineUpdate: Record<string, any> = {
      ...(domain !== undefined && { domain: domain ? domain.trim() : null }),
      ...(bookingMode !== undefined && { booking_mode: bookingMode }),
      ...(bookingUrl !== undefined && { booking_url: bookingUrl }),
      ...(general_operating_hours !== undefined && { general_operating_hours }),
      ...(body.twilio_shadow_number !== undefined && { twilio_shadow_number: body.twilio_shadow_number }),
      ...(body.twilioShadowNumber !== undefined && { twilio_shadow_number: body.twilioShadowNumber }),
      ...(body.twilio_mobile_number !== undefined && { twilio_mobile_number: body.twilio_mobile_number }),
      ...(body.twilioMobileNumber !== undefined && { twilio_mobile_number: body.twilioMobileNumber }),
      ...(persistRwgFields && rwgConfig !== undefined && { 
        is_rwg_enabled: rwgConfig.is_rwg_enabled,
        rwg_business_name: rwgConfig.rwg_business_name,
        rwg_street_address: rwgConfig.rwg_street_address,
        rwg_city: rwgConfig.rwg_city,
        rwg_postcode: rwgConfig.rwg_postcode,
        rwg_phone: rwgConfig.rwg_phone,
        is_registered_business_address: rwgConfig.is_registered_business_address
      }),
    };

    // Tier 2: Advanced Policy Fields (May be missing in unmigrated schemas)
    const advancedPolicyUpdate: Record<string, any> = {
      ...(operating_hours_overrides !== undefined && { operating_hours_overrides }),
      ...(stampedHolidaySettings !== undefined && { holiday_settings: stampedHolidaySettings }),
      ...((flexible_breaks !== undefined || flexibleBreaks !== undefined) && { flexible_breaks: flexible_breaks ?? flexibleBreaks }),
      ...((is_24_7 !== undefined || is247 !== undefined) && { is_24_7: is_24_7 ?? is247 }),
      ...((open_public_holidays !== undefined || openPublicHolidays !== undefined) && { open_public_holidays: open_public_holidays ?? openPublicHolidays }),
      ...((max_advance_weeks !== undefined || maxAdvanceWeeks !== undefined) && { max_advance_weeks: max_advance_weeks ?? maxAdvanceWeeks }),
      ...(smsReminderUpdate?.sms_reminders_enabled !== undefined && {
        sms_reminders_enabled: smsReminderUpdate.sms_reminders_enabled,
      }),
      ...(smsReminderUpdate?.sms_reminder_timing !== undefined && {
        sms_reminder_timing: smsReminderUpdate.sms_reminder_timing,
      }),
    };

    const smsAutoTopupTouched = [
      'sms_auto_topup',
      'smsAutoTopup',
      'sms_auto_topup_threshold',
      'smsAutoTopupThreshold',
      'sms_auto_topup_pack_sms',
      'smsAutoTopupPackSms',
      'sms_auto_topup_monthly_cap_pence',
      'smsAutoTopupMonthlyCapPence',
    ].some((key) => body[key] !== undefined);
    if (smsAutoTopupTouched) {
      const { data: smsCatalog } = await supabase
        .from('addon_catalog')
        .select('monthly_price_pence, max_price_pence, price_step_pence, included_sms, max_sms')
        .eq('id', 'sms_pack_100')
        .maybeSingle();
      const smsPatch = smsAutoTopupPatchFromBody(body, smsCatalog);
      if (!smsPatch.ok) {
        return NextResponse.json({ error: smsPatch.error }, { status: 400 });
      }
      Object.assign(advancedPolicyUpdate, smsPatch.patch || {});
    }

    const voiceAutoTopupTouched = [
      'voice_auto_topup',
      'voiceAutoTopup',
      'voice_auto_topup_threshold',
      'voiceAutoTopupThreshold',
      'voice_auto_topup_amount',
      'voiceAutoTopupAmount',
      'voice_auto_topup_monthly_cap_pence',
      'voiceAutoTopupMonthlyCapPence',
    ].some((key) => body[key] !== undefined);
    if (voiceAutoTopupTouched) {
      const { data: voiceCatalog } = await supabase
        .from('addon_catalog')
        .select('monthly_price_pence, max_price_pence, price_step_pence, included_voice_minutes, max_voice_minutes')
        .eq('id', 'voice_pack_20')
        .maybeSingle();
      const voicePatch = voiceAutoTopupPatchFromBody(body, voiceCatalog);
      if (!voicePatch.ok) {
        return NextResponse.json({ error: voicePatch.error }, { status: 400 });
      }
      Object.assign(advancedPolicyUpdate, voicePatch.patch || {});
    }

    // Tier 3: Extended Address Profile Fields
    const extendedAddressUpdate: Record<string, any> = {
      ...((trading_address_street !== undefined || tradingAddressStreet !== undefined) && { trading_address_street: trading_address_street ?? tradingAddressStreet }),
      ...((trading_address_city !== undefined || tradingAddressCity !== undefined) && { trading_address_city: trading_address_city ?? tradingAddressCity }),
      ...((trading_address_postcode !== undefined || tradingAddressPostcode !== undefined) && { trading_address_postcode: trading_address_postcode ?? tradingAddressPostcode }),
      ...((trading_address_phone !== undefined || tradingAddressPhone !== undefined) && { trading_address_phone: trading_address_phone ?? tradingAddressPhone }),
      
      ...((company_registration_number !== undefined || companyRegistrationNumber !== undefined) && { company_registration_number: company_registration_number ?? companyRegistrationNumber }),
      
      ...((registered_address_street !== undefined || registeredAddressStreet !== undefined) && { registered_address_street: registered_address_street ?? registeredAddressStreet }),
      ...((registered_address_city !== undefined || registeredAddressCity !== undefined) && { registered_address_city: registered_address_city ?? registeredAddressCity }),
      ...((registered_address_postcode !== undefined || registeredAddressPostcode !== undefined) && { registered_address_postcode: registered_address_postcode ?? registeredAddressPostcode }),
      
      ...((is_registered_company !== undefined || isRegisteredCompany !== undefined) && { is_registered_company: is_registered_company ?? isRegisteredCompany }),
      ...((registered_address_same_as_trading !== undefined || registeredAddressSameAsTrading !== undefined) && { registered_address_same_as_trading: registered_address_same_as_trading ?? registeredAddressSameAsTrading }),
      ...(persistRwgFields && (rwg_address_same_as_trading !== undefined || rwgAddressSameAsTrading !== undefined) && { rwg_address_same_as_trading: rwg_address_same_as_trading ?? rwgAddressSameAsTrading }),
    };

    // Check if tenant row exists in database
    const { data: existingTenant } = await supabase
      .from('tenants')
      .select('id, company_name')
      .eq('id', tenantId)
      .maybeSingle();

    if (existingTenant) {
      // Row EXISTS -> Execute UPDATE (does NOT trigger company_name NOT NULL requirement)
      let { data, error } = await supabase
        .from('tenants')
        .update({
          ...baselineUpdate,
          ...advancedPolicyUpdate,
          ...extendedAddressUpdate
        })
        .eq('id', tenantId)
        .select()
        .maybeSingle();

      if (error) {
        console.warn('[Tenant Settings] Update Attempt 1 failed, retrying Attempt 2:', error.message);
        const res2 = await supabase
          .from('tenants')
          .update({
            ...baselineUpdate,
            ...advancedPolicyUpdate
          })
          .eq('id', tenantId)
          .select()
          .maybeSingle();

        if (!res2.error) {
          data = res2.data;
          error = null;
        } else {
          error = res2.error;
        }
      }

      if (error) {
        console.warn('[Tenant Settings] Update Attempt 2 failed, retrying Attempt 3 (Guaranteed Baseline ONLY):', error.message);
        const res3 = await supabase
          .from('tenants')
          .update(baselineUpdate)
          .eq('id', tenantId)
          .select()
          .maybeSingle();

        if (!res3.error) {
          data = res3.data;
          error = null;
        } else {
          error = res3.error;
        }
      }

      if (!error) {
        const categoryFailure = await persistBusinessCategory();
        if (categoryFailure) return categoryFailure;
        return NextResponse.json({ success: true, tenant: data });
      }
    }

    // Row does NOT exist -> Execute UPSERT with company_name fallback
    const company_name = body.company_name || body.companyName || 'StyleFlo Business';
    const fullUpsert = {
      id: tenantId,
      tenant_id: tenantId,
      company_name,
      ...baselineUpdate,
      ...advancedPolicyUpdate,
      ...extendedAddressUpdate
    };

    let { data, error } = await supabase
      .from('tenants')
      .upsert(fullUpsert, { onConflict: 'id' })
      .select()
      .maybeSingle();

    if (error) {
      console.warn('[Tenant Settings] Upsert Attempt 1 failed, retrying Attempt 2:', error.message);
      const res2 = await supabase
        .from('tenants')
        .upsert({
          id: tenantId,
          tenant_id: tenantId,
          company_name,
          ...baselineUpdate,
          ...advancedPolicyUpdate
        }, { onConflict: 'id' })
        .select()
        .maybeSingle();

      if (!res2.error) {
        data = res2.data;
        error = null;
      } else {
        error = res2.error;
      }
    }

    if (error) {
      console.warn('[Tenant Settings] Upsert Attempt 2 failed, retrying Attempt 3 (Guaranteed Baseline ONLY):', error.message);
      const res3 = await supabase
        .from('tenants')
        .upsert({
          id: tenantId,
          tenant_id: tenantId,
          company_name,
          ...baselineUpdate
        }, { onConflict: 'id' })
        .select()
        .maybeSingle();

      if (!res3.error) {
        data = res3.data;
        error = null;
      } else {
        error = res3.error;
      }
    }

    if (error) {
      console.error('[Tenant Settings] Error saving settings across all attempts:', error);
      return NextResponse.json({ error: error.message || 'Failed to save settings' }, { status: 500 });
    }

    const categoryFailure = await persistBusinessCategory();
    if (categoryFailure) return categoryFailure;
    return NextResponse.json({ success: true, tenant: data });
  } catch (error: any) {
    console.error('[Tenant Settings] Unexpected error:', error);
    return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
  }
}
