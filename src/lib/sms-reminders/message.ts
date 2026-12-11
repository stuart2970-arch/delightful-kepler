import { utcToLocalParts } from '@/lib/calendar/availability';
import { toGsm7 } from '@/lib/sms/gsm7';
import { countSmsSegments } from '@/lib/sms/sms-segments';
import { SMS_REMINDER_TIME_ZONE } from '@/lib/sms-reminders/quiet-hours';

/** Two concatenated GSM-7 segments (153 septets each). */
export const SMS_REMINDER_MAX_SEGMENTS = 2;

const OPT_OUT_KEYWORD =
  /^(stop|stopall|unsubscribe|cancel|end|quit|revoke|optout|start|yes|unstop)$/i;

export type ReminderMessageInput = {
  businessName: string;
  serviceName?: string | null;
  appointmentStart: Date;
  /** Salon phone shown in the text. The SMS itself is sent from the StyleFlo mobile. */
  businessPhone?: string | null;
  /** Clinics omit the treatment or service name. */
  clinic?: boolean;
  timeZone?: string;
};

export type ReminderMessage = {
  body: string;
  segments: number;
  /** True when a shorter template or a clipped business name was required. */
  shortened: boolean;
};

/**
 * True when the Google Business Profile category is a clinic.
 * Treatment names stay out of the text (special-category health data).
 */
export function reminderOmitsServiceDetails(
  categoryName?: string | null,
  categoryId?: string | null,
): boolean {
  const blob = `${categoryName || ''} ${categoryId || ''}`.toLowerCase();
  return blob.includes('clinic');
}

/**
 * The number the reminder is sent from: the business's own StyleFlo mobile.
 * Alphanumeric sender IDs are not used, so the customer can reply.
 */
export function reminderSenderNumber(twilioMobileNumber: string | null | undefined): string | null {
  const value = (twilioMobileNumber || '').trim();
  return value || null;
}

type Template = {
  build: (name: string) => string | null;
};

function fits(body: string): boolean {
  return countSmsSegments(body) >= 1 && countSmsSegments(body) <= SMS_REMINDER_MAX_SEGMENTS;
}

function line(name: string, rest: string): string {
  const safe = name.trim();
  if (!safe) return `Reminder: ${rest}`;
  return `Reminder from ${safe}: ${rest}`;
}

function clipName(name: string, maxChars: number): string {
  if (name.length <= maxChars) return name;
  if (maxChars < 4) return name.slice(0, Math.max(1, maxChars));
  return `${name.slice(0, maxChars - 3).trimEnd()}...`;
}

function clipToFit(
  build: (name: string) => string | null,
  name: string,
): { body: string; clipped: boolean; nameChars: number } | null {
  const full = build(name);
  if (full && fits(full)) return { body: full, clipped: false, nameChars: name.length };

  let best: { body: string; nameChars: number } | null = null;
  let lo = 1;
  let hi = name.length;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const clipped = clipName(name, mid);
    const body = build(clipped);
    if (body && fits(body)) {
      best = { body, nameChars: clipped.length };
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best) return { body: best.body, clipped: true, nameChars: best.nameChars };

  const nameless = build('');
  if (nameless && fits(nameless)) return { body: nameless, clipped: true, nameChars: 0 };
  return null;
}

function guardWording(body: string): string {
  const trimmed = body.trim();
  if (OPT_OUT_KEYWORD.test(trimmed)) {
    return `Reminder: ${trimmed}. Reply to this text to change your booking.`;
  }
  return trimmed.replace(/\breply\s+(cancel|stop|stopall|unsubscribe)\b/gi, 'reply to this text');
}

function hardTruncate(body: string): string {
  let out = body.trim();
  while (out.length > 0 && !fits(out)) {
    out = out.slice(0, -1).trimEnd();
  }
  return out;
}

/**
 * Builds a GSM-7 appointment reminder of at most two segments.
 * The full text names the business, the UK date and time, and how to change
 * the booking. It never tells the customer to reply CANCEL or STOP.
 * A shorter form is used when the full text would not fit.
 */
export function buildReminderMessage(input: ReminderMessageInput): ReminderMessage {
  const timeZone = input.timeZone ?? SMS_REMINDER_TIME_ZONE;
  const parts = utcToLocalParts(input.appointmentStart, timeZone);
  const when = `${parts.displayDate} at ${parts.timeStr}`;
  const name = toGsm7(input.businessName || '').replace(/\s+/g, ' ').trim();
  const service = toGsm7(input.serviceName || '');
  const phone = toGsm7(input.businessPhone || '');
  const showService = !input.clinic && service.length > 0;
  const showPhone = phone.replace(/\D/g, '').length >= 6;

  const templates: Template[] = [];
  if (showService) {
    templates.push({
      build: (business) =>
        showPhone
          ? line(
              business,
              `your ${service} is on ${when}. To change or cancel, reply to this text or call ${phone}.`,
            )
          : null,
    });
    templates.push({
      build: (business) =>
        line(business, `your ${service} is on ${when}. To change or cancel, reply to this text.`),
    });
  }
  templates.push({
    build: (business) =>
      showPhone
        ? line(
            business,
            `your appointment is on ${when}. To change or cancel, reply to this text or call ${phone}.`,
          )
        : null,
  });
  templates.push({
    build: (business) =>
      line(business, `your appointment is on ${when}. To change or cancel, reply to this text.`),
  });
  templates.push({
    build: (business) => line(business, `${when}. Reply to this text to change your booking.`),
  });
  templates.push({
    build: (business) => line(business, `${parts.displayDate} ${parts.timeStr}. Reply to change.`),
  });

  let firstApplicable = -1;
  let chosen: { body: string; clipped: boolean; index: number } | null = null;
  for (let i = 0; i < templates.length; i += 1) {
    const body = templates[i].build(name);
    if (!body) continue;
    if (firstApplicable < 0) firstApplicable = i;
    if (fits(body)) {
      chosen = { body, clipped: false, index: i };
      break;
    }
  }
  if (!chosen) {
    const minimums = [24, 12, 1];
    for (const minimum of minimums) {
      const needed = Math.min(minimum, Math.max(name.length, 1));
      for (let i = 0; i < templates.length; i += 1) {
        const attempt = clipToFit(templates[i].build, name);
        if (!attempt || attempt.nameChars < needed) continue;
        chosen = { body: attempt.body, clipped: attempt.clipped, index: i };
        break;
      }
      if (chosen) break;
    }
    if (!chosen) {
      const lastIndex = templates.length - 1;
      const attempt = clipToFit(templates[lastIndex].build, name);
      if (attempt) {
        chosen = { body: attempt.body, clipped: true, index: lastIndex };
      }
    }
  }

  let body = chosen?.body ?? line(name, `${parts.displayDate} ${parts.timeStr}. Reply to change.`);
  body = toGsm7(guardWording(body));
  if (!fits(body)) body = hardTruncate(body);

  const shortened = !chosen || chosen.clipped || chosen.index !== firstApplicable;
  return {
    body,
    segments: countSmsSegments(body),
    shortened,
  };
}
