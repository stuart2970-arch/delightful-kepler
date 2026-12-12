import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { markDashboardCalendarBooked } from '../src/lib/lead-notification/conversation-state';
import { voiceBookingConfirmationSpeech } from '../src/lib/voice/voice-booking-speech';
import { ukSlotIso, ukSlotUtcIso, nextUkWeekdayDate } from './helpers/uk-future-weekday';

const root = process.cwd();
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const seedBotId = 'e0000000-0000-0000-0000-000000000001';
const seedServiceId = '40000000-0000-0000-0000-000000000001';
const sarahId = '30000000-0000-0000-0000-000000000003';

function parseSse(raw: string) {
  const lines = raw.split('\n');
  const chunks: Array<Record<string, unknown>> = [];
  let isDone = false;
  for (const line of lines) {
    if (line.startsWith('data: [DONE]')) {
      isDone = true;
    } else if (line.startsWith('data: ')) {
      try {
        chunks.push(JSON.parse(line.slice(6)));
      } catch {
        // ignore
      }
    }
  }
  const contentDeltas = chunks
    .map((c) => (c.choices as Array<{ delta?: { content?: string } }>)?.[0]?.delta?.content)
    .filter((c): c is string => typeof c === 'string' && c.length > 0);
  return { isDone, contentDeltas, spoken: contentDeltas.join('') };
}

const fragmentedPhoneHistory = (latestUser: string) => [
  { role: 'user', content: 'Can I book Friday at 8pm for a haircut?' },
  { role: 'assistant', content: 'Friday at 8pm is available. What is your email address?' },
  { role: 'user', content: 'stuart2970 at hotmail dot com' },
  {
    role: 'assistant',
    content: 'Is that s - t - u - a - r - t 2 9 7 0 at hotmail dot com?',
  },
  { role: 'user', content: 'yes' },
  { role: 'assistant', content: 'Thanks. What is your mobile number?' },
  { role: 'user', content: latestUser },
];

test.describe('STYL-453: voice booking turns and booking flags', () => {
  test('scheduling rules cover single email readback and phone chunks', () => {
    const src = readFileSync(
      join(root, 'src/app/api/voice/[chatbotId]/chat/completions/route.ts'),
      'utf8',
    );
    expect(src).toContain('RULE 3b (ONE EMAIL READBACK ONLY)');
    expect(src).toContain('RULE 3c (PHONE IN CHUNKS)');
    expect(src).toContain('RULE 3d (PHONE READBACK)');
    expect(src).toContain('voiceBookingConfirmationSpeech');
  });

  test('fragmented mobile digits do not re-trigger email spell-out in mocked assistant speech', async ({ request }) => {
    const sessionId = `styl453_frag_${Date.now()}`;
    const res = await request.post(`/api/voice/${seedBotId}/chat/completions`, {
      headers: { 'Content-Type': 'application/json' },
      data: {
        sessionId,
        messages: fragmentedPhoneHistory('079'),
        mockModelReply: 'Thanks, I have zero seven nine so far. Please continue with the rest of your mobile number.',
      },
    });
    expect(res.status()).toBe(200);
    const parsed = parseSse(await res.text());
    expect(parsed.spoken.toLowerCase()).not.toContain('hotmail');
    expect(parsed.spoken).not.toMatch(/s\s*-\s*t\s*-\s*u/i);
  });

  test('successful voice booking speaks one confirmation (holding line + formatted confirm), not pass-two hype', async ({ request }) => {
    const sessionId = `styl453_book_${Date.now()}`;
    const bookDate = nextUkWeekdayDate(new Date(), 5);
    const start = ukSlotUtcIso(bookDate, '13:15');
    const end = ukSlotUtcIso(bookDate, '13:45');
    const email = `styl453_${Date.now()}@example.com`;
    const holding = 'One moment while I book that for you.';
    const pass2Hype = 'Your booking is confirmed for sure!';

    const res = await request.post(`/api/voice/${seedBotId}/chat/completions`, {
      headers: { 'Content-Type': 'application/json' },
      data: {
        sessionId,
        messages: [
          ...fragmentedPhoneHistory('07911123456'),
          { role: 'assistant', content: 'Is your number oh seven nine one one one two three four five six?' },
          { role: 'user', content: 'yes, that is correct' },
        ],
        mockModelReply: `${holding} [BOOK_MEETING: ${sarahId}, ${seedServiceId}, StyleFlo Test, ${email}, 07911123456, ${start}, ${end}]`,
        mockPass2Reply: pass2Hype,
      },
    });
    expect(res.status()).toBe(200);
    const parsed = parseSse(await res.text());
    expect(parsed.isDone).toBe(true);
    expect(parsed.spoken).toContain(holding);
    expect(parsed.spoken).toMatch(/is confirmed for/i);
    expect(parsed.spoken).toContain(email);
    expect(parsed.spoken).not.toContain(pass2Hype);
    const confirmedMatches = parsed.spoken.match(/is confirmed/gi) ?? [];
    expect(confirmedMatches.length).toBe(1);

    await expect.poll(async () => {
      const { data: conv } = await supabaseAdmin
        .from('conversations')
        .select('resulted_in_booking')
        .eq('user_session_id', sessionId)
        .maybeSingle();
      return conv?.resulted_in_booking ?? null;
    }, { timeout: 10000 }).toBe(true);

    await supabaseAdmin.from('appointments').delete().eq('customer_email', email);
  });

  test('markDashboardCalendarBooked sets resulted_in_booking', async () => {
    const suffix = `${Date.now()}`;
    const { data: tenant } = await supabaseAdmin
      .from('tenants')
      .insert({ company_name: `STYL453 ${suffix}`, slug: `styl453-${suffix}` })
      .select('id')
      .single();
    const { data: chatbot } = await supabaseAdmin
      .from('chatbots')
      .insert({ tenant_id: tenant!.id, name: 'STYL453 Bot', configuration_json: {} })
      .select('id')
      .single();
    const { data: conversation } = await supabaseAdmin
      .from('conversations')
      .insert({
        tenant_id: tenant!.id,
        chatbot_id: chatbot!.id,
        user_session_id: `styl453-flag-${suffix}`,
      })
      .select('id')
      .single();
    try {
      await markDashboardCalendarBooked(supabaseAdmin, conversation!.id);
      const { data: refreshed } = await supabaseAdmin
        .from('conversations')
        .select('resulted_in_booking, configuration_json')
        .eq('id', conversation!.id)
        .single();
      expect(refreshed?.resulted_in_booking).toBe(true);
      expect(refreshed?.configuration_json?.dashboard_calendar_booked).toBe(true);
    } finally {
      await supabaseAdmin.from('conversations').delete().eq('id', conversation!.id);
      await supabaseAdmin.from('chatbots').delete().eq('id', chatbot!.id);
      await supabaseAdmin.from('tenants').delete().eq('id', tenant!.id);
    }
  });

  test('end-of-call report keeps resulted_in_booking when dashboard calendar was marked during the call', () => {
    const src = readFileSync(join(root, 'src/lib/voice/end-of-call-report.ts'), 'utf8');
    expect(src).toContain('readConversationLeadState');
    expect(src).toContain('dashboard_calendar_booked');
    expect(src).toContain('existingConv.resulted_in_booking');
  });
});

test.describe('STYL-453: voice booking speech helper', () => {
  test('formats a single booked confirmation line', () => {
    const speech = voiceBookingConfirmationSpeech({
      toolResult: 'Successfully booked appointment. Confirmation sent to pat@example.com.',
      staffId: sarahId,
      serviceId: seedServiceId,
      slotStart: ukSlotIso(nextUkWeekdayDate(), '20:00'),
      custEmail: 'pat@example.com',
      timezone: 'Europe/London',
      services: [{ id: seedServiceId, name: 'Haircut & Styling' }],
      staff: [{ id: sarahId, name: 'Sarah Miller' }],
    });
    expect(speech).toMatch(/Haircut & Styling with Sarah Miller is confirmed/);
    expect(speech).toContain('pat@example.com');
  });
});