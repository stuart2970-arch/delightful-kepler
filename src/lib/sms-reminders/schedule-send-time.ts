import { localTimeToUtc, utcToLocalParts } from '@/lib/calendar/availability';
import { addDaysToDate } from '@/lib/dateUtils';
import { isAllowedSmsSendMinute, isInSmsQuietHours, SMS_REMINDER_TIME_ZONE } from '@/lib/sms-reminders/quiet-hours';
import {
  MORNING_OF_EARLY_APPOINTMENT_CUTOFF,
  type SmsReminderTiming,
} from '@/lib/sms-reminders/types';

export type ReminderScheduleResult =
  | { ok: true; scheduledFor: Date; nominalSendAt: Date }
  | { ok: false; skipReason: string; nominalSendAt?: Date };

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

function appointmentStartsBeforeMorningCutoff(appointmentStart: Date, timeZone: string): boolean {
  const { hour, minute } = utcToLocalParts(appointmentStart, timeZone);
  const startMins = hour * 60 + minute;
  const cutoff =
    MORNING_OF_EARLY_APPOINTMENT_CUTOFF.hour * 60 + MORNING_OF_EARLY_APPOINTMENT_CUTOFF.minute;
  return startMins < cutoff;
}

function nominalReminderSendAt(
  appointmentStart: Date,
  timing: SmsReminderTiming,
  timeZone: string,
): Date {
  if (timing === '24h') {
    return new Date(appointmentStart.getTime() - TWENTY_FOUR_HOURS_MS);
  }

  const apptParts = utcToLocalParts(appointmentStart, timeZone);
  if (appointmentStartsBeforeMorningCutoff(appointmentStart, timeZone)) {
    const eveningBefore = addDaysToDate(apptParts.dateStr, -1);
    return localTimeToUtc(eveningBefore, '20:00', timeZone);
  }
  return localTimeToUtc(apptParts.dateStr, '08:00', timeZone);
}

/**
 * Latest UK-local 20:59 and 08:00 candidates strictly before `appointmentStart`
 * that are not in quiet hours. Returns the chronologically latest, or null.
 */
function latestAllowedSendBeforeAppointment(
  appointmentStart: Date,
  timeZone: string,
): Date | null {
  const apptParts = utcToLocalParts(appointmentStart, timeZone);
  let best: Date | null = null;

  for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const dateStr = addDaysToDate(apptParts.dateStr, -dayOffset);
    for (const time of ['20:59', '08:00'] as const) {
      const candidate = localTimeToUtc(dateStr, time, timeZone);
      if (candidate.getTime() >= appointmentStart.getTime()) continue;
      if (!isAllowedSmsSendMinute(candidate, timeZone)) continue;
      if (!best || candidate.getTime() > best.getTime()) {
        best = candidate;
      }
    }
  }

  return best;
}

function applyQuietHoursToNominal(
  nominal: Date,
  appointmentStart: Date,
  timeZone: string,
): Date | null {
  if (!isInSmsQuietHours(nominal, timeZone)) {
    if (nominal.getTime() >= appointmentStart.getTime()) return null;
    return nominal;
  }
  return latestAllowedSendBeforeAppointment(appointmentStart, timeZone);
}

export type ComputeReminderScheduleInput = {
  appointmentStart: Date;
  timing: SmsReminderTiming;
  /** When set, a scheduled time in the past yields skipReason `send_window_passed`. */
  referenceNow?: Date;
  timeZone?: string;
};

/**
 * Computes when an appointment SMS reminder should be sent.
 *
 * Rules (Europe/London):
 * - `24h`: exactly twenty-four hours before the appointment start.
 * - `morning_of`: 08:00 on the appointment day, unless the appointment starts before
 *   09:30, in which case 20:00 on the previous local calendar day.
 * - Quiet hours 21:00–08:00: if the nominal time falls in quiet hours, use the latest
 *   allowed minute before the appointment (last 20:59 or 08:00 local slot that is
 *   before the start and outside quiet hours). If none exists, skip with
 *   `no_allowed_send_window`.
 * - If the result is before `referenceNow`, skip with `send_window_passed`.
 */
export function computeReminderScheduledSendTime(
  input: ComputeReminderScheduleInput,
): ReminderScheduleResult {
  const timeZone = input.timeZone ?? SMS_REMINDER_TIME_ZONE;
  const nominalSendAt = nominalReminderSendAt(input.appointmentStart, input.timing, timeZone);
  const scheduled = applyQuietHoursToNominal(nominalSendAt, input.appointmentStart, timeZone);

  if (!scheduled) {
    return { ok: false, skipReason: 'no_allowed_send_window', nominalSendAt };
  }

  if (!isAllowedSmsSendMinute(scheduled, timeZone)) {
    return { ok: false, skipReason: 'no_allowed_send_window', nominalSendAt };
  }

  if (input.referenceNow && scheduled.getTime() < input.referenceNow.getTime()) {
    return { ok: false, skipReason: 'send_window_passed', nominalSendAt };
  }

  return { ok: true, scheduledFor: scheduled, nominalSendAt };
}