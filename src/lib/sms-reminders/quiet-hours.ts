import { utcToLocalParts } from '@/lib/calendar/availability';
import { UK_QUIET_HOURS } from '@/lib/sms-reminders/types';

export const SMS_REMINDER_TIME_ZONE = 'Europe/London';

/** Local minutes since midnight for Europe/London. */
export function localMinutesSinceMidnight(instant: Date, timeZone = SMS_REMINDER_TIME_ZONE): number {
  const { hour, minute } = utcToLocalParts(instant, timeZone);
  return hour * 60 + minute;
}

/**
 * Quiet hours are 21:00 inclusive through 08:00 exclusive (UK local).
 * 08:00 is the first minute reminders may be sent.
 */
export function isInSmsQuietHours(instant: Date, timeZone = SMS_REMINDER_TIME_ZONE): boolean {
  const mins = localMinutesSinceMidnight(instant, timeZone);
  const quietStart = UK_QUIET_HOURS.startHour * 60 + UK_QUIET_HOURS.startMinute;
  const quietEnd = UK_QUIET_HOURS.endHour * 60 + UK_QUIET_HOURS.endMinute;
  return mins >= quietStart || mins < quietEnd;
}

export function isAllowedSmsSendMinute(instant: Date, timeZone = SMS_REMINDER_TIME_ZONE): boolean {
  return !isInSmsQuietHours(instant, timeZone);
}