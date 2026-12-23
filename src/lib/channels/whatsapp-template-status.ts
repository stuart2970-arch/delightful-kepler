/**
 * WA-8: keep stored WhatsApp template statuses in sync with Meta
 * message_template_status_update webhooks.
 *
 * Updates apply only to the whatsapp_accounts row whose waba_id matches the
 * webhook entry. An unknown WABA is ignored. Status is never written across
 * tenants.
 */

export const MESSAGE_TEMPLATE_STATUS_UPDATE_FIELD = 'message_template_status_update';

const TEMPLATE_NAME_PATTERN = /^[a-z0-9_]{1,512}$/;
/** Meta template language codes such as en, en_GB, fr, pt_BR. */
const META_TEMPLATE_LANGUAGE_PATTERN = /^[a-z]{2,3}(?:_[A-Za-z]{2})?$/;
const STORED_STATUS_KEY_PATTERN = /^[a-z0-9_]{1,512}(?::[a-z]{2,3}(?:_[A-Za-z]{2})?)?$/;

export function isDashboardTemplateLanguage(language: string | null | undefined): boolean {
  return !language || language === 'en' || language === 'en_GB';
}

export function isValidMetaTemplateLanguage(language: string): boolean {
  return META_TEMPLATE_LANGUAGE_PATTERN.test(language);
}

/**
 * Dashboard cards are keyed by starter template name for en / en_GB.
 * Other valid Meta languages are stored beside that key so they are kept
 * without overwriting the en_GB status shown in the dashboard.
 */
export function templateStatusStorageKey(
  templateName: string,
  language: string | null | undefined,
): string | null {
  if (!TEMPLATE_NAME_PATTERN.test(templateName)) return null;
  if (isDashboardTemplateLanguage(language)) return templateName;
  if (!language || !isValidMetaTemplateLanguage(language)) return null;
  return `${templateName}:${language}`;
}

export interface TemplateStatusUpdate {
  wabaId: string;
  templateName: string;
  language: string | null;
  status: string;
  reason: string | null;
}

export function normaliseTemplateStatus(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const status = value.trim().toUpperCase();
  return status.length > 0 ? status : null;
}

export function parseStoredTemplateStatuses(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const statuses: Record<string, string> = {};
  for (const [name, status] of Object.entries(value as Record<string, unknown>)) {
    const normalised = normaliseTemplateStatus(status);
    if (!STORED_STATUS_KEY_PATTERN.test(name) || !normalised) continue;
    statuses[name] = normalised;
  }
  return statuses;
}

export function mergeTemplateStatuses(
  stored: Record<string, string> | null | undefined,
  incoming: Record<string, string> | null | undefined,
): Record<string, string> {
  return {
    ...parseStoredTemplateStatuses(stored ?? {}),
    ...parseStoredTemplateStatuses(incoming ?? {}),
  };
}

/**
 * Reads one Meta template-status change. Returns null when the payload is not
 * a usable status update for the WABA on the webhook entry.
 */
export function parseTemplateStatusUpdate(
  wabaId: unknown,
  value: unknown,
): TemplateStatusUpdate | null {
  const resolvedWabaId = typeof wabaId === 'number' ? String(wabaId) : wabaId;
  if (typeof resolvedWabaId !== 'string' || !resolvedWabaId.trim()) return null;
  if (!value || typeof value !== 'object') return null;

  const payload = value as Record<string, unknown>;
  const templateName = typeof payload.message_template_name === 'string'
    ? payload.message_template_name.trim()
    : '';
  if (!TEMPLATE_NAME_PATTERN.test(templateName)) return null;

  const status = normaliseTemplateStatus(payload.event);
  if (!status) return null;

  const language = typeof payload.message_template_language === 'string'
    ? payload.message_template_language.trim()
    : null;
  if (language && !isValidMetaTemplateLanguage(language)) return null;

  const reason = typeof payload.reason === 'string' && payload.reason.trim() && payload.reason.trim() !== 'NONE'
    ? payload.reason.trim()
    : null;

  return {
    wabaId: resolvedWabaId.trim(),
    templateName,
    language: language || null,
    status,
    reason,
  };
}

type WhatsAppAccountRow = {
  id: string;
  tenant_id: string;
  waba_id: string;
  starter_template_statuses: unknown;
};

/**
 * Applies a parsed template status to every WhatsApp account that owns the WABA.
 * Accounts belonging to other WABAs are left unchanged.
 */
export async function applyTemplateStatusUpdate(
  supabaseAdmin: any,
  update: TemplateStatusUpdate,
): Promise<{ updatedTenantIds: string[] }> {
  const storageKey = templateStatusStorageKey(update.templateName, update.language);
  if (!storageKey) {
    return { updatedTenantIds: [] };
  }

  const { data: accounts, error } = await supabaseAdmin
    .from('whatsapp_accounts')
    .select('id, tenant_id, waba_id, starter_template_statuses')
    .eq('waba_id', update.wabaId);

  if (error) {
    console.warn('[WhatsApp Template Status] Account lookup failed:', error.message);
    return { updatedTenantIds: [] };
  }

  const matching = ((accounts ?? []) as WhatsAppAccountRow[]).filter(
    (account) => account.waba_id === update.wabaId,
  );
  const updatedTenantIds: string[] = [];

  for (const account of matching) {
    const nextStatuses = mergeTemplateStatuses(
      parseStoredTemplateStatuses(account.starter_template_statuses),
      { [storageKey]: update.status },
    );

    const { error: updateError } = await supabaseAdmin
      .from('whatsapp_accounts')
      .update({
        starter_template_statuses: nextStatuses,
        updated_at: new Date().toISOString(),
      })
      .eq('id', account.id)
      .eq('tenant_id', account.tenant_id);

    if (updateError) {
      console.warn('[WhatsApp Template Status] Persist failed:', updateError.message);
      continue;
    }

    updatedTenantIds.push(account.tenant_id);
  }

  return { updatedTenantIds };
}

export async function persistTemplateStatusesForAccount(
  supabaseAdmin: any,
  account: { id: string; tenant_id: string },
  statuses: Record<string, string>,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from('whatsapp_accounts')
    .update({
      starter_template_statuses: parseStoredTemplateStatuses(statuses),
      updated_at: new Date().toISOString(),
    })
    .eq('id', account.id)
    .eq('tenant_id', account.tenant_id);

  if (error) {
    console.warn('[WhatsApp Template Status] Refresh persist failed:', error.message);
  }
}
