import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import path from 'node:path';
import dotenv from 'dotenv';
import { buildSmsUserSessionId } from '@/lib/twilio-sms/session';
import { CHAT_CONVERSATION_IDLE_MS } from '@/lib/chat/conversation-metering';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const seedTenantId = '10000000-0000-0000-0000-000000000001';
const seedBotId = 'e0000000-0000-0000-0000-000000000001';
const businessSmsNumber = '+447446900875';

function extractTwimlMessage(xml: string): string {
  const match = xml.match(/<Message[^>]*>([\s\S]*?)<\/Message>/);
  return match?.[1]?.trim() || '';
}

async function postSms(
  request: import('@playwright/test').APIRequestContext,
  fields: { from: string; to: string; body: string },
  headers?: Record<string, string>,
) {
  const params = new URLSearchParams();
  params.append('From', fields.from);
  params.append('To', fields.to);
  params.append('Body', fields.body);
  return request.post('/api/webhooks/twilio/sms', {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    data: params.toString(),
  });
}

test.describe('STYL-461 SMS conversation idle thread (regression)', () => {
  const customerFrom = `+447942${String(Date.now()).slice(-6)}`;
  const canonicalSession = buildSmsUserSessionId(customerFrom);
  const conversationIds: string[] = [];

  test.beforeAll(async () => {
    await supabaseAdmin
      .from('tenants')
      .update({ twilio_mobile_number: businessSmsNumber })
      .eq('id', seedTenantId);
  });

  test.afterAll(async () => {
    if (conversationIds.length === 0) return;
    await supabaseAdmin.from('messages').delete().in('conversation_id', conversationIds);
    await supabaseAdmin.from('conversations').delete().in('id', conversationIds);
  });

  test('first text, reuse within 30 minutes, fresh thread after idle gap', async ({ request }) => {
    const mockReply = 'Hello from StyleFlo SMS - how can I help you today?';

    const first = await postSms(
      request,
      { from: customerFrom, to: businessSmsNumber, body: 'Hi there' },
      { 'x-mock-model-reply': mockReply },
    );
    expect(first.status()).toBe(200);
    const firstMsg = extractTwimlMessage(await first.text());
    expect(firstMsg).toContain('StyleFlo SMS');

    const { data: firstConv } = await supabaseAdmin
      .from('conversations')
      .select('id, user_session_id')
      .eq('tenant_id', seedTenantId)
      .eq('chatbot_id', seedBotId)
      .eq('user_session_id', canonicalSession)
      .maybeSingle();
    expect(firstConv?.id).toBeTruthy();
    conversationIds.push(firstConv!.id);
    expect(firstConv?.user_session_id).toBe(canonicalSession);

    const second = await postSms(
      request,
      { from: customerFrom, to: businessSmsNumber, body: 'Still here' },
      { 'x-mock-model-reply': 'Happy to help - what would you like to book?' },
    );
    expect(second.status()).toBe(200);
    expect(extractTwimlMessage(await second.text())).toMatch(/book|help/i);

    const { data: convRowsAfterSecond } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('tenant_id', seedTenantId)
      .eq('chatbot_id', seedBotId)
      .or(`user_session_id.eq.${canonicalSession},caller_number.eq.${customerFrom}`);
    expect(convRowsAfterSecond?.length).toBe(1);
    expect(convRowsAfterSecond?.[0]?.id).toBe(firstConv?.id);

    const staleIso = new Date(Date.now() - CHAT_CONVERSATION_IDLE_MS - 60_000).toISOString();
    await supabaseAdmin
      .from('messages')
      .update({ created_at: staleIso })
      .eq('conversation_id', firstConv!.id);

    const third = await postSms(
      request,
      { from: customerFrom, to: businessSmsNumber, body: 'I am back after a break' },
      { 'x-mock-model-reply': 'Welcome back - shall I check availability for you?' },
    );
    expect(third.status()).toBe(200);
    expect(extractTwimlMessage(await third.text())).toMatch(/welcome back|availability/i);

    const { data: allThreads } = await supabaseAdmin
      .from('conversations')
      .select('id, user_session_id, created_at')
      .eq('tenant_id', seedTenantId)
      .eq('chatbot_id', seedBotId)
      .or(`user_session_id.eq.${canonicalSession},caller_number.eq.${customerFrom}`)
      .order('created_at', { ascending: true });

    expect(allThreads?.length).toBe(2);
    const freshThread = allThreads?.find((row) => row.id !== firstConv?.id);
    expect(freshThread?.user_session_id?.startsWith(`${canonicalSession}_`)).toBe(true);
    if (freshThread?.id) {
      conversationIds.push(freshThread.id);
    }

    const { count: thirdMessageCount } = await supabaseAdmin
      .from('messages')
      .select('*', { count: 'exact', head: true })
      .eq('conversation_id', freshThread!.id);
    expect(thirdMessageCount).toBeGreaterThanOrEqual(2);
  });
});