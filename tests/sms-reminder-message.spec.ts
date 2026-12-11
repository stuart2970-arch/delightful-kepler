import { test, expect } from '@playwright/test';
import { localTimeToUtc, utcToLocalParts } from '../src/lib/calendar/availability';
import { isGsm7Text, toGsm7 } from '../src/lib/sms/gsm7';
import { countSmsSegments } from '../src/lib/sms/sms-segments';
import {
  buildReminderMessage,
  reminderOmitsServiceDetails,
  reminderSenderNumber,
  SMS_REMINDER_MAX_SEGMENTS,
} from '../src/lib/sms-reminders/message';
import { sendDirectTwilioSms } from '../src/lib/twilio-sms';

const TZ = 'Europe/London';

function at(date: string, time: string) {
  return localTimeToUtc(date, time, TZ);
}

test.describe('STYL-465 reminder message builder', () => {
  test('names the business, UK date and time, and how to change the booking', () => {
    const appointmentStart = at('2026-12-16', '14:30');
    const parts = utcToLocalParts(appointmentStart, TZ);
    const message = buildReminderMessage({
      businessName: 'Ada Salon',
      serviceName: 'Cut and colour',
      appointmentStart,
      businessPhone: '020 7946 0123',
    });

    expect(parts.timeStr).toBe('14:30');
    expect(message.body).toContain('Ada Salon');
    expect(message.body).toContain('Cut and colour');
    expect(message.body).toContain(parts.displayDate);
    expect(message.body).toContain('14:30');
    expect(message.body).toContain('To change or cancel, reply to this text');
    expect(message.body).toContain('020 7946 0123');
    expect(message.segments).toBeLessThanOrEqual(SMS_REMINDER_MAX_SEGMENTS);
    expect(message.segments).toBe(countSmsSegments(message.body));
    expect(message.shortened).toBe(false);
    expect(isGsm7Text(message.body)).toBe(true);
  });

  test('uses the same UK clock time in GMT and BST', () => {
    const winter = buildReminderMessage({
      businessName: 'Ada Salon',
      serviceName: 'Cut and colour',
      appointmentStart: at('2026-01-15', '14:30'),
    });
    const summer = buildReminderMessage({
      businessName: 'Ada Salon',
      serviceName: 'Cut and colour',
      appointmentStart: at('2026-07-15', '14:30'),
    });
    const winterParts = utcToLocalParts(at('2026-01-15', '14:30'), TZ);
    const summerParts = utcToLocalParts(at('2026-07-15', '14:30'), TZ);

    expect(winterParts.timeStr).toBe('14:30');
    expect(summerParts.timeStr).toBe('14:30');
    expect(winter.body).toContain(winterParts.displayDate);
    expect(summer.body).toContain(summerParts.displayDate);
    expect(winter.body).toContain('14:30');
    expect(summer.body).toContain('14:30');
    expect(summer.body).not.toContain('13:30');
    expect(summer.body).not.toContain('15:30');
  });

  test('leaves the service out for clinic categories', () => {
    expect(reminderOmitsServiceDetails('Skin care clinic', 'gcid:skin_care_clinic')).toBe(true);
    expect(reminderOmitsServiceDetails('Hair salon', 'gcid:hair_salon')).toBe(false);

    const message = buildReminderMessage({
      businessName: 'Ada Clinic',
      serviceName: 'Botox',
      appointmentStart: at('2026-12-16', '14:30'),
      clinic: true,
    });
    expect(message.body).not.toContain('Botox');
    expect(message.body).toContain('appointment');
    expect(message.body).toContain('Ada Clinic');
    expect(isGsm7Text(message.body)).toBe(true);
  });

  test('replaces curly quotes and drops emoji, and keeps hyphens', () => {
    const cleaned = toGsm7('Ada’s “Cut & colour” — 💇 book');
    expect(cleaned).toContain("Ada's");
    expect(cleaned).toContain('"Cut & colour"');
    expect(cleaned).toContain('-');
    expect(cleaned).not.toContain('’');
    expect(cleaned).not.toContain('—');
    expect(cleaned).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(isGsm7Text(cleaned)).toBe(true);

    const message = buildReminderMessage({
      businessName: 'Ada’s 💇 Salon',
      serviceName: 'Cut-and-colour',
      appointmentStart: at('2026-12-16', '09:00'),
    });
    expect(message.body).toContain("Ada's Salon");
    expect(message.body).toContain('Cut-and-colour');
    expect(message.body).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(isGsm7Text(message.body)).toBe(true);
  });

  test('never tells the customer to reply CANCEL or STOP', () => {
    const message = buildReminderMessage({
      businessName: 'Ada Salon',
      serviceName: 'Cut and colour',
      appointmentStart: at('2026-12-16', '14:30'),
      businessPhone: '07700 900123',
    });
    expect(message.body).not.toMatch(/\breply\s+cancel\b/i);
    expect(message.body).not.toMatch(/\breply\s+stop\b/i);
    expect(message.body).not.toMatch(/\bSTOP\b/);
    expect(message.body.toLowerCase()).toContain('cancel');
  });

  test('falls back to a shorter form so a long name still fits in two segments', () => {
    const message = buildReminderMessage({
      businessName: 'A'.repeat(400),
      serviceName: 'B'.repeat(200),
      appointmentStart: at('2026-12-16', '14:30'),
      businessPhone: '020 7946 0123',
    });
    expect(message.segments).toBeLessThanOrEqual(2);
    expect(message.segments).toBeGreaterThan(0);
    expect(message.shortened).toBe(true);
    expect(message.body).toContain('AAA');
    expect(message.body).toContain('14:30');
    expect(message.body).toContain('16 Dec');
    expect(isGsm7Text(message.body)).toBe(true);
    expect(message.body).not.toMatch(/\breply\s+cancel\b/i);
  });

  test('sends from the business StyleFlo number', () => {
    expect(reminderSenderNumber(' +447700900101 ')).toBe('+447700900101');
    expect(reminderSenderNumber('  ')).toBeNull();
    expect(reminderSenderNumber(null)).toBeNull();
  });

  test('outbound SMS keeps GSM hyphens instead of stripping them', async () => {
    process.env.TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || 'ACmocktwilioaccountsid000000000000';
    process.env.TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || 'mock_twilio_auth_token';
    let sent = '';
    const result = await sendDirectTwilioSms(
      {
        from: '+447700900101',
        to: '+447700900200',
        body: "Cut-and-colour at Ada’s",
      },
      undefined,
      {
        adminClient: {
          from() {
            const query = {
              select() {
                return query;
              },
              eq() {
                return query;
              },
              is() {
                return query;
              },
              limit: async () => ({ data: [], error: null }),
              maybeSingle: async () => ({ data: null, error: null }),
            };
            return query;
          },
        } as never,
        createMessage: async (input) => {
          sent = input.body;
          return { sid: 'SM_gsm7', numSegments: 1 };
        },
      },
    );
    expect(result.success).toBe(true);
    expect(sent).toContain('Cut-and-colour');
    expect(sent).toContain("Ada's");
    expect(sent).not.toContain('’');
  });
});
