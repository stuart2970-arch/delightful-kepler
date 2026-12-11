import { test, expect } from '@playwright/test';
import { localTimeToUtc } from '../../src/lib/calendar/availability';
import { computeReminderScheduledSendTime } from '../../src/lib/sms-reminders/schedule-send-time';
import { isInSmsQuietHours } from '../../src/lib/sms-reminders/quiet-hours';

const TZ = 'Europe/London';

test.describe('STYL-464 computeReminderScheduledSendTime', () => {
  test('24h before a daytime appointment stays unchanged in BST', () => {
    const appointmentStart = localTimeToUtc('2026-10-27', '14:30', TZ);
    const result = computeReminderScheduledSendTime({
      appointmentStart,
      timing: '24h',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scheduledFor.getTime()).toBe(appointmentStart.getTime() - 24 * 60 * 60 * 1000);
    expect(isInSmsQuietHours(result.scheduledFor, TZ)).toBe(false);
  });

  test('24h before an early-morning appointment shifts from quiet hours to 20:59 the previous evening', () => {
    const appointmentStart = localTimeToUtc('2026-11-03', '02:00', TZ);
    const result = computeReminderScheduledSendTime({
      appointmentStart,
      timing: '24h',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const expected = localTimeToUtc('2026-11-02', '20:59', TZ);
    expect(result.scheduledFor.getTime()).toBe(expected.getTime());
  });

  test('morning_of uses 08:00 UK on the appointment day when start is 09:30 or later', () => {
    const appointmentStart = localTimeToUtc('2026-03-30', '10:00', TZ);
    const result = computeReminderScheduledSendTime({
      appointmentStart,
      timing: 'morning_of',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scheduledFor.getTime()).toBe(localTimeToUtc('2026-03-30', '08:00', TZ).getTime());
  });

  test('morning_of uses 20:00 the evening before when the appointment starts before 09:30', () => {
    const appointmentStart = localTimeToUtc('2026-06-15', '09:00', TZ);
    const result = computeReminderScheduledSendTime({
      appointmentStart,
      timing: 'morning_of',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scheduledFor.getTime()).toBe(localTimeToUtc('2026-06-14', '20:00', TZ).getTime());
  });

  test('GMT winter and BST summer boundaries for 08:00 morning-of sends', () => {
    const winter = computeReminderScheduledSendTime({
      appointmentStart: localTimeToUtc('2026-01-15', '11:00', TZ),
      timing: 'morning_of',
    });
    const summer = computeReminderScheduledSendTime({
      appointmentStart: localTimeToUtc('2026-07-15', '11:00', TZ),
      timing: 'morning_of',
    });
    expect(winter.ok && summer.ok).toBe(true);
    if (!winter.ok || !summer.ok) return;
    expect(winter.scheduledFor.getTime()).toBe(localTimeToUtc('2026-01-15', '08:00', TZ).getTime());
    expect(summer.scheduledFor.getTime()).toBe(localTimeToUtc('2026-07-15', '08:00', TZ).getTime());
  });

  test('returns send_window_passed when referenceNow is after the scheduled send', () => {
    const appointmentStart = localTimeToUtc('2026-05-01', '15:00', TZ);
    const referenceNow = localTimeToUtc('2026-04-30', '16:00', TZ);
    const result = computeReminderScheduledSendTime({
      appointmentStart,
      timing: '24h',
      referenceNow,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.skipReason).toBe('send_window_passed');
  });

  test('08:00 local is outside quiet hours; 20:59 is allowed', () => {
    expect(isInSmsQuietHours(localTimeToUtc('2026-04-01', '08:00', TZ), TZ)).toBe(false);
    expect(isInSmsQuietHours(localTimeToUtc('2026-04-01', '07:59', TZ), TZ)).toBe(true);
    expect(isInSmsQuietHours(localTimeToUtc('2026-04-01', '21:00', TZ), TZ)).toBe(true);
    expect(isInSmsQuietHours(localTimeToUtc('2026-04-01', '20:59', TZ), TZ)).toBe(false);
  });
});