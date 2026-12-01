export const WEEK_DAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

export type WeekDay = (typeof WEEK_DAYS)[number];

const WEEKDAY_SET = new Set<string>(['monday', 'tuesday', 'wednesday', 'thursday', 'friday']);

export const FALLBACK_OPEN = '09:00';
export const FALLBACK_CLOSE = '17:00';

export interface DayHours {
  closed: boolean;
  open: string;
  close: string;
  /** True when this day was not stored and the UI/slot fallback is in use. */
  missing: boolean;
}

export interface OpeningHoursView {
  days: Record<WeekDay, DayHours>;
  /** Monday–Friday were absent from the stored object. */
  weekdaysMissing: boolean;
}

export interface StoredDayHours {
  closed: boolean;
  open: string;
  close: string;
}

export interface ShiftWindow {
  start: string;
  end: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Read one stored day. Returns null when that day key is absent or unusable. */
export function readStoredDay(raw: unknown): Omit<DayHours, 'missing'> | null {
  if (!isRecord(raw)) return null;

  if (raw.closed === true || raw.unavailable === true) {
    return { closed: true, open: FALLBACK_OPEN, close: FALLBACK_CLOSE };
  }

  if (typeof raw.open === 'string' && raw.open && typeof raw.close === 'string' && raw.close) {
    return { closed: false, open: raw.open, close: raw.close };
  }

  const hours = raw.hours;
  if (isRecord(hours) && typeof hours.start === 'string' && hours.start && typeof hours.end === 'string' && hours.end) {
    return { closed: false, open: hours.start, close: hours.end };
  }

  if ('closed' in raw || 'unavailable' in raw || 'open' in raw || 'hours' in raw) {
    return { closed: false, open: FALLBACK_OPEN, close: FALLBACK_CLOSE };
  }

  return null;
}

/**
 * Every day the opening-hours screen shows, including days that were never saved.
 * Missing days use 09:00–17:00 (the same default the dashboard already displays).
 * This does not write anything back to the tenant.
 */
export function normaliseOpeningHours(raw: unknown): OpeningHoursView {
  const source = isRecord(raw) ? raw : {};
  const days = {} as Record<WeekDay, DayHours>;
  let weekdaysMissing = false;

  for (const day of WEEK_DAYS) {
    const parsed = readStoredDay(source[day]);
    if (!parsed) {
      if (WEEKDAY_SET.has(day)) weekdaysMissing = true;
      days[day] = { closed: false, open: FALLBACK_OPEN, close: FALLBACK_CLOSE, missing: true };
    } else {
      days[day] = { ...parsed, missing: false };
    }
  }

  return { days, weekdaysMissing };
}

/** Canonical seven-day payload for general_operating_hours. */
export function storedOpeningHours(view: OpeningHoursView): Record<WeekDay, StoredDayHours> {
  const stored = {} as Record<WeekDay, StoredDayHours>;
  for (const day of WEEK_DAYS) {
    const entry = view.days[day];
    stored[day] = { closed: entry.closed, open: entry.open, close: entry.close };
  }
  return stored;
}

export function openingHoursForSave(raw: unknown): Record<WeekDay, StoredDayHours> {
  return storedOpeningHours(normaliseOpeningHours(raw));
}

export function formatOpeningHoursForPrompt(view: OpeningHoursView, options?: { spoken?: boolean; is24_7?: boolean }): string {
  if (options?.is24_7) {
    return 'The salon is open 24 hours. Do not limit visits to a 09:00–17:00 day.';
  }
  const lines = WEEK_DAYS.map((day) => {
    const entry = view.days[day];
    const label = day.charAt(0).toUpperCase() + day.slice(1);
    if (entry.missing) return `${label}: not saved`;
    if (entry.closed) return `${label}: Closed`;
    const range = options?.spoken ? `${entry.open} to ${entry.close}` : `${entry.open}–${entry.close}`;
    return `${label}: ${range}`;
  });
  if (view.weekdaysMissing) {
    lines.push(
      'Warning: Monday to Friday were not saved. Do not invent 09:00–17:00. Until the owner saves those days, bookings follow the staff rota.',
    );
  }
  return options?.spoken ? lines.join('. ') : lines.join('\n');
}

export function recordStaffHoursAcceptance(
  settings: unknown,
  accepted: boolean,
  acceptedBy: string | null,
  nowIso: string,
): Record<string, unknown> {
  const base = isRecord(settings) ? { ...settings } : {};
  if (!accepted) {
    return {
      ...base,
      staff_hours_outside_opening_accepted: false,
      staff_hours_outside_opening_accepted_at: null,
      staff_hours_outside_opening_accepted_by: null,
    };
  }
  const previousAt = typeof base.staff_hours_outside_opening_accepted_at === 'string'
    ? base.staff_hours_outside_opening_accepted_at
    : '';
  const previousBy = typeof base.staff_hours_outside_opening_accepted_by === 'string'
    ? base.staff_hours_outside_opening_accepted_by
    : '';
  return {
    ...base,
    staff_hours_outside_opening_accepted: true,
    staff_hours_outside_opening_accepted_at: previousAt || nowIso,
    staff_hours_outside_opening_accepted_by: previousBy || acceptedBy,
  };
}

/**
 * Server-side stamp. The signed-in email and server time replace anything
 * the browser put in the accepted-by and accepted-at fields.
 */
export function stampStaffHoursAcceptance(
  settings: unknown,
  acceptedBy: string | null,
  nowIso: string,
): Record<string, unknown> {
  const base = isRecord(settings) ? { ...settings } : {};
  delete base.staff_hours_outside_opening_accepted_at;
  delete base.staff_hours_outside_opening_accepted_by;
  if (base.staff_hours_outside_opening_accepted === true) {
    return {
      ...base,
      staff_hours_outside_opening_accepted: true,
      staff_hours_outside_opening_accepted_at: nowIso,
      staff_hours_outside_opening_accepted_by: acceptedBy,
    };
  }
  if (base.staff_hours_outside_opening_accepted === false) {
    return {
      ...base,
      staff_hours_outside_opening_accepted: false,
      staff_hours_outside_opening_accepted_at: null,
      staff_hours_outside_opening_accepted_by: null,
    };
  }
  return base;
}

/**
 * Merge an incoming holiday object onto the stored one. Browser accepted-by
 * and accepted-at values are ignored. The session email and server time are
 * written only when acceptance changes from false or missing to true.
 */
export function mergeHolidaySettings(
  stored: unknown,
  incoming: unknown,
  acceptedBy: string | null,
  nowIso: string,
): Record<string, unknown> {
  const previous = isRecord(stored) ? { ...stored } : {};
  const next = isRecord(incoming) ? { ...incoming } : {};
  delete next.staff_hours_outside_opening_accepted_at;
  delete next.staff_hours_outside_opening_accepted_by;
  const merged: Record<string, unknown> = { ...previous, ...next };
  const wasAccepted = previous.staff_hours_outside_opening_accepted === true;
  const setsAcceptance = Object.prototype.hasOwnProperty.call(next, 'staff_hours_outside_opening_accepted');
  if (!setsAcceptance) {
    merged.staff_hours_outside_opening_accepted = previous.staff_hours_outside_opening_accepted ?? false;
    merged.staff_hours_outside_opening_accepted_at = previous.staff_hours_outside_opening_accepted_at ?? null;
    merged.staff_hours_outside_opening_accepted_by = previous.staff_hours_outside_opening_accepted_by ?? null;
    return merged;
  }
  if (merged.staff_hours_outside_opening_accepted === true && wasAccepted) {
    merged.staff_hours_outside_opening_accepted_at = previous.staff_hours_outside_opening_accepted_at ?? null;
    merged.staff_hours_outside_opening_accepted_by = previous.staff_hours_outside_opening_accepted_by ?? null;
    return merged;
  }
  return stampStaffHoursAcceptance(merged, acceptedBy, nowIso);
}

/** Clip a staff shift to the salon's opening window. Null when the day is closed or the overlap is empty. */
export function clipShiftToOpening(shift: ShiftWindow, day: Pick<DayHours, 'closed' | 'open' | 'close'>): ShiftWindow | null {
  if (day.closed) return null;
  const start = shift.start > day.open ? shift.start : day.open;
  const end = shift.end < day.close ? shift.end : day.close;
  if (!start || !end || start >= end) return null;
  return { start, end };
}

function shiftsOnDay(day: unknown): ShiftWindow[] {
  if (!isRecord(day) || day.unavailable === true || day.closed === true) return [];
  const shifts: ShiftWindow[] = [];
  const push = (value: unknown) => {
    if (!isRecord(value)) return;
    if (typeof value.start === 'string' && value.start && typeof value.end === 'string' && value.end) {
      shifts.push({ start: value.start, end: value.end });
    }
  };
  push(day.am);
  push(day.pm);
  if (Array.isArray(day.shifts)) day.shifts.forEach(push);
  return shifts;
}

function shiftWasClipped(original: ShiftWindow, clipped: ShiftWindow | null): boolean {
  if (!clipped) return true;
  return clipped.start !== original.start || clipped.end !== original.end;
}

/** True when any saved staff shift sits outside the opening hours the owner has (including fallbacks). */
export function rotaExtendsOutsideOpening(workingDays: unknown, hours: OpeningHoursView): boolean {
  const weeks = weeksOf(workingDays);
  const sources = weeks.length > 0 ? weeks : [workingDays];

  for (const source of sources) {
    if (!isRecord(source)) continue;
    for (const day of WEEK_DAYS) {
      const opening = hours.days[day];
      if (!opening || opening.missing) continue;
      for (const shift of shiftsOnDay(source[day])) {
        if (shiftWasClipped(shift, clipShiftToOpening(shift, opening))) return true;
      }
    }
  }
  return false;
}

function weeksOf(workingDays: unknown): Record<string, unknown>[] {
  if (!isRecord(workingDays) || !Array.isArray(workingDays.weeks)) return [];
  return workingDays.weeks.filter(isRecord);
}

export function staffHoursOverrideAccepted(holidaySettings: unknown): boolean {
  return isRecord(holidaySettings) && holidaySettings.staff_hours_outside_opening_accepted === true;
}

function timeToMinutes(value: string): number | null {
  const trimmed = value.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

type LocalSlotParts = {
  dateStr: string;
  timeStr: string;
  dayName: WeekDay;
};

/** Validate that a booked interval sits inside salon opening hours (STYL-284). */
export function appointmentWithinSalonOpeningHours(
  startParts: LocalSlotParts,
  endParts: LocalSlotParts,
  view: OpeningHoursView,
  options?: { is24_7?: boolean; staffOverride?: boolean },
): boolean {
  if (options?.is24_7) return true;
  if (options?.staffOverride) return true;
  if (startParts.dateStr !== endParts.dateStr) return false;
  const day = view.days[startParts.dayName];
  if (!day || day.missing) return true;
  if (day.closed) return false;
  const openMin = timeToMinutes(day.open);
  const closeMin = timeToMinutes(day.close);
  const startMin = timeToMinutes(startParts.timeStr);
  const endMin = timeToMinutes(endParts.timeStr);
  if (openMin === null || closeMin === null || startMin === null || endMin === null) return true;
  return startMin >= openMin && endMin <= closeMin;
}
