import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildFreshSmsUserSessionId,
  buildSmsUserSessionId,
  smsConversationIdleMs,
} from '@/lib/twilio-sms/session';
import { buildSmsSystemPrompt } from '@/lib/twilio-sms/prompt';
import { runSmsAssistantTurn } from '@/lib/twilio-sms/run-turn';
import { BOOKING_UNCONFIRMED_SUFFIX } from '@/lib/chat/stream-reply';
import { CHAT_CONVERSATION_IDLE_MS } from '@/lib/chat/conversation-metering';

test.describe('STYL-461 SMS booking helpers', () => {
  test('session key is stable per sender and idle window matches web chat', () => {
    expect(buildSmsUserSessionId('+447700900123')).toBe('twilio_sms_+447700900123');
    expect(smsConversationIdleMs()).toBe(CHAT_CONVERSATION_IDLE_MS);
  });

  test('fresh session id extends canonical key after idle gap', () => {
    const base = buildSmsUserSessionId('+447700900123');
    const fresh = buildFreshSmsUserSessionId('+447700900123');
    expect(fresh.startsWith(`${base}_`)).toBe(true);
    expect(fresh).not.toBe(base);
    expect(buildFreshSmsUserSessionId('+447700900123')).not.toBe(fresh);
  });

  test('SMS system prompt requires availability and booking tags for calendar tenants', () => {
    const prompt = buildSmsSystemPrompt({
      botName: 'Test Salon',
      businessName: 'Test Salon',
      senderE164: '+447700900123',
      timezone: 'Europe/London',
      bookingMode: 'single_calendar',
      bookingUrl: '',
      servicesContext: '[]',
      staffContext: '[]',
      knowledgeContext: '',
    });
    expect(prompt).toContain('[CHECK_AVAILABILITY');
    expect(prompt).toContain('[BOOK_MEETING');
    expect(prompt).toContain('+447700900123');
    expect(prompt).toContain('British English');
  });

  test('inbound handler does not fall back to another tenant chatbot', () => {
    const handler = readFileSync(join(process.cwd(), 'src/lib/twilio-sms/handle-inbound-sms.ts'), 'utf8');
    const route = readFileSync(join(process.cwd(), 'src/app/api/webhooks/twilio/sms/route.ts'), 'utf8');
    expect(handler).toContain('findTenantByDialledTwilioNumber');
    expect(handler).not.toContain('fallbackBot');
    expect(route).not.toContain('fallbackBot');
    expect(route).not.toContain('.from(\'tenants\').select(\'*\')');
  });

  test('a booking claim without a tool tag is rejected', async () => {
    const result = await runSmsAssistantTurn({
      promptContext: {
        botName: 'Salon',
        businessName: 'Salon',
        senderE164: '+447700900123',
        timezone: 'Europe/London',
        bookingMode: 'single_calendar',
        bookingUrl: '',
        servicesContext: '[]',
        staffContext: '[]',
        knowledgeContext: '',
      },
      tenantId: '10000000-0000-0000-0000-000000000001',
      history: [],
      inboundText: 'Book me Tuesday at 2pm',
      senderE164: '+447700900123',
      timezone: 'Europe/London',
      bookingUrl: '',
      hasBookingCapabilities: true,
      serviceNameForId: () => 'Haircut',
      staffNameForId: () => 'Sarah',
      mockModelReply: 'You are all set for Tuesday at 2pm. I have booked your appointment.',
    });
    expect(result.booked).toBe(false);
    expect(result.customerText).toContain(BOOKING_UNCONFIRMED_SUFFIX);
    expect(result.customerText).not.toContain('[BOOK_MEETING');
  });
});