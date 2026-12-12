export const SMS_REMINDER_TIMING_OPTIONS = ['24h', 'morning_of'] as const;
export type SmsReminderTiming = (typeof SMS_REMINDER_TIMING_OPTIONS)[number];

export const APPOINTMENT_REMINDER_STATUSES = ['pending', 'claimed', 'sent', 'skipped', 'failed'] as const;
export type AppointmentReminderStatus = (typeof APPOINTMENT_REMINDER_STATUSES)[number];

export const UK_QUIET_HOURS = {
  /** Inclusive start of overnight quiet period (local Europe/London). */
  startHour: 21,
  startMinute: 0,
  /** Exclusive end: sends from 08:00 local are allowed. */
  endHour: 8,
  endMinute: 0,
} as const;

export const MORNING_OF_EARLY_APPOINTMENT_CUTOFF = { hour: 9, minute: 30 } as const;