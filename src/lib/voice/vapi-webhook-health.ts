import { getVapiPrivateKey, requireConfiguredAppUrl } from '@/lib/env/vapi-config';
import {
  buildVapiPhoneImportPayload,
  fetchWithVendorTimeout,
  isImmutableVapiPhoneNumberId,
} from '@/lib/telephony/provision-safety';

export type VapiWebhookIssueCode =
  | 'fixed_assistant_on_number'
  | 'missing_webhook_secret'
  | 'mismatched_webhook_secret'
  | 'missing_server_url'
  | 'wrong_server_url'
  | 'fixed_assistant_on_assistant';

export type VapiWebhookConfigIssue = {
  resourceType: 'phone-number' | 'assistant';
  resourceId: string;
  number?: string | null;
  code: VapiWebhookIssueCode;
  detail: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function headerSecret(server: Record<string, unknown> | null): string {
  const headers = asRecord(server?.headers);
  if (!headers) return '';
  const raw = headers['X-Vapi-Secret'] ?? headers['x-vapi-secret'];
  return typeof raw === 'string' ? raw.trim() : '';
}

function serverUrl(server: Record<string, unknown> | null): string {
  const url = server?.url;
  return typeof url === 'string' ? url.trim() : '';
}

export function assessVapiPhoneNumberWebhook(
  row: Record<string, unknown>,
  expected: { webhookSecret: string; assistantWebhookUrl: string },
): VapiWebhookConfigIssue[] {
  const issues: VapiWebhookConfigIssue[] = [];
  const id = typeof row.id === 'string' ? row.id : '';
  const number = typeof row.number === 'string' ? row.number : null;
  if (!id) return issues;

  if (typeof row.assistantId === 'string' && row.assistantId.trim()) {
    issues.push({
      resourceType: 'phone-number',
      resourceId: id,
      number,
      code: 'fixed_assistant_on_number',
      detail: 'Phone number has a fixed assistantId; inbound calls must use assistant-request.',
    });
  }

  const server = asRecord(row.server);
  const legacyUrl = typeof row.serverUrl === 'string' ? row.serverUrl.trim() : '';
  const secret = headerSecret(server);
  const usesLegacyServerSecret = Boolean(server?.secret);
  const url = serverUrl(server) || legacyUrl;
  const expectedUrl = expected.assistantWebhookUrl.replace(/\/+$/, '');

  if (!url) {
    issues.push({
      resourceType: 'phone-number',
      resourceId: id,
      number,
      code: 'missing_server_url',
      detail: 'Server URL is missing on the Vapi phone number.',
    });
  } else if (url.replace(/\/+$/, '') !== expectedUrl) {
    issues.push({
      resourceType: 'phone-number',
      resourceId: id,
      number,
      code: 'wrong_server_url',
      detail: 'Server URL does not match this environment assistant webhook.',
    });
  }

  if (!secret || usesLegacyServerSecret) {
    issues.push({
      resourceType: 'phone-number',
      resourceId: id,
      number,
      code: 'missing_webhook_secret',
      detail: usesLegacyServerSecret
        ? 'Phone number still uses legacy server.secret instead of X-Vapi-Secret header.'
        : 'X-Vapi-Secret header is missing on the Vapi phone number server config.',
    });
  } else if (secret !== expected.webhookSecret) {
    issues.push({
      resourceType: 'phone-number',
      resourceId: id,
      number,
      code: 'mismatched_webhook_secret',
      detail: 'X-Vapi-Secret on the phone number does not match VAPI_WEBHOOK_SECRET.',
    });
  }

  return issues;
}

export function assessVapiAssistantWebhook(
  row: Record<string, unknown>,
  expected: { webhookSecret: string; orgWebhookUrl: string },
): VapiWebhookConfigIssue[] {
  const issues: VapiWebhookConfigIssue[] = [];
  const id = typeof row.id === 'string' ? row.id : '';
  if (!id) return issues;

  const orgServer = asRecord(row.server);
  const secret = headerSecret(orgServer);
  const url = serverUrl(orgServer);
  const expectedUrl = expected.orgWebhookUrl.replace(/\/+$/, '');

  if (url && url.replace(/\/+$/, '') !== expectedUrl) {
    issues.push({
      resourceType: 'assistant',
      resourceId: id,
      code: 'wrong_server_url',
      detail: 'Assistant server URL does not match this environment org webhook.',
    });
  }

  if (!secret) {
    issues.push({
      resourceType: 'assistant',
      resourceId: id,
      code: 'missing_webhook_secret',
      detail: 'X-Vapi-Secret header is missing on the assistant server config.',
    });
  } else if (secret !== expected.webhookSecret) {
    issues.push({
      resourceType: 'assistant',
      resourceId: id,
      code: 'mismatched_webhook_secret',
      detail: 'X-Vapi-Secret on the assistant does not match VAPI_WEBHOOK_SECRET.',
    });
  }

  return issues;
}

export async function listVapiResources(
  path: 'phone-number' | 'assistant',
  input?: { apiKey?: string; fetchImpl?: typeof fetch; limit?: number },
): Promise<Record<string, unknown>[]> {
  const apiKey = (input?.apiKey || getVapiPrivateKey()).trim();
  if (!apiKey) return [];
  const fetchImpl = input?.fetchImpl || fetch;
  const limit = input?.limit ?? 100;
  const res = await fetchWithVendorTimeout(
    fetchImpl,
    `https://api.vapi.ai/${path}?limit=${limit}`,
    { headers: { Authorization: `Bearer ${apiKey}` }, cache: 'no-store' },
  );
  if (!res.ok) return [];
  const body = await res.json().catch(() => []);
  return Array.isArray(body) ? body : [];
}

export async function auditVapiWebhookConfig(input?: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<VapiWebhookConfigIssue[]> {
  const env = input?.env ?? process.env;
  const fetchImpl = input?.fetchImpl;
  const webhookSecret = (env.VAPI_WEBHOOK_SECRET || '').trim();
  const appUrlResult = requireConfiguredAppUrl(env);
  if (!appUrlResult.ok) return [];
  const appUrl = appUrlResult.url.replace(/\/+$/, '');
  const expected = {
    webhookSecret,
    assistantWebhookUrl: `${appUrl}/api/webhooks/vapi/assistant`,
    orgWebhookUrl: `${appUrl}/api/webhooks/vapi`,
  };
  if (!webhookSecret) return [];

  const [numbers, assistants] = await Promise.all([
    listVapiResources('phone-number', { fetchImpl }),
    listVapiResources('assistant', { fetchImpl }),
  ]);

  const issues: VapiWebhookConfigIssue[] = [];
  for (const row of numbers) {
    issues.push(...assessVapiPhoneNumberWebhook(row, expected));
  }
  for (const row of assistants) {
    issues.push(...assessVapiAssistantWebhook(row, expected));
  }
  return issues;
}

export async function patchVapiPhoneNumberServer(input: {
  phoneNumberId: string;
  tenantId: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const env = input.env ?? process.env;
  if (isImmutableVapiPhoneNumberId(input.phoneNumberId)) {
    return { ok: false, error: 'This phone number is immutable in this environment.' };
  }
  const apiKey = getVapiPrivateKey(env);
  const webhookSecret = (env.VAPI_WEBHOOK_SECRET || '').trim();
  const appUrlResult = requireConfiguredAppUrl(env);
  if (!appUrlResult.ok) {
    return { ok: false, error: appUrlResult.error };
  }
  const appUrl = appUrlResult.url;
  if (!apiKey || !webhookSecret) {
    return { ok: false, error: 'Vapi credentials or webhook secret are not configured.' };
  }
  const fetchImpl = input.fetchImpl || fetch;
  const payload = buildVapiPhoneImportPayload({
    phoneNumber: '',
    twilioAccountSid: '',
    twilioAuthToken: '',
    tenantId: input.tenantId,
    appUrl,
    webhookSecret,
  });
  const server = payload.server as Record<string, unknown>;
  delete (payload as Record<string, unknown>).number;
  delete (payload as Record<string, unknown>).provider;
  delete (payload as Record<string, unknown>).twilioAccountSid;
  delete (payload as Record<string, unknown>).twilioAuthToken;
  delete (payload as Record<string, unknown>).name;

  try {
    const res = await fetchWithVendorTimeout(
      fetchImpl,
      `https://api.vapi.ai/phone-number/${encodeURIComponent(input.phoneNumberId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          assistantId: null,
          server,
        }),
      },
    );
    if (!res.ok) {
      return { ok: false, error: `Vapi phone patch failed (${res.status}).` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Vapi phone patch request failed.' };
  }
}

export async function repairProvisionedVapiPhone(input: {
  phoneNumberId: string;
  tenantId: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; issues: VapiWebhookConfigIssue[] }
  | { ok: false; error: string; issues: VapiWebhookConfigIssue[] }
> {
  const issues = (await auditVapiWebhookConfig({ env: input.env, fetchImpl: input.fetchImpl }))
    .filter((row) => row.resourceType === 'phone-number' && row.resourceId === input.phoneNumberId);
  if (!issues.length) return { ok: true, issues: [] };
  const patched = await patchVapiPhoneNumberServer(input);
  if (!patched.ok) {
    return { ok: false, error: patched.error, issues };
  }
  const after = (await auditVapiWebhookConfig({ env: input.env, fetchImpl: input.fetchImpl }))
    .filter((row) => row.resourceType === 'phone-number' && row.resourceId === input.phoneNumberId);
  if (after.length) {
    return { ok: false, error: 'Phone number still fails webhook health after repair.', issues: after };
  }
  return { ok: true, issues: [] };
}