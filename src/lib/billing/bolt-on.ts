export type BoltOnMetadata = Record<string, string | boolean | undefined>;

export type BoltOnCheckoutMetaInput = {
  tenantId: string;
  addonCatalogId: string;
  category: string;
  isSliding: boolean;
  pricePence: number;
  voiceMinutes: number;
  sms: number;
  isOneOff: boolean;
  autoTopup?: boolean;
  autoTopupThreshold?: number;
  autoTopupMonthlyCapPence?: number;
};

export function isBoltOnMetadata(metadata: BoltOnMetadata | null | undefined): boolean {
  if (!metadata) return false;
  if (metadata.is_addon === 'true' || metadata.is_addon === true) return true;
  if (!metadata.addon_catalog_id) return false;
  if (metadata.plan_tier || metadata.selected_addons) return false;
  return true;
}

export function buildBoltOnCheckoutMetadata(input: BoltOnCheckoutMetaInput): Record<string, string> {
  const metadata: Record<string, string> = {
    tenant_id: input.tenantId,
    addon_catalog_id: input.addonCatalogId,
    category: input.category,
    is_addon: 'true',
    is_sliding: input.isSliding ? 'true' : 'false',
    price_pence: String(input.pricePence),
    custom_price_pence: String(input.pricePence),
    voice_minutes: String(input.voiceMinutes),
    custom_voice_minutes: String(input.voiceMinutes),
    sms: String(input.sms),
    custom_sms: String(input.sms),
    is_one_off: input.isOneOff ? 'true' : 'false',
  };

  if (input.autoTopup !== undefined) {
    metadata.auto_topup = String(Boolean(input.autoTopup));
    metadata.auto_topup_threshold = String(input.autoTopupThreshold || 10);
    if (input.autoTopupMonthlyCapPence && input.autoTopupMonthlyCapPence > 0) {
      metadata.auto_topup_monthly_cap_pence = String(input.autoTopupMonthlyCapPence);
    }
  }

  return metadata;
}

/**
 * Voice checkout may save a voice auto top-up preference.
 * SMS checkout saves the SMS preference and must not write the voice columns.
 */
export function autoTopupTenantPatch(input: {
  category: string;
  autoTopup: boolean;
  threshold: number;
  voiceMinutes: number;
  sms: number;
  pricePence: number;
  monthlyCapPence: number | null;
}): Record<string, number | boolean> | null {
  if (!input.autoTopup) return null;
  if (input.category === 'voice_pack') {
    const cap = input.monthlyCapPence && input.monthlyCapPence > 0 ? input.monthlyCapPence : input.pricePence;
    return {
      voice_auto_topup: true,
      voice_auto_topup_threshold: input.threshold,
      voice_auto_topup_amount: input.voiceMinutes,
      voice_auto_topup_monthly_cap_pence: cap,
    };
  }
  if (input.category === 'sms_pack') {
    const cap = input.monthlyCapPence && input.monthlyCapPence > 0 ? input.monthlyCapPence : input.pricePence;
    return {
      sms_auto_topup: true,
      sms_auto_topup_threshold: input.threshold,
      sms_auto_topup_pack_sms: input.sms,
      sms_auto_topup_monthly_cap_pence: cap,
    };
  }
  return null;
}

export function mapAddonCategoryToFeatureId(category: string): string {
  switch (category) {
    case 'landline':
      return 'telephone_number';
    case 'mobile':
      return 'mobile_number';
    case 'whatsapp':
      return 'whatsapp_omni';
    case 'voice_pack':
      return 'voice_minutes';
    case 'sms_pack':
      return 'sms_messages';
    case 'data_pack':
      return 'data_chunks_addon';
    case 'google_calendar':
      return 'google_calendar';
    case 'microsoft_calendar':
      return 'microsoft_calendar';
    case 'remove_branding':
      return 'remove_branding';
    default:
      return category;
  }
}

const PENDING_ACTIVATION = 'Payment received. Your bolt-on will switch on in a moment.';

export function resolveCalendarAddonFlags(input: {
  initialHasGoogleCalendarAddon?: boolean;
  initialHasMicrosoftCalendarAddon?: boolean;
  channelFlags?: {
    has_google_calendar?: boolean;
    has_microsoft_calendar?: boolean;
  } | null;
  addons?: Array<{ category?: string; addon_catalog_id?: string; is_active?: boolean }> | null;
}): { hasGoogleCalendarAddon: boolean; hasMicrosoftCalendarAddon: boolean } {
  const addons = (input.addons || []).filter((row) => row?.is_active !== false);
  const hasGoogleFromAddons = addons.some(
    (addon) => addon.category === 'google_calendar' || addon.addon_catalog_id === 'google_calendar_addon',
  );
  const hasMicrosoftFromAddons = addons.some(
    (addon) => addon.category === 'microsoft_calendar' || addon.addon_catalog_id === 'microsoft_calendar_addon',
  );

  return {
    hasGoogleCalendarAddon: Boolean(
      input.initialHasGoogleCalendarAddon || input.channelFlags?.has_google_calendar || hasGoogleFromAddons,
    ),
    hasMicrosoftCalendarAddon: Boolean(
      input.initialHasMicrosoftCalendarAddon || input.channelFlags?.has_microsoft_calendar || hasMicrosoftFromAddons,
    ),
  };
}

export type KnowledgeItemsLimitInput = {
  entitlements?: Array<{ feature_id: string; limit_value: number | null }> | null;
  /** When set, replaces the tier entitlement as the knowledge base (grandfathering overrides). */
  overrideLimit?: number | null;
  hasKnowledgeOverride?: boolean;
  addons?: Array<{
    category?: string;
    addon_catalog_id?: string;
    included_data_chunks?: number | null;
    quantity?: number | null;
    is_active?: boolean;
  }> | null;
  baseFallback?: number;
};

export function knowledgeDataPackBonus(
  addons: KnowledgeItemsLimitInput['addons'],
): number {
  return (addons || [])
    .filter((addon) => addon.is_active !== false)
    .filter((addon) => addon.category === 'data_pack' || addon.addon_catalog_id === 'data_pack_500')
    .reduce(
      (sum, addon) =>
        sum + Number(addon.included_data_chunks || 0) * Math.max(1, Number(addon.quantity ?? 1)),
      0,
    );
}

/** Shared knowledge limit: (override or tier) + active Extra Knowledge packs. Null tier/override means unlimited. */
export function computeKnowledgeItemsLimit(input: KnowledgeItemsLimitInput): number | null {
  const entitlement = (input.entitlements || []).find(
    (row) => row.feature_id === 'knowledge_data_chunks' || row.feature_id === 'data_chunks_addon',
  );
  const tierLimit = entitlement?.limit_value;
  let base: number | null;
  if (input.hasKnowledgeOverride) {
    base = input.overrideLimit ?? null;
  } else if (tierLimit === null) {
    base = null;
  } else if (tierLimit === undefined) {
    base = input.baseFallback ?? 500;
  } else {
    base = Number(tierLimit);
  }
  const bonus = knowledgeDataPackBonus(input.addons);
  if (base === null) return null;
  return base + bonus;
}

export function knowledgeItemsTotal(input: KnowledgeItemsLimitInput): number {
  return computeKnowledgeItemsLimit(input) ?? 0;
}

export function resolveCheckoutSuccessBanner(input: {
  addonId?: string | null;
  tab?: string | null;
}): string {
  const addon = input.addonId || '';
  const tab = input.tab || '';

  if (addon === 'microsoft_calendar_addon') {
    return `${PENDING_ACTIVATION} Microsoft Calendar integration will be available shortly.`;
  }
  if (addon === 'google_calendar_addon' || tab === 'scheduling') {
    return `${PENDING_ACTIVATION} Google Calendar integration will be available shortly.`;
  }
  if (addon === 'data_pack_500' || tab === 'knowledge' || tab === 'crawler') {
    return `${PENDING_ACTIVATION} Extra knowledge items will be added to your workspace.`;
  }
  if (
    addon === 'landline_addon' ||
    addon === 'mobile_addon' ||
    addon === 'sms_pack_100' ||
    addon === 'voice_pack_20' ||
    tab === 'telephony'
  ) {
    return `${PENDING_ACTIVATION} Your telephone channel will be ready shortly. Search and select your preferred number below.`;
  }
  return PENDING_ACTIVATION;
}
