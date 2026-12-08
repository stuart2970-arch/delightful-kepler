import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import path from 'path';
import { readFileSync } from 'fs';
import { join } from 'path';
import dotenv from 'dotenv';
import { TENANT_PROFILE_SELECT } from '../src/lib/tenant-profile';
import { formatQuickTimesTag } from '../src/lib/calendar/availability';
import { nextUkWeekdayDate, ukDisplayDate, ukSlotIso, ukSlotUtcIso } from './helpers/uk-future-weekday';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321',
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const ACME_TENANT = '10000000-0000-0000-0000-000000000001';
const SEED_BOT = 'e0000000-0000-0000-0000-000000000001';
const SEED_SERVICE = '40000000-0000-0000-0000-000000000001';
const SEED_STAFF = '30000000-0000-0000-0000-000000000003';

test.describe('STYL-214: dropped business_address/postcode columns', () => {
  test('metadata route does not select legacy address columns', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/app/api/tenants/[slug]/metadata/route.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/^\s*business_address,\s*$/m);
    expect(src).not.toMatch(/^\s*postcode,\s*$/m);
    expect(src).toContain('trading_address_street');
  });

  test('dashboard tenant profile select succeeds on local schema', async () => {
    const { data, error } = await supabaseAdmin
      .from('tenants')
      .select(TENANT_PROFILE_SELECT)
      .eq('id', ACME_TENANT)
      .maybeSingle();
    expect(error).toBeNull();
    expect(data?.company_name).toBeTruthy();
  });

  test('GET published tenant metadata returns 200 (not PostgREST 400)', async ({ request }) => {
    await supabaseAdmin
      .from('tenants')
      .update({
        page_published: true,
        trading_address_street: '1 Test Street',
        trading_address_postcode: 'L1 1AA',
      })
      .eq('id', ACME_TENANT);

    const res = await request.get('/api/tenants/acme-corp/metadata');
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.company_name).toBeTruthy();
    expect(json.business_address).toBe('1 Test Street');
    expect(json.postcode).toBe('L1 1AA');
  });
});

test.describe('STYL-390: booking confirm step before create', () => {
  test.beforeEach(async () => {
    await supabaseAdmin.from('appointments').delete().eq('tenant_id', ACME_TENANT);
  });

  test('select_slot shows confirm step and does not book when email is already known', async ({ request }) => {
    const bookDate = nextUkWeekdayDate();
    const slotStart = ukSlotUtcIso(bookDate, '11:00');
    const email = `styl390-slot-${Date.now()}@example.test`;

    const sessionRes = await request.post('/api/chat/public-init', {
      headers: {
        'Content-Type': 'application/json',
        'x-turnstile-token': '1x0000000000000000000000000000000AA',
      },
      data: { chatbotId: SEED_BOT },
    });
    const { sessionToken, sessionId } = await sessionRes.json();

    const res = await request.post('/api/chat/stream', {
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': sessionToken,
      },
      data: {
        chatbotId: SEED_BOT,
        sessionId,
        action: 'select_slot',
        start: slotStart,
        staffId: SEED_STAFF,
        serviceId: SEED_SERVICE,
        clientName: 'Confirm Step Guest',
        clientEmail: email,
        clientPhone: '07700900111',
        message: '11:00',
      },
    });
    expect(res.ok()).toBeTruthy();
    const reply = await res.text();
    expect(reply).toContain('[QUICK_CONFIRM_BOOKING:');
    expect(reply).toMatch(/Confirm booking/i);
    expect(reply).not.toMatch(/confirmed your booking/i);

    const { data: appt } = await supabaseAdmin
      .from('appointments')
      .select('id')
      .eq('customer_email', email)
      .maybeSingle();
    expect(appt).toBeNull();
  });

  test('confirm_booking creates the appointment after the confirm step', async ({ request }) => {
    const bookDate = nextUkWeekdayDate();
    const slotStart = ukSlotUtcIso(bookDate, '11:30');
    const email = `styl390-confirm-${Date.now()}@example.test`;

    const sessionRes = await request.post('/api/chat/public-init', {
      headers: {
        'Content-Type': 'application/json',
        'x-turnstile-token': '1x0000000000000000000000000000000AA',
      },
      data: { chatbotId: SEED_BOT },
    });
    const { sessionToken, sessionId } = await sessionRes.json();

    const res = await request.post('/api/chat/stream', {
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': sessionToken,
      },
      data: {
        chatbotId: SEED_BOT,
        sessionId,
        action: 'confirm_booking',
        start: slotStart,
        staffId: SEED_STAFF,
        serviceId: SEED_SERVICE,
        clientName: 'Confirmed Guest',
        clientEmail: email,
        clientPhone: '07700900222',
        message: 'Confirm booking',
      },
    });
    expect(res.ok()).toBeTruthy();
    const reply = await res.text();
    expect(reply).toMatch(/confirmed/i);

    const { data: appt, error } = await supabaseAdmin
      .from('appointments')
      .select('id, customer_phone')
      .eq('customer_email', email)
      .maybeSingle();
    expect(error).toBeNull();
    expect(appt?.customer_phone).toBe('07700900222');
  });

  test('widget slot click shows confirm details UI before booking', async ({ page }) => {
    test.setTimeout(60000);
    const bookDate = nextUkWeekdayDate();
    const slotStart = ukSlotUtcIso(bookDate, '12:00');
    const displayDate = ukDisplayDate(bookDate);
    const quickTimes = formatQuickTimesTag(bookDate, SEED_SERVICE, [
      {
        start: ukSlotIso(bookDate, '12:00'),
        end: ukSlotIso(bookDate, '12:30'),
        startUtc: new Date(slotStart),
        endUtc: new Date(ukSlotUtcIso(bookDate, '12:30')),
        date: bookDate,
        time: '12:00',
        displayDate,
        staffId: SEED_STAFF,
        staffName: 'Sarah Miller',
        serviceId: SEED_SERVICE,
      },
    ]);

    await page.goto('/login');
    await page.evaluate((botId) => {
      const win = window as Window & { __STYLEFLO_TEST_TURNSTILE_TOKEN__?: string; __STYLEFLO_MOCK_VAPI__?: boolean };
      win.__STYLEFLO_TEST_TURNSTILE_TOKEN__ = '1x0000000000000000000000000000000AA';
      win.__STYLEFLO_MOCK_VAPI__ = true;
      const s = document.createElement('script');
      s.src = '/widget.js';
      s.setAttribute('data-bot-id', botId);
      document.body.appendChild(s);
    }, SEED_BOT);

    const host = page.locator('#styleflo-chat-widget');
    await expect(host).toBeAttached({ timeout: 10000 });
    await host.locator('#styleflo-menu-chat').evaluate((btn: HTMLButtonElement) => btn.click());

    const nameInput = host.locator('#styleflo-onboarding-name');
    if (await nameInput.isVisible({ timeout: 3000 }).catch(() => false)) {
      await nameInput.fill('Widget Confirm Guest');
      const terms = host.locator('#styleflo-disclaimer-accept');
      if (await terms.isVisible()) await terms.check();
      await host.locator('#styleflo-onboarding-submit-btn').click();
    }

    await expect(host.locator('#styleflo-input')).toBeVisible({ timeout: 10000 });

    let confirmPosted = false;
    await page.route('**/api/chat/stream', async (route) => {
      const post = route.request().postDataJSON() as Record<string, unknown>;
      if (!post.action) {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          body: `Pick a time:\n\n${quickTimes}`,
        });
        return;
      }
      if (post.action === 'select_slot') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          body: `Please check your details.\n\n[QUICK_CONFIRM_BOOKING: ${JSON.stringify({
            start: slotStart,
            serviceId: SEED_SERVICE,
            staffId: SEED_STAFF,
            displayDate,
            timeStr: '12:00',
            defaultEmail: 'slot@test.com',
          })}]`,
        });
        return;
      }
      if (post.action === 'confirm_booking') {
        confirmPosted = true;
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          body: 'Your appointment is confirmed for 12:00.',
        });
        return;
      }
      await route.continue();
    });

    await host.locator('#styleflo-input').fill('Book');
    await host.locator('#styleflo-chat-form').evaluate((form: HTMLFormElement) => {
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const timeBtn = host.locator('.styleflo-time-btn').first();
    await expect(timeBtn).toBeVisible({ timeout: 10000 });
    await timeBtn.click();

    await expect(host.getByTestId('booking-confirm-step')).toBeVisible({ timeout: 10000 });
    await host.getByLabel('Mobile phone number').fill('07700900333');
    await host.getByTestId('booking-confirm-button').click();
    await expect.poll(() => confirmPosted).toBe(true);
    await expect(host.getByText('Your appointment is confirmed')).toBeVisible({ timeout: 10000 });
  });
});