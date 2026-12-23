import crypto from 'crypto';
import {
  STARTER_TEMPLATES_EN_GB,
  RESUBMIT_STARTER_TEMPLATE_NAMES,
  buildMissedCallFollowupSendComponents,
  publicWhatsAppAccount,
} from './whatsapp-starter-templates';

export {
  STARTER_TEMPLATES_EN_GB,
  RESUBMIT_STARTER_TEMPLATE_NAMES,
  buildMissedCallFollowupSendComponents,
  publicWhatsAppAccount,
};

export const META_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v21.0';
export const META_GRAPH_BASE_URL = process.env.META_GRAPH_BASE_URL || `https://graph.facebook.com/${META_GRAPH_VERSION}`;

export const PLAYWRIGHT_META_MOCK_LOG =
  process.env.META_GRAPH_MOCK_LOG || '/tmp/styleflo-meta-mock.jsonl';

function isPlaywrightMetaMock(): boolean {
  return process.env.PLAYWRIGHT_TEST === 'true';
}

async function recordPlaywrightMetaCall(entry: Record<string, unknown>): Promise<void> {
  if (!isPlaywrightMetaMock()) return;
  try {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(PLAYWRIGHT_META_MOCK_LOG, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`);
  } catch (err) {
    console.warn('[Meta] Playwright mock log failed:', err);
  }
}

function playwrightMockMessageId(): string {
  return `wamid.playwright.${Date.now()}.${Math.random().toString(16).slice(2, 10)}`;
}

export interface SendWhatsAppMessageParams {
  phoneNumberId: string;
  to: string;
  text: string;
  accessToken: string;
}

export interface SendMessengerParams {
  recipientId: string;
  text: string;
  accessToken: string;
  pageId?: string;
}

export interface SendInstagramParams {
  recipientId: string;
  text: string;
  accessToken: string;
  igAccountId?: string;
}

/**
 * Trimmed Meta app secret. An explicit argument wins over META_APP_SECRET, including when it is blank.
 * Returns an empty string when the value is missing or whitespace-only.
 */
export function readMetaAppSecret(explicit?: string): string {
  const raw = explicit !== undefined ? explicit : process.env.META_APP_SECRET;
  return (raw ?? '').trim();
}

/**
 * Validates the X-Hub-Signature-256 header sent by Meta webhooks.
 */
export function validateMetaSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret?: string
): boolean {
  const secret = readMetaAppSecret(appSecret);
  if (!secret) {
    console.error(
      '[Meta Webhook] META_APP_SECRET is missing or whitespace-only; rejecting webhook'
    );
    return false;
  }
  if (!signatureHeader) {
    return false;
  }

  const parts = signatureHeader.split('=');
  if (parts.length !== 2 || parts[0] !== 'sha256') {
    return false;
  }

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(rawBody, 'utf8')
    .digest('hex');

  const signature = parts[1];
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  } catch {
    return false;
  }
}

/**
 * Sends a WhatsApp message via the Meta WhatsApp Cloud API.
 */
export async function sendWhatsAppMessage({
  phoneNumberId,
  to,
  text,
  accessToken,
}: SendWhatsAppMessageParams): Promise<{ success: boolean; data?: any; error?: string }> {
  // Strip any leading '+' or spaces from the phone number
  const cleanTo = to.replace(/[^\d]/g, '');

  if (!phoneNumberId || !cleanTo || !accessToken) {
    return {
      success: false,
      error: 'Missing required parameters (phoneNumberId, to, or accessToken)',
    };
  }

  if (isPlaywrightMetaMock()) {
    const id = playwrightMockMessageId();
    await recordPlaywrightMetaCall({
      kind: 'text',
      phoneNumberId,
      to: cleanTo,
      text,
    });
    return { success: true, data: { messages: [{ id }] } };
  }

  const url = `${META_GRAPH_BASE_URL}/${phoneNumberId}/messages`;

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanTo,
    type: 'text',
    text: {
      preview_url: false,
      body: text,
    },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();

    if (!res.ok) {
      console.error('[Meta WhatsApp] Outbound message failed:', data);
      return { success: false, error: data?.error?.message || 'Meta API error', data };
    }

    return { success: true, data };
  } catch (err: any) {
    console.error('[Meta WhatsApp] Network error sending WhatsApp message:', err);
    return { success: false, error: err.message || 'Network error' };
  }
}

/**
 * Marks an incoming WhatsApp message as read to show blue double ticks.
 */
export async function markWhatsAppMessageAsRead(
  phoneNumberId: string,
  messageId: string,
  accessToken: string
): Promise<void> {
  if (!phoneNumberId || !messageId || !accessToken) return;
  if (process.env.PLAYWRIGHT_TEST === 'true') return;

  if (isPlaywrightMetaMock()) {
    await recordPlaywrightMetaCall({
      kind: 'read',
      phoneNumberId,
      messageId,
    });
    return;
  }

  try {
    await fetch(`${META_GRAPH_BASE_URL}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
      }),
    });
  } catch (err) {
    // Non-critical, ignore
  }
}

/**
 * Sends a message via Facebook Messenger Send API.
 */
export async function sendMessengerMessage({
  recipientId,
  text,
  accessToken,
  pageId,
}: SendMessengerParams): Promise<{ success: boolean; data?: any; error?: string }> {
  if (!recipientId || !accessToken) {
    return { success: false, error: 'Missing recipientId or accessToken' };
  }

  const endpoint = pageId ? `${META_GRAPH_BASE_URL}/${pageId}/messages` : `${META_GRAPH_BASE_URL}/me/messages`;

  const payload = {
    recipient: { id: recipientId },
    messaging_type: 'RESPONSE',
    message: { text },
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('[Meta Messenger] Outbound message failed:', data);
      return { success: false, error: data?.error?.message || 'Meta API error', data };
    }

    return { success: true, data };
  } catch (err: any) {
    console.error('[Meta Messenger] Network error sending Messenger message:', err);
    return { success: false, error: err.message || 'Network error' };
  }
}

/**
 * Sends a message via Instagram Messaging API.
 */
export async function sendInstagramMessage({
  recipientId,
  text,
  accessToken,
}: SendInstagramParams): Promise<{ success: boolean; data?: any; error?: string }> {
  if (!recipientId || !accessToken) {
    return { success: false, error: 'Missing recipientId or accessToken' };
  }

  const endpoint = `${META_GRAPH_BASE_URL}/me/messages`;

  const payload = {
    recipient: { id: recipientId },
    message: { text },
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('[Meta Instagram] Outbound message failed:', data);
      return { success: false, error: data?.error?.message || 'Meta API error', data };
    }

    return { success: true, data };
  } catch (err: any) {
    console.error('[Meta Instagram] Network error sending Instagram message:', err);
    return { success: false, error: err.message || 'Network error' };
  }
}

/**
 * -------------------------------------------------------------
 * WHATSAPP EMBEDDED SIGNUP (v4) & ONBOARDING HELPERS
 * -------------------------------------------------------------
 */

export interface ExchangeCodeParams {
  code: string;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Exchanges the short-lived authorization code from Embedded Signup for a permanent system user access token.
 */
export async function exchangeCodeForToken({
  code,
  clientId,
  clientSecret,
}: ExchangeCodeParams): Promise<{ success: boolean; accessToken?: string; tokenType?: string; error?: string }> {
  const appId = clientId || process.env.META_APP_ID || process.env.NEXT_PUBLIC_META_APP_ID;
  const appSecret = readMetaAppSecret(clientSecret);

  if (!appSecret) {
    console.error(
      '[Meta Onboard] META_APP_SECRET is missing or whitespace-only; refusing token exchange'
    );
    return { success: false, error: 'META_APP_SECRET is missing or whitespace-only' };
  }

  if (!appId || !code) {
    return { success: false, error: 'Missing appId, appSecret, or authorization code' };
  }

  const url = `${META_GRAPH_BASE_URL}/oauth/access_token?client_id=${encodeURIComponent(
    appId
  )}&client_secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}`;

  try {
    const res = await fetch(url, { method: 'GET' });
    const data = await res.json();

    if (!res.ok || !data.access_token) {
      console.error('[Meta Onboard] Code exchange failed:', data);
      return { success: false, error: data?.error?.message || 'Token exchange failed' };
    }

    return {
      success: true,
      accessToken: data.access_token,
      tokenType: data.token_type || 'bearer',
    };
  } catch (err: any) {
    console.error('[Meta Onboard] Network error during token exchange:', err);
    return { success: false, error: err.message || 'Network error' };
  }
}

/**
 * Validates that the access token has permission to access the WABA and verifies the phone number belongs to it.
 */
export async function validateWabaAndPhone({
  wabaId,
  phoneNumberId,
  accessToken,
}: {
  wabaId: string;
  phoneNumberId: string;
  accessToken: string;
}): Promise<{
  isValid: boolean;
  displayPhone?: string;
  displayName?: string;
  qualityRating?: string;
  error?: string;
}> {
  if (!wabaId || !phoneNumberId || !accessToken) {
    return { isValid: false, error: 'Missing wabaId, phoneNumberId, or accessToken' };
  }

  try {
    // 1. Fetch WABA phone numbers
    const phoneRes = await fetch(`${META_GRAPH_BASE_URL}/${wabaId}/phone_numbers`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const phoneData = await phoneRes.json();

    if (!phoneRes.ok) {
      return { isValid: false, error: phoneData?.error?.message || 'Failed to fetch WABA phone numbers' };
    }

    const matched = (phoneData.data || []).find((p: any) => p.id === phoneNumberId);
    if (!matched) {
      return {
        isValid: false,
        error: `Phone number ID ${phoneNumberId} does not belong to WABA ${wabaId}`,
      };
    }

    return {
      isValid: true,
      displayPhone: matched.display_phone_number,
      displayName: matched.verified_name || matched.display_phone_number,
      qualityRating: matched.quality_rating || 'UNKNOWN',
    };
  } catch (err: any) {
    return { isValid: false, error: err.message || 'Network error validating WABA and phone' };
  }
}

/**
 * Checks whether the salon has attached a valid payment method in WhatsApp Manager.
 * Salons pay Meta directly, so card_missing alerts the salon owner via the dashboard.
 */
export async function checkWabaPaymentMethod({
  wabaId,
  accessToken,
}: {
  wabaId: string;
  accessToken: string;
}): Promise<{ cardMissing: boolean; paymentStatus: string }> {
  try {
    const res = await fetch(
      `${META_GRAPH_BASE_URL}/${wabaId}?fields=id,name,currency,timezone_id,payment_method_status,primary_funding_id`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const data = await res.json();

    if (!res.ok) {
      return { cardMissing: true, paymentStatus: 'unknown' };
    }

    const hasFunding = Boolean(data.primary_funding_id);
    const status = data.payment_method_status || (hasFunding ? 'VALID' : 'NO_PAYMENT_METHOD');
    const isMissing = !hasFunding && status !== 'VALID';

    return {
      cardMissing: isMissing,
      paymentStatus: status,
    };
  } catch {
    return { cardMissing: true, paymentStatus: 'unknown' };
  }
}

/**
 * Subscribes the StyleFlo application to the client's WABA for webhook events.
 */
export async function subscribeAppToWaba({
  wabaId,
  accessToken,
}: {
  wabaId: string;
  accessToken: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(`${META_GRAPH_BASE_URL}/${wabaId}/subscribed_apps`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = await res.json();

    if (!res.ok || data.success !== true) {
      return { success: false, error: data?.error?.message || 'Failed to subscribe app to WABA' };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error subscribing app to WABA' };
  }
}

/**
 * Registers the WhatsApp phone number with Meta using a 6-digit PIN.
 */
export async function registerPhoneNumber({
  phoneNumberId,
  pin,
  accessToken,
}: {
  phoneNumberId: string;
  pin: string;
  accessToken: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(`${META_GRAPH_BASE_URL}/${phoneNumberId}/register`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        pin,
      }),
    });
    const data = await res.json();

    if (!res.ok || data.success !== true) {
      return { success: false, error: data?.error?.message || 'Failed to register phone number' };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error registering phone number' };
  }
}

/**
 * Submits the three en_GB starter templates to Meta for approval under the tenant's WABA.
 */
export async function submitStarterTemplates({
  wabaId,
  accessToken,
}: {
  wabaId: string;
  accessToken: string;
}): Promise<Array<{ name: string; success: boolean; error?: string }>> {
  const results = [];

  for (const tpl of STARTER_TEMPLATES_EN_GB) {
    try {
      const res = await fetch(`${META_GRAPH_BASE_URL}/${wabaId}/message_templates`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(tpl),
      });
      const data = await res.json();

      if (res.ok && data.id) {
        results.push({ name: tpl.name, success: true });
      } else {
        // May already exist or be in review
        const isDuplicate = data?.error?.error_user_title?.includes('duplicate') || data?.error?.message?.includes('already exists');
        results.push({
          name: tpl.name,
          success: isDuplicate ? true : false,
          error: isDuplicate ? undefined : data?.error?.message,
        });
      }
    } catch (err: any) {
      results.push({ name: tpl.name, success: false, error: err.message });
    }
  }

  return results;
}

export type StarterTemplateSyncAction =
  | 'created'
  | 'edited'
  | 'skipped_pending'
  | 'skipped_existing'
  | 'skipped_unsupported_status'
  | 'dry_run_create'
  | 'dry_run_edit'
  | 'error';

export interface StarterTemplateSyncResult {
  name: string;
  action: StarterTemplateSyncAction;
  id?: string;
  status?: string;
  error?: string;
}

type GraphFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface ListedMessageTemplate {
  id?: string;
  name?: string;
  language?: string;
  status?: string;
}

function assertMetaFetchAllowed(fetchImpl: GraphFetch | undefined) {
  if (!fetchImpl && process.env.PLAYWRIGHT_TEST === 'true') {
    throw new Error('Refusing to call Meta from tests');
  }
}

interface GraphJson {
  id?: string;
  status?: string;
  success?: boolean;
  data?: Array<{ id?: string; name?: string; language?: string; status?: string }>;
  error?: { message?: string };
}

async function readGraphJson(res: Response): Promise<GraphJson> {
  try {
    const parsed: unknown = await res.json();
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as GraphJson;
  } catch {
    return {};
  }
}

/**
 * Lists one starter template language on the WABA.
 * A missing en_GB row is not an error: the caller may create it.
 */
async function findStarterTemplate({
  graphBaseUrl,
  wabaId,
  accessToken,
  name,
  language,
  fetchImpl,
}: {
  graphBaseUrl: string;
  wabaId: string;
  accessToken: string;
  name: string;
  language: string;
  fetchImpl: GraphFetch;
}): Promise<ListedMessageTemplate | null> {
  const url = new URL(`${graphBaseUrl}/${wabaId}/message_templates`);
  url.searchParams.set('name', name);
  url.searchParams.set('fields', 'id,name,language,status');
  url.searchParams.set('limit', '20');

  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await readGraphJson(res);
  if (!res.ok) {
    throw new Error(data?.error?.message || `Failed to list template ${name}`);
  }

  const rows: ListedMessageTemplate[] = Array.isArray(data?.data) ? data.data : [];
  return rows.find((row) => row.language === language && row.id) ?? null;
}

/**
 * Creates missing starter templates and edits rejected ones in place.
 *
 * Meta does not accept a second create for the same name and language
 * (error 100, subcode 2388024, "Content in This Language Already Exists"),
 * including when the existing row is REJECTED. The supported resubmit is
 * POST /{template-id} with the replacement components. REJECTED templates
 * can be edited without the 24-hour / 10-per-30-days cap that applies to
 * APPROVED templates. PENDING templates cannot be edited. Deleting a
 * template blocks that name for about 30 days, so this function never deletes.
 *
 * APPROVED and PAUSED rows are left alone so a working template is not sent
 * back to review. Pass dryRun to list the action without POSTing.
 */
export async function syncStarterTemplates({
  wabaId,
  accessToken,
  names,
  dryRun = false,
  fetchImpl,
  graphBaseUrl = META_GRAPH_BASE_URL,
}: {
  wabaId: string;
  accessToken: string;
  names?: readonly string[];
  dryRun?: boolean;
  fetchImpl?: GraphFetch;
  graphBaseUrl?: string;
}): Promise<StarterTemplateSyncResult[]> {
  assertMetaFetchAllowed(fetchImpl);
  const doFetch = fetchImpl ?? fetch;
  const selected = STARTER_TEMPLATES_EN_GB.filter((tpl) => !names || names.includes(tpl.name));
  const results: StarterTemplateSyncResult[] = [];

  for (const tpl of selected) {
    try {
      const existing = await findStarterTemplate({
        graphBaseUrl,
        wabaId,
        accessToken,
        name: tpl.name,
        language: tpl.language,
        fetchImpl: doFetch,
      });

      if (!existing) {
        if (dryRun) {
          results.push({ name: tpl.name, action: 'dry_run_create' });
          continue;
        }
        const res = await doFetch(`${graphBaseUrl}/${wabaId}/message_templates`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(tpl),
        });
        const data = await readGraphJson(res);
        if (!res.ok || !data?.id) {
          results.push({
            name: tpl.name,
            action: 'error',
            error: data?.error?.message || 'Failed to create template',
          });
          continue;
        }
        results.push({ name: tpl.name, action: 'created', id: String(data.id), status: data.status });
        continue;
      }

      const status = String(existing.status || '').toUpperCase();
      const id = String(existing.id);
      if (status === 'PENDING' || status === 'IN_APPEAL') {
        results.push({ name: tpl.name, action: 'skipped_pending', id, status });
        continue;
      }
      if (status === 'APPROVED' || status === 'PAUSED') {
        results.push({ name: tpl.name, action: 'skipped_existing', id, status });
        continue;
      }
      if (status !== 'REJECTED') {
        results.push({ name: tpl.name, action: 'skipped_unsupported_status', id, status });
        continue;
      }
      if (dryRun) {
        results.push({ name: tpl.name, action: 'dry_run_edit', id, status });
        continue;
      }

      const res = await doFetch(`${graphBaseUrl}/${id}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          category: tpl.category,
          components: tpl.components,
        }),
      });
      const data = await readGraphJson(res);
      if (!res.ok || data?.success !== true) {
        results.push({
          name: tpl.name,
          action: 'error',
          id,
          status,
          error: data?.error?.message || 'Failed to edit rejected template',
        });
        continue;
      }
      results.push({ name: tpl.name, action: 'edited', id, status });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Template sync failed';
      results.push({
        name: tpl.name,
        action: 'error',
        error: message,
      });
    }
  }

  return results;
}

/**
 * Reads en_GB starter-template statuses for the dashboard.
 * Returns null when Meta cannot be read, so the UI shows no status badge.
 * Never calls Graph while PLAYWRIGHT_TEST is set unless a fetch double is passed.
 */
export async function listStarterTemplateStatuses({
  wabaId,
  accessToken,
  fetchImpl,
  graphBaseUrl = META_GRAPH_BASE_URL,
}: {
  wabaId: string;
  accessToken: string;
  fetchImpl?: GraphFetch;
  graphBaseUrl?: string;
}): Promise<Record<string, string> | null> {
  if (!fetchImpl && process.env.PLAYWRIGHT_TEST === 'true') {
    return null;
  }
  const doFetch = fetchImpl ?? fetch;
  try {
    const url = new URL(`${graphBaseUrl}/${wabaId}/message_templates`);
    url.searchParams.set('fields', 'name,language,status');
    url.searchParams.set('limit', '100');
    const res = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = await readGraphJson(res);
    const names = new Set(STARTER_TEMPLATES_EN_GB.map((tpl) => tpl.name));
    const statuses: Record<string, string> = {};
    for (const row of Array.isArray(data?.data) ? data.data : []) {
      const templateName = row?.name;
      if (row?.language !== 'en_GB' || !templateName || !names.has(templateName) || !row?.status) continue;
      statuses[templateName] = String(row.status);
    }
    return statuses;
  } catch {
    return null;
  }
}

export interface SendWhatsAppTemplateParams {
  phoneNumberId: string;
  to: string;
  templateName: string;
  languageCode?: string;
  components?: any[];
  accessToken: string;
}

/**
 * Sends an approved WhatsApp Template message (required for messages outside the 24h customer-service window).
 */
export async function sendWhatsAppTemplateMessage({
  phoneNumberId,
  to,
  templateName,
  languageCode = 'en_GB',
  components = [],
  accessToken,
}: SendWhatsAppTemplateParams): Promise<{ success: boolean; data?: any; error?: string }> {
  const cleanTo = to.replace(/[^\d]/g, '');
  if (!phoneNumberId || !cleanTo || !accessToken) {
    return { success: false, error: 'Missing required parameters' };
  }

  if (isPlaywrightMetaMock()) {
    const id = playwrightMockMessageId();
    await recordPlaywrightMetaCall({
      kind: 'template',
      phoneNumberId,
      to: cleanTo,
      templateName,
      languageCode,
      components,
    });
    return { success: true, data: { messages: [{ id }] } };
  }

  const url = `${META_GRAPH_BASE_URL}/${phoneNumberId}/messages`;
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanTo,
    type: 'template',
    template: {
      name: templateName,
      language: { code: languageCode },
      components,
    },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (!res.ok) {
      return { success: false, error: data?.error?.message || 'Meta API error', data };
    }

    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error' };
  }
}
